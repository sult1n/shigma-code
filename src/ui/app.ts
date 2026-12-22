/**
 * UI-слой: шапка, транскрипт в скроллящемся боксе, композер и 2-строчный инфобар.
 * Композиция — OpenTUI (flexbox), выделение — плоская модель визуальных строк.
 */
import {
	BoxRenderable,
	ScrollBoxRenderable,
	TextRenderable,
	TextareaRenderable,
	type CliRenderer,
	type KeyEvent,
	type MouseEvent,
	type Renderable,
} from "@opentui/core";
import type { Block, PromptImage, UiState } from "../state/types.ts";
import { contextBar, contextBarTone, contextPercent, formatCwd, formatTokens } from "../state/metrics.ts";
import { goalIndicator } from "../state/goal.ts";
import { isRealBackgroundJob } from "../format/dock.ts";
import { AutocompleteController } from "../features/management/services/autocomplete.ts";
import { AutocompletePopup } from "../features/management/ui/autocomplete-popup.ts";
import type { SlashCommandInfo } from "../features/management/types.ts";
import type { Theme } from "../themes/index.ts";
import { mixHex, opaqueParts, styled } from "./styled.ts";
import {
	buildTranscriptLines,
	columnToIndex,
	createMarkdownLineCache,
	displayWidth,
	formatThinkingHeader,
	renderMarkdownLinesCached,
	wrapWordText,
	type LinePart,
	type MarkdownLineCache,
	type ViewLine,
} from "./transcript.ts";
import { TextSelection, type SelectionSpan } from "../features/resilience/selection.ts";
import { generationLineSegments, type GenerationStatus } from "./generation-status.ts";
import {
	DEFAULT_ANIMATION_SPEED,
	animationTickMs,
	composerRuleFlashColor,
	normalizeAnimationSpeed,
	subagentSpinnerColor,
	subagentSpinnerForTick,
	thinkingStarForTick,
	toolPulseColor,
} from "./animation.ts";
import { withArgumentSuffix } from "./input-keymap.ts";
import { isSheetHosted, setSheetHost } from "../features/management/ui/sheet.ts";
import { pageScrollStep } from "../format/keyboard.ts";
import { gradientColor, INTRO_DURATION_MS, introFrame, shouldShowIntro, themeGradientStops } from "./intro.ts";
import { formatImageBytes } from "../features/images/image-input.ts";

export type AppHandlers = {
	onSubmit(text: string, behavior?: "followUp" | "steer", images?: readonly PromptImage[]): void;
	onAbort(): void;
	onQuit(): void;
	onToggleThinking(id: string): void;
	onToggleTool(id: string): void;
	onToggleTurnGroup(id: string): void;
	onToggleThinkingVisibility(): void;
	onToggleAll(): void;
	onToggleDock(): void;
	onKillJob(jobId: string): void;
	onNewOutput(): void;
	/** Очередь: [edit] — вернуть текст в инпут, [×] — удалить. */
	onEditQueued?(kind: "steering" | "followUp", text: string): void;
	onRemoveQueued?(kind: "steering" | "followUp", text: string): void;
	onPromoteQueued?(text: string): void;
	/** Выделение мышью завершено (для copyOnSelect). */
	onSelectionFinished?(text: string): void;
	/** Убрать прикреплённую картинку по индексу (клик по × в строке вложения). */
	onRemoveImage?(index: number): void;
	/** R в /prompts: откат к промпту (navigate_tree). */
	onRewind?(blockId: string): void;
	onJump?(blockId: string): void;
};

export type AppInfo = { version: string; cwd: string };

/** Block-арт маскота: 4 строки, цвет accent. */
const MASCOT = [" ▄▀▀▄ ", " █  █ ", " █▄▄█ ", " ▀  ▀ "];

/** Максимальная высота textarea композера в строках. */
export const COMPOSER_MAX_ROWS = 8;

const TOOL_FLASH_MS = 400;
const PROMPT_FLASH_MS = 420;
const COMPOSER_FLASH_MS = 650;
const COMPOSER_FADE_FRAME_MS = 30;
/** Высота шапки в content: mascot 4 строки + marginTop/marginBottom. */
const HEADER_ROWS = 6;

/**
 * Сколько визуальных строк нужно композеру для текста при заданной ширине.
 * Учитывает явные `\n` и word-wrap по display-ширине (CJK/эмодзи = 2 клетки).
 * Результат всегда в диапазоне 1..min(maxRows, 8).
 */
export function desiredComposerRows(text: string, width: number, maxRows: number = COMPOSER_MAX_ROWS): number {
	const limit = Math.max(1, Math.floor(width));
	const cap = Math.max(1, Math.min(COMPOSER_MAX_ROWS, Math.floor(maxRows)));
	let lines = 0;
	for (const logicalLine of text.split("\n")) {
		// Пустая логическая строка всё равно занимает одну визуальную.
		lines += Math.max(1, wrapWordText(logicalLine, limit).length);
	}
	return Math.max(1, Math.min(cap, lines));
}

type LineNode = { box: BoxRenderable; text: TextRenderable; line: ViewLine; offset: number };
type ScrollAnchor = {
	id: string;
	blockIndex: number;
	offset: number;
	lineKind?: ViewLine["kind"];
};

type BlockRender = {
	id: string;
	box: BoxRenderable;
	text: TextRenderable;
	start: number;
	count: number;
	lines: ViewLine[];
	/** Offscreen-блок: текст выгружен из native-сцены, чтобы не копить RSS. */
	trimmed?: boolean;
};

/** Индекс первого изменившегося блока; -1 — блоки не менялись. */
function firstChangedBlock(previous: readonly Block[], next: readonly Block[]): number {
	const min = Math.min(previous.length, next.length);
	for (let index = 0; index < min; index += 1) {
		if (previous[index] !== next[index]) return index;
	}
	return previous.length === next.length ? -1 : min;
}

/** Индекс последнего изменившегося блока; -1 — блоки не менялись. */
function lastChangedBlock(previous: readonly Block[], next: readonly Block[], first: number): number {
	if (first < 0) return -1;
	if (previous.length !== next.length) return next.length - 1;
	let index = next.length - 1;
	while (index >= first && previous[index] === next[index]) index -= 1;
	return index;
}

function maxDelta(a: { x: number; y: number }, b: { x: number; y: number }): number {
	return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

export class App {
	private readonly renderer: CliRenderer;
	private readonly root: BoxRenderable;
	private readonly scroll: ScrollBoxRenderable;
	private readonly content: BoxRenderable;
	private readonly textarea: TextareaRenderable;
	private readonly infoLine1: TextRenderable;
	private readonly infoLine2: TextRenderable;
	private readonly noticeRow: BoxRenderable;
	/** Tabbed inspector над Gen Bar; физически вынимается из root, когда пуст. */
	private readonly inspectorBox: BoxRenderable;
	private inspectorPanel?: BoxRenderable;
	private inspectorAttached = false;
	private inspectorRows = 0;
	private inspectorTab: "agents" | "todos" | "jobs" = "agents";
	private inspectorTabPinned = false;
	private inspectorScroll = 0;
	private inspectorMaxScroll = 0;
	private inspectorPanelRows = 0;
	private selectedAgentId?: string;
	private lastInspectorTick = 0;
	private inspectorDirty = false;
	private inspectorTimer?: ReturnType<typeof setTimeout>;
	/** Полосы [steer]/[queue] над верхней линией композера. */
	private readonly queueBox: BoxRenderable;
	private queueAttached = false;
	private queueRows = 0;
	/** Вложения-картинки над композером. */
	private readonly attachmentBox: BoxRenderable;
	private attachmentRows = 0;
	private attachments: PromptImage[] = [];
	private readonly newOutputRow: BoxRenderable;
	private readonly generationRow: BoxRenderable;
	private readonly generationText: TextRenderable;
	/** Bottom Sheet: сюда монтируются все меню, между лентой и композером. */
	private readonly sheetDock: BoxRenderable;
	/** Flex-хост автокомплита: строго перед композером, без парящего зазора. */
	private readonly autocompleteDock: BoxRenderable;
	/** true, пока в SheetDock есть открытая шторка. */
	private sheetOpen = false;
	private follow = true;
	private lastSubmit?: { text: string; images: number; at: number };
	private rpcState?: { status: string; exitCode?: number; restarts?: number };
	private autocomplete?: AutocompleteController;
	private popup?: AutocompletePopup;
	private composer!: BoxRenderable;
	private composerTopRule!: BoxRenderable;
	private composerTopRuleText!: TextRenderable;
	private promptText!: TextRenderable;
	private statusBar!: BoxRenderable;
	private noticeText = "";
	private noticeLevel: "info" | "error" = "info";
	private noticeTimer?: ReturnType<typeof setTimeout>;
	private promptsBox?: BoxRenderable;
	private promptItems: { id: string; text: string }[] = [];
	private promptIndex = 0;
	private pendingOutput = false;
	private themeValue: Theme;
	private stateValue: UiState = {
		blocks: [],
		session: {},
		todos: [],
		subagents: [],
		jobs: [],
		dockExpanded: false,
		defaultToolsExpanded: false,
		defaultThinkingExpanded: false,
		steering: [],
		followUp: [],
	};
	private planMode = false;
	private vibeMode = false;
	private preciseMode = false;
	private loopState?: string;
	/** Следующий submit должен уйти как steer (Alt/Ctrl+Enter). */
	private nextSubmitSteer = false;
	private readonly info: AppInfo;
	private readonly handlers: AppHandlers;
	private cwd: string;
	private animationSpeed = DEFAULT_ANIMATION_SPEED;
	private cancelKeyHint = "shift+esc";
	private animationTick = 0;
	private animationTimer?: ReturnType<typeof setTimeout>;
	private animationTimerDelay = 0;
	private animationsPaused = false;
	private readonly flashTimers = new Set<ReturnType<typeof setTimeout>>();
	private toolFlashIds = new Set<string>();
	private readonly toolFlashTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private promptFlashId?: string;
	private promptFlashTimer?: ReturnType<typeof setTimeout>;
	private composerFlashStartedAt?: number;
	private composerFlashTimer?: ReturnType<typeof setTimeout>;
	private promptJumpIndex?: number;
	private inspectorAgentsTab?: { node: TextRenderable; count: number; oldest: number; selected: boolean };
	private readonly inspectorAgentSpinners = new Map<
		string,
		{ node: TextRenderable; parts: LinePart[]; marker: LinePart; running: boolean }
	>();
	private readonly onResize = (): void => this.handleResize();

	// ── выделение ────────────────────────────────────────────────────────────
	private readonly selection = new TextSelection();
	private lineNodes: LineNode[] = [];
	private lineViews: ViewLine[] = [];
	private blockRenders: BlockRender[] = [];
	private blockLines = new Map<string, ViewLine[]>();
	private markdownCaches = new Map<string, MarkdownLineCache>();
	private readonly topSpacer: BoxRenderable;
	private readonly bottomSpacer: BoxRenderable;
	private windowStart = 0;
	private windowEnd = 0;
	private windowKey = "";
	/** Поколение отложенного scroll-запроса (afterLayout): старые колбэки игнорируются. */
	private scrollRequestId = 0;
	/** Реальная высота content без topSpacer для короткой истории. */
	private shortBaseHeight = 0;
	private headerNode?: BoxRenderable;
	private headerMascotNodes: TextRenderable[] = [];
	private headerTitleNode?: TextRenderable;
	private introStart = 0;
	private introTimer?: ReturnType<typeof setTimeout>;
	private selectedBg: string;
	private selectedFg: string;
	private dragging = false;
	private downPoint?: { x: number; y: number };
	private downSelectionPoint?: { row: number; col: number };
	private downLine?: number;

	// ── живая строка генерации ───────────────────────────────────────────────
	private generation?: GenerationStatus;
	private generationFrame = 0;
	private generationRenderKey = "";

	constructor(renderer: CliRenderer, theme: Theme, info: AppInfo, handlers: AppHandlers) {
		this.renderer = renderer;
		this.themeValue = theme;
		this.info = info;
		this.handlers = handlers;
		this.cwd = info.cwd;
		this.selectedBg = theme.colors.accent;
		this.selectedFg = theme.colors.bg;

		this.root = new BoxRenderable(renderer, {
			flexDirection: "column",
			width: "100%",
			height: "100%",
			minHeight: 0,
			flexShrink: 1,
			backgroundColor: theme.colors.bg,
		});

		this.scroll = new ScrollBoxRenderable(renderer, {
			flexGrow: 1,
			flexShrink: 1,
			minHeight: 0,
			flexDirection: "column",
			width: "100%",
			backgroundColor: theme.colors.bg,
			viewportCulling: false,
			focusable: false,
		});
		this.scroll.verticalScrollBar.trackOptions = {
			backgroundColor: theme.colors.bg,
			foregroundColor: theme.colors.rule,
		};
		this.content = new BoxRenderable(renderer, {
			flexDirection: "column",
			width: "100%",
			// Единый левый отступ всей ленты: корневые маркеры начинаются с col 1.
			paddingX: 1,
			backgroundColor: theme.colors.bg,
		});
		this.topSpacer = new BoxRenderable(renderer, {
			id: "app.virtualTop",
			width: "100%",
			height: 0,
			flexShrink: 0,
			backgroundColor: theme.colors.bg,
		});
		this.bottomSpacer = new BoxRenderable(renderer, {
			id: "app.virtualBottom",
			width: "100%",
			height: 0,
			flexShrink: 0,
			backgroundColor: theme.colors.bg,
		});
		this.scroll.add(this.content);
		// Колесо мыши: вверх — пауза автоскролла, вниз до конца — снова следуем.
		this.scroll.onMouseScroll = (event: MouseEvent) => this.onWheel(event);

		this.composerTopRule = new BoxRenderable(renderer, {
			id: "app.composerTopRule",
			flexDirection: "row",
			width: "100%",
			height: 1,
			flexShrink: 0,
			backgroundColor: theme.colors.bg,
		});
		this.composerTopRuleText = new TextRenderable(renderer, {
			content: "",
			fg: theme.colors.rule,
			wrapMode: "none",
			truncate: true,
			selectable: false,
		});
		this.composerTopRule.add(this.composerTopRuleText);
		this.composer = new BoxRenderable(renderer, {
			id: "app.composer",
			flexDirection: "row",
			width: "100%",
			height: 2,
			flexShrink: 0,
			paddingX: 1,
			border: ["bottom"],
			borderColor: theme.colors.rule,
			backgroundColor: theme.colors.bg,
		});
		this.promptText = new TextRenderable(renderer, { content: "> ", fg: theme.colors.muted, selectable: false });
		this.textarea = new TextareaRenderable(renderer, {
			flexGrow: 1,
			height: 1,
			textColor: theme.colors.fg,
			focusedTextColor: theme.colors.fg,
			backgroundColor: theme.colors.bg,
			focusedBackgroundColor: theme.colors.bg,
			selectionBg: theme.colors.userBg,
			selectionFg: theme.colors.fg,
			cursorColor: theme.colors.accent,
			onContentChange: () => this.updateAutocomplete(),
			onSubmit: () => this.submit(),
			keyBindings: [
				// Enter обрабатывает main: так видны Alt/Ctrl для steer.
				{ name: "return", shift: true, action: "newline" },
				{ name: "enter", shift: true, action: "newline" },
				{ name: "j", ctrl: true, action: "newline" },
				{ name: "a", ctrl: true, shift: true, action: "select-all" },
				{ name: "home", action: "line-home" },
				{ name: "end", action: "line-end" },
			],
		});
		// onKeyDown вызывается до handleKeyPress: запоминаем модификатор,
		// чтобы textarea-submit ушёл как steer, а не follow-up.
		this.textarea.onKeyDown = (key: KeyEvent) => {
			if ((key.meta || key.option || key.ctrl) && /^(return|enter)$/i.test(key.name)) this.markSteerSubmit();
		};
		this.composer.add(this.promptText);
		this.composer.add(this.textarea);

		// Нижний 2-строчный инфобар: без рамок, только текст.
		this.statusBar = new BoxRenderable(renderer, {
			flexDirection: "column",
			width: "100%",
			height: 2,
			flexShrink: 0,
			paddingX: 1,
			backgroundColor: theme.colors.bg,
		});
		const status = this.statusBar;
		this.infoLine1 = new TextRenderable(renderer, {
			content: "",
			fg: theme.colors.muted,
			truncate: true,
			wrapMode: "none",
			selectable: false,
		});
		this.infoLine2 = new TextRenderable(renderer, {
			content: "",
			fg: theme.colors.muted,
			truncate: true,
			wrapMode: "none",
			selectable: false,
		});
		status.add(this.infoLine1);
		status.add(this.infoLine2);

		this.noticeRow = new BoxRenderable(renderer, {
			flexDirection: "column",
			width: "100%",
			height: 0,
			flexShrink: 0,
			paddingX: 1,
			backgroundColor: theme.colors.bg,
		});
		this.inspectorBox = new BoxRenderable(renderer, {
			flexDirection: "column",
			width: "100%",
			height: 0,
			flexShrink: 0,
			backgroundColor: theme.colors.bg,
		});
		this.queueBox = new BoxRenderable(renderer, {
			flexDirection: "column",
			width: "100%",
			height: 0,
			flexShrink: 0,
			backgroundColor: theme.colors.bg,
		});
		this.attachmentBox = new BoxRenderable(renderer, {
			flexDirection: "column",
			width: "100%",
			height: 0,
			flexShrink: 0,
			backgroundColor: theme.colors.bg,
		});
		this.newOutputRow = new BoxRenderable(renderer, {
			flexDirection: "row",
			width: "100%",
			height: 0,
			flexShrink: 0,
			paddingX: 1,
			backgroundColor: theme.colors.bg,
		});
		this.generationRow = new BoxRenderable(renderer, {
			flexDirection: "row",
			width: "100%",
			height: 0,
			flexShrink: 0,
			paddingX: 1,
			backgroundColor: theme.colors.bg,
		});
		this.generationText = new TextRenderable(renderer, {
			content: "",
			fg: theme.colors.muted,
			wrapMode: "none",
			truncate: true,
			selectable: false,
		});
		this.generationRow.add(this.generationText);

		this.sheetDock = new BoxRenderable(renderer, {
			flexDirection: "column",
			width: "100%",
			flexShrink: 0,
			backgroundColor: theme.colors.bg,
		});
		setSheetHost(this.sheetDock);
		this.autocompleteDock = new BoxRenderable(renderer, {
			flexDirection: "column",
			width: "100%",
			height: 0,
			flexShrink: 0,
			backgroundColor: theme.colors.bg,
		});

		this.root.id = "app.root";
		this.scroll.id = "app.scroll";
		this.content.id = "app.content";
		this.newOutputRow.id = "app.newOutputRow";
		this.inspectorBox.id = "app.inspector";
		this.queueBox.id = "app.queue";
		this.attachmentBox.id = "app.attachments";
		this.generationRow.id = "app.generationRow";
		this.noticeRow.id = "app.noticeRow";
		this.sheetDock.id = "app.sheetDock";
		this.autocompleteDock.id = "app.autocompleteDock";
		this.content.onMouseScroll = (event: MouseEvent) => this.onWheel(event);
		this.root.add(this.scroll);
		this.root.add(this.newOutputRow);
		this.root.add(this.inspectorBox);
		this.root.add(this.generationRow);
		this.root.add(this.noticeRow);
		this.root.add(this.queueBox);
		this.root.add(this.sheetDock);
		this.root.add(this.autocompleteDock);
		this.root.add(this.attachmentBox);
		this.root.add(this.composerTopRule);
		this.root.add(this.composer);
		this.root.add(status);
		renderer.root.add(this.root);
		this.root.onMouseDown = (event: MouseEvent) => this.onRootMouseDown(event);
		renderer.on("resize", this.onResize);

		this.textarea.focusable = true;
		const focusComposer = () => {
			try {
				renderer.focusRenderable(this.textarea);
			} catch {
				// фокус ещё не готов
			}
			try {
				this.textarea.focus();
			} catch {
				// пустой фокус-менеджер
			}
			renderer.requestRender?.();
		};
		focusComposer();
		setTimeout(focusComposer, 0);
		setTimeout(focusComposer, 200);

		this.renderStatus();
		this.renderInspector();
		this.renderQueue();
		this.syncComposerHeight();
		this.renderComposerRule();
		this.introStart = shouldShowIntro(process.env) ? Date.now() : 0;
		this.renderTranscript();
		if (this.introStart) this.scheduleHeaderIntro();
		// Анимационный цикл стартует только при активной работе (генерация,
		// Thinking, pending-тулз, субагент или inspector) и полностью
		// останавливается в простое; базовый тик зависит от animationSpeed.
		this.syncAnimationLoop();
	}

	/** Прокрутить ленту к блоку (Enter в /prompts). */
	scrollToBlock(id: string): void {
		// Ищем визуальную строку по blockId: блок может быть шагом внутри
		// развёрнутой группы хода, а не top-level элементом state.blocks.
		const lineIndex = this.lineViews.findIndex((line) => line.blockId === id);
		const index = this.stateValue.blocks.findIndex((block) => block.id === id);
		if (lineIndex < 0 && index < 0) return;
		const target = this.blockRenders.find((render) => render.id === id);
		this.follow = false;
		this.pendingOutput = false;
		this.scrollRequestId += 1;
		this.scroll.scrollTop =
			lineIndex >= 0
				? Math.max(0, lineIndex - 2)
				: target
					? Math.max(0, target.start - 2)
					: Math.max(0, Math.round((index / Math.max(1, this.stateValue.blocks.length - 1)) * this.scroll.scrollHeight));
		this.applyWindow(true);
		this.renderNewOutputRow();
		this.renderer.requestRender?.();
	}

	/** Jump к промпту с короткой подсветкой выбранной плашки. */
	jumpToPrompt(id: string): void {
		this.scrollToBlock(id);
		this.flashUserPrompt(id);
	}

	/** Ctrl+↑ / Ctrl+↓: перейти к предыдущему/следующему промпту. */
	jumpPrompt(direction: -1 | 1): boolean {
		const prompts = this.stateValue.blocks.filter(
			(block): block is { kind: "user"; id: string; text: string } => block.kind === "user",
		);
		if (prompts.length === 0) return false;
		let index = this.promptJumpIndex;
		if (index === undefined || index < 0 || index >= prompts.length) {
			index = direction < 0 ? prompts.length - 1 : 0;
		} else {
			index = Math.max(0, Math.min(prompts.length - 1, index + direction));
		}
		this.promptJumpIndex = index;
		const prompt = prompts[index];
		if (!prompt) return false;
		this.jumpToPrompt(prompt.id);
		return true;
	}

	/** Есть ли непустое выделение мышью. */
	hasSelection(): boolean {
		return this.selection.hasRange && this.selection.extract(this.lineViews).text.length > 0;
	}

	clearSelection(): void {
		if (!this.selection.active) return;
		this.selection.clear();
		this.applySelectionHighlight(true);
		this.renderer.requestRender?.();
	}



	/** Текст текущего выделения. */
	selectedText(): string {
		return this.selection.extract(this.lineViews).text;
	}

	/** Текст выделения внутри prompt-инпута. */
	hasPromptSelection(): boolean {
		try {
			return this.textarea.hasSelection() && this.textarea.getSelectedText().length > 0;
		} catch {
			return false;
		}
	}

	selectedPromptText(): string {
		try {
			return this.textarea.hasSelection() ? this.textarea.getSelectedText() : "";
		} catch {
			return "";
		}
	}

	clearPromptSelection(): void {
		try {
			if (!this.textarea.hasSelection()) return;
			this.textarea.clearSelection();
			this.renderer.requestRender?.();
		} catch {
			// textarea недоступна
		}
	}

	private onRootMouseDown(event: MouseEvent): void {
		if (event.button !== 0) return;
		if (this.selection.active) this.clearSelection();
		// Клик по самому textarea начинает/переносит курсор и новое выделение;
		// не сбрасываем его здесь, чтобы не сломать drag-select внутри prompt.
		if (event.target !== this.textarea) this.clearPromptSelection();
	}

	/** Закрыть верхний оверлей (Esc): сейчас это /prompts. */
	closeOverlays(): boolean {
		if (this.promptsBox) {
			this.promptsBox.destroy();
			this.promptsBox = undefined;
			this.syncSheetOpen();
			this.renderer.requestRender?.();
			return true;
		}
		return false;
	}

	/** `/prompts` и Esc+Esc: список своих промптов, Enter — к сообщению, R — откат. */
	openPrompts(blocks: readonly Block[]): void {
		this.promptItems = blocks
			.filter((block): block is { kind: "user"; id: string; text: string } => block.kind === "user")
			.map((block) => ({ id: block.id, text: block.text }));
		if (this.promptItems.length === 0) {
			this.setNotice("No prompts in this session");
			return;
		}
		this.promptIndex = 0;
		if (!this.promptsBox) {
			this.promptsBox = new BoxRenderable(this.renderer, {
				flexDirection: "column",
				width: "100%",
				maxHeight: Math.max(8, Math.floor(this.renderer.height * 0.48)),
				flexShrink: 0,
				border: ["top"],
				borderColor: this.themeValue.colors.accent,
				backgroundColor: this.themeValue.colors.bg,
			});
			this.sheetDock.add(this.promptsBox);
		}
		this.syncSheetOpen();
		this.renderPrompts();
		this.renderer.requestRender?.();
	}

	private renderPrompts(): void {
		const box = this.promptsBox;
		if (!box) return;
		const t = this.themeValue.colors;
		for (const child of box.getChildren()) child.destroy();
		const header = new BoxRenderable(this.renderer, { flexDirection: "row", width: "100%", height: 1, paddingX: 1, backgroundColor: t.bg });
		header.add(
			new TextRenderable(this.renderer, {
				content: styled(
					opaqueParts(
						[
							{ text: "Prompts", fg: t.fg, bold: true },
							{ text: `  ${this.promptItems.length}`, fg: t.muted },
						],
						t.bg,
					),
				),
				flexGrow: 1,
				truncate: true,
				selectable: false,
			}),
		);
		header.add(
			new TextRenderable(this.renderer, {
				content: styled(opaqueParts([{ text: "[Esc]", fg: t.dim }], t.bg)),
				selectable: false,
			}),
		);
		box.add(header);
		this.promptItems.forEach((item, index) => {
			const selected = index === this.promptIndex;
			const row = new BoxRenderable(this.renderer, {
				flexDirection: "row",
				width: "100%",
				height: 1,
				paddingX: 1,
				backgroundColor: selected ? t.userBg : t.bg,
			});
			const rowBg = selected ? t.userBg : t.bg;
			row.add(
				new TextRenderable(this.renderer, {
					content: styled(
						opaqueParts(
							[
								{ text: selected ? "▸ " : "  ", fg: t.accent, bold: selected },
								{ text: item.text.replace(/\s+/g, " ").slice(0, 120), fg: selected ? t.fg : t.muted },
							],
							rowBg,
						),
					),
					bg: rowBg,
					truncate: true,
					selectable: false,
				}),
			);
			row.onMouseDown = () => {
				this.promptIndex = index;
				this.handlers.onJump?.(item.id);
				this.closeOverlays();
			};
			box.add(row);
		});
		box.add(
			new TextRenderable(this.renderer, {
				content: styled([{ text: "─".repeat(Math.max(1, this.renderer.width)), fg: t.rule }]),
				selectable: false,
			}),
		);
		const footer = new BoxRenderable(this.renderer, { flexDirection: "row", width: "100%", height: 1, paddingX: 1, backgroundColor: t.bg });
		footer.add(
			new TextRenderable(this.renderer, {
				content: styled(opaqueParts([{ text: "Enter jump · R rewind · Esc close", fg: t.dim }], t.bg)),
				bg: t.bg,
				flexGrow: 1,
				truncate: true,
				selectable: false,
			}),
		);
		footer.add(new TextRenderable(this.renderer, { content: styled([{ text: "  /prompts", fg: t.muted }]), selectable: false }));
		box.add(footer);
	}

	/** Обрабатывает клавиши открытого /prompts; true — клавиша поглощена. */
	handlePromptsKey(name: string, ctrl: boolean): boolean {
		if (!this.promptsBox) return false;
		if (name === "up") {
			this.promptIndex = Math.max(0, this.promptIndex - 1);
			this.renderPrompts();
			return true;
		}
		if (name === "down") {
			this.promptIndex = Math.min(this.promptItems.length - 1, this.promptIndex + 1);
			this.renderPrompts();
			return true;
		}
		if (name === "return" || name === "enter") {
			this.handlers.onJump?.(this.promptItems[this.promptIndex]!.id);
			this.closeOverlays();
			return true;
		}
		if (name === "r") {
			this.handlers.onRewind?.(this.promptItems[this.promptIndex]!.id);
			this.closeOverlays();
			return true;
		}
		if (name === "escape") {
			this.closeOverlays();
			return true;
		}
		return ctrl;
	}

	/** Состояние RPC-воркера из watchdog: строка в инфобаре + подсказки. */
	setRpcState(state: { status: string; exitCode?: number; restarts?: number }): void {
		this.rpcState = state;
		this.renderStatus();
		this.renderer.requestRender?.();
	}

	requestRender(): void {
		this.renderer.requestRender?.();
	}

	/** Вернуть фокус в композер (после авто-прерывания зависшего стрима). */
	focusComposer(): void {
		try {
			this.renderer.focusRenderable(this.textarea);
		} catch {
			// old renderer/focus manager
		}
		try {
			this.textarea.focus();
		} catch {
			// textarea уничтожен
		}
		this.renderer.requestRender?.();
	}

	/**
	 * Переносит модалку из renderer.root в наш корень последним ребёнком:
	 * так она гарантированно рисуется поверх ленты (zIndex соседей не спасал).
	 */
	attachOverlay(node: BoxRenderable): void {
		if (isSheetHosted(node)) {
			this.syncSheetOpen();
			this.renderer.requestRender?.();
			return;
		}
		try {
			this.renderer.root.remove(node);
		} catch {
			// уже не в renderer.root
		}
		node.zIndex = 500;
		this.root.add(node);
		this.renderer.requestRender?.();
	}

	/**
	 * Пока открыта шторка, autocompleteDock вынимается из flex-потока целиком.
	 * height: 0 недостаточно: скрытый, но присутствующий узел всё равно может
	 * занять строку и дать чёрную полосу #111111 над композером.
	 */
	syncSheetOpen(): void {
		const open = this.sheetDock.getChildren().length > 0;
		if (open === this.sheetOpen) return;
		this.sheetOpen = open;
		this.autocompleteDock.height = 0;
		if (open) {
			this.dismissAutocomplete();
			try {
				this.root.remove(this.autocompleteDock);
			} catch {
				// уже вынут
			}
		} else {
			this.autocompleteDock.visible = true;
			try {
				this.root.insertBefore(this.autocompleteDock, this.composerTopRule);
			} catch {
				try {
					this.root.add(this.autocompleteDock);
				} catch {
					// renderer уже закрыт
				}
			}
			this.autocompleteDock.height = 0;
		}
		this.renderInspector();
		this.renderQueue();
		this.renderComposerRule();
		this.syncShortHistoryToViewport();
		this.renderer.requestRender?.();
	}

	/** Верхняя граница композера: обычный `─`; на Esc плавно гаснет из `--warn` в `--rule`. */
	private renderComposerRule(now = Date.now()): void {
		if (!this.composerTopRule || !this.composerTopRuleText) return;
		const width = Math.max(1, this.renderer.width);
		const colors = this.themeValue.colors;
		let fg = colors.rule;
		if (this.composerFlashStartedAt !== undefined) {
			fg = composerRuleFlashColor(colors, (now - this.composerFlashStartedAt) / COMPOSER_FLASH_MS);
		}
		this.composerTopRule.backgroundColor = colors.bg;
		this.composerTopRuleText.content = styled([{ text: "─".repeat(width), fg }]);
		this.renderer.requestRender?.();
	}

	/** Сколько строк может занять textarea: не больше 8 и не больше 35% экрана. */
	private composerRowCap(): number {
		return Math.max(1, Math.min(COMPOSER_MAX_ROWS, Math.floor(this.renderer.height * 0.35)));
	}

	/** Ширина textarea: ширина композера минус paddingX (1+1) и промпт `> ` (2). */
	private composerTextWidth(): number {
		const fromRenderer = Math.floor(this.renderer.width) - 4;
		if (fromRenderer > 0) return fromRenderer;
		const actual = Math.floor(Number(this.textarea.width) || 0);
		return Math.max(1, actual);
	}

	/**
	 * Точное число визуальных строк из editor view, когда его viewport уже
	 * совпадает с текущей шириной. Сразу после resize layout может быть ещё
	 * старым — тогда считаем сами по plainText.
	 */
	private composerLineCount(text: string, width: number, cap: number): number {
		const fallback = desiredComposerRows(text, width, cap);
		try {
			const view = this.textarea.editorView;
			const total = view.getTotalVirtualLineCount();
			const viewport = view.getViewport();
			if (Number.isFinite(total) && total >= 1 && viewport.width === width) {
				return Math.max(1, Math.min(cap, total));
			}
		} catch {
			// view мог быть уже уничтожен
		}
		return fallback;
	}

	/**
	 * Подгоняет высоту textarea/композера под число визуальных строк ввода.
	 * Промпт `> ` остаётся на первой строке, снизу — только border.
	 */
	private syncComposerHeight(): void {
		if (!this.textarea || !this.composer) return;
		const width = this.composerTextWidth();
		const cap = this.composerRowCap();
		const desired = this.composerLineCount(this.getInput(), width, cap);
		if (Number(this.textarea.height) !== desired) this.textarea.height = desired;
		const composerHeight = desired + 1;
		if (Number(this.composer.height) !== composerHeight) {
			this.composer.height = composerHeight;
			// Высота ввода участвует в бюджете инспектора и низе ленты.
			if (this.inspectorAttached) this.scheduleInspector();
			this.applyWindow(true);
		}
		this.popup?.setComposerRows(this.bottomRows());
		this.renderer.requestRender?.();
	}

	/** Полный пересчёт раскладки после изменения размеров терминала. */
	private handleResize(): void {
		this.syncComposerHeight();
		this.renderComposerRule();
		this.renderTranscript();
		this.renderStatus();
		this.renderInspector();
		this.renderQueue();
		this.renderNewOutputRow();
		if (this.generation) this.renderGeneration(Date.now(), false);
		if (this.promptsBox) {
			this.promptsBox.maxHeight = Math.max(8, Math.floor(this.renderer.height * 0.48));
			this.renderPrompts();
		}
		this.popup?.setComposerRows(this.bottomRows());
		this.popup?.update(this.autocomplete?.state ?? null);
		this.renderer.requestRender?.();
	}

	/** Подключает выпадающий список `/` и `@` над композером. */
	initAutocomplete(catalog: readonly SlashCommandInfo[], cwd: string): void {
		this.cwd = cwd;
		this.autocomplete = new AutocompleteController({ cwd });
		this.autocomplete.setCatalog(catalog as SlashCommandInfo[]);
		this.popup = new AutocompletePopup(this.renderer, this.themeValue.colors, {
			host: this.autocompleteDock,
			composerRows: this.bottomRows(),
			onPick: (item) => {
				if (!this.autocomplete?.selectById(item.id)) return;
				const accepted = this.autocomplete.accept(this.getInput());
				if (!accepted) return;
				this.setInput("");
				this.dismissAutocomplete();
				this.handlers.onSubmit(accepted.text.trim(), "followUp", [...this.attachments]);
			},
		});
		this.updateAutocomplete();
	}

	/** Каталог обновился (available_commands_update из omp). */
	setCommandCatalog(catalog: readonly SlashCommandInfo[]): void {
		this.autocomplete?.setCatalog(catalog as SlashCommandInfo[]);
		this.updateAutocomplete();
	}

	/** Сменить рабочий каталог после cross-cwd переключения сессии. */
	setCwd(cwd: string): void {
		if (this.cwd === cwd) return;
		this.cwd = cwd;
		this.info.cwd = cwd;
		this.autocomplete?.setCwd(cwd);
		this.updateAutocomplete();
		this.renderer.requestRender?.();
	}

	/** Сколько строк занято низом: верхняя линия + композер + инфобар (2) + dock/notice/newOutput/generation. */
	private bottomRows(): number {
		const ruleRows = Math.max(1, Number(this.composerTopRule.height) || 1);
		const composerRows = Math.max(1, Number(this.composer.height) || 1);
		let rows = ruleRows + composerRows + 2;
		if (this.inspectorAttached) rows += Math.max(1, this.inspectorRows);
		if (this.queueAttached) rows += Math.max(1, this.queueRows);
		if (this.attachmentRows > 0) rows += this.attachmentRows;
		if (this.noticeText) rows += 1;
		if (this.pendingOutput) rows += 1;
		if (this.generation) rows += 1;
		if (this.sheetDock.getChildren().length > 0) rows += Math.max(1, Number(this.sheetDock.height) || 1);
		return rows;
	}

	/** Пересчитать попап после любого изменения инпута/курсора. */
	updateAutocomplete(): void {
		this.syncComposerHeight();
		if (!this.autocomplete) return;
		const wasOpen = Boolean(this.autocomplete.state);
		const text = this.getInput();
		const cursor = Math.max(0, Math.min(text.length, this.textarea.cursorOffset ?? text.length));
		const trigger = this.autocomplete.detect(text, cursor);
		if (trigger?.kind === "mention") this.autocomplete.ensureFiles(this.cwd);
		const state = this.autocomplete.update(text, cursor);
		if (state?.trigger.kind === "mention") this.autocomplete.ensureFiles(this.cwd);
		const isOpen = Boolean(this.autocomplete.state);
		// Ввод буквы не должен перестраивать ScrollBox/правило композера.
		if (wasOpen !== isOpen) {
			this.renderComposerRule();
			this.renderInspector();
			this.renderQueue();
			// Убрали `/`/`@` из инпута — попап обязан исчезнуть вместе с триггером.
			if (!isOpen) this.popup?.update(null);
		}
		if (isOpen) {
			this.popup?.setComposerRows(this.bottomRows());
			this.popup?.update(this.autocomplete.state);
			this.renderer.requestRender?.();
		}
	}

	get autocompleteOpen(): boolean {
		return Boolean(this.autocomplete?.state);
	}

	moveAutocomplete(delta: number): void {
		this.autocomplete?.move(delta);
		const state = this.autocomplete?.state ?? null;
		this.popup?.update(state);
		this.renderer.requestRender?.();
	}

	dismissAutocomplete(): void {
		const wasOpen = Boolean(this.autocomplete?.state);
		this.autocomplete?.close();
		this.popup?.update(null);
		if (wasOpen) {
			this.renderInspector();
			this.renderQueue();
			this.renderComposerRule();
		}
		this.renderer.requestRender?.();
	}

	/** Tab: принять выбранную команду в инпут. */
	acceptAutocomplete(): boolean {
		if (!this.autocomplete?.state) return false;
		const accepted = this.autocomplete.accept(this.getInput());
		if (!accepted) return false;
		this.setInput(withArgumentSuffix(accepted.text), { cursor: "end" });
		this.dismissAutocomplete();
		return true;
	}

	setTheme(theme: Theme): void {
		this.themeValue = theme;
		this.generationRenderKey = "";
		this.markdownCaches.clear();
		this.selectedBg = theme.colors.accent;
		this.selectedFg = theme.colors.bg;
		const t = theme.colors;
		this.renderer.setBackgroundColor?.(t.bg);
		this.root.backgroundColor = t.bg;
		this.scroll.backgroundColor = t.bg;
		this.scroll.verticalScrollBar.trackOptions = { backgroundColor: t.bg, foregroundColor: t.rule };
		this.content.backgroundColor = t.bg;
		this.topSpacer.backgroundColor = t.bg;
		this.bottomSpacer.backgroundColor = t.bg;
		this.sheetDock.backgroundColor = t.bg;
		this.autocompleteDock.backgroundColor = t.bg;
		this.newOutputRow.backgroundColor = t.bg;
		this.inspectorBox.backgroundColor = t.bg;
		this.queueBox.backgroundColor = t.bg;
		this.attachmentBox.backgroundColor = t.bg;
		this.generationRow.backgroundColor = t.bg;
		this.noticeRow.backgroundColor = t.bg;
		this.composer.backgroundColor = t.bg;
		this.composer.borderColor = t.rule;
		this.promptText.fg = t.muted;
		this.textarea.backgroundColor = t.bg;
		this.textarea.focusedBackgroundColor = t.bg;
		this.textarea.textColor = t.fg;
		this.textarea.focusedTextColor = t.fg;
		this.textarea.selectionBg = t.userBg;
		this.textarea.selectionFg = t.fg;
		this.textarea.cursorColor = t.accent;
		this.statusBar.backgroundColor = t.bg;
		this.infoLine1.fg = t.muted;
		this.infoLine2.fg = t.muted;
		this.generationText.fg = t.muted;
		this.renderComposerRule();
		this.renderTranscript();
		this.renderStatus();
		this.renderInspector();
		this.renderQueue();
		this.renderAttachments();
		this.renderNewOutputRow();
		if (this.generation) this.renderGeneration(Date.now(), false);
		if (this.noticeText) this.renderNotice();
		if (this.promptsBox) {
			this.promptsBox.borderColor = t.accent;
			this.promptsBox.backgroundColor = t.bg;
			this.renderPrompts();
		}
		this.popup?.setTheme(t);
		this.renderer.requestRender?.();
	}

	setPlanMode(enabled: boolean): void {
		if (this.planMode === enabled) return;
		this.planMode = enabled;
		this.renderStatus();
	}

	setVibeMode(enabled: boolean): void {
		if (this.vibeMode === enabled) return;
		this.vibeMode = enabled;
		this.renderStatus();
	}

	setPreciseMode(enabled: boolean): void {
		if (this.preciseMode === enabled) return;
		this.preciseMode = enabled;
		this.renderStatus();
	}

	/** Текст индикатора /loop (`>> loop`, `>> loop 2/10`, `>> loop paused`). */
	setLoopState(label: string | undefined): void {
		if (this.loopState === label) return;
		this.loopState = label;
		this.renderStatus();
	}

	setCancelKeyHint(hint: string): void {
		const next = hint.trim() || "shift+esc";
		if (next === this.cancelKeyHint) return;
		this.cancelKeyHint = next;
		this.generationRenderKey = "";
		if (this.generation) this.renderGeneration(Date.now(), false);
		if (this.stateValue.blocks.length > 0) this.renderTranscript();
	}

	/** Живая скорость анимаций 0.20–2.00 (1.00x = 50ms, 0.60x ≈ 83ms). */
	setAnimationSpeed(speed: number): void {
		const next = normalizeAnimationSpeed(speed);
		if (next === this.animationSpeed) return;
		this.animationSpeed = next;
		this.stopAnimationTimer();
		this.syncAnimationLoop();
	}

	/** Плавная --warn-вспышка верхней линии композера при отмене активного хода. */
	flashComposerRule(): void {
		if (this.composerFlashTimer) {
			clearTimeout(this.composerFlashTimer);
			this.flashTimers.delete(this.composerFlashTimer);
			this.composerFlashTimer = undefined;
		}
		this.composerFlashStartedAt = Date.now();
		this.renderComposerRule();
		const schedule = (): void => {
			const timer = setTimeout(() => {
				this.flashTimers.delete(timer);
				if (this.composerFlashTimer === timer) this.composerFlashTimer = undefined;
				if (this.composerFlashStartedAt === undefined) return;
				const now = Date.now();
				this.renderComposerRule(now);
				if (now - this.composerFlashStartedAt >= COMPOSER_FLASH_MS) {
					this.composerFlashStartedAt = undefined;
					this.renderComposerRule(now);
					return;
				}
				schedule();
			}, COMPOSER_FADE_FRAME_MS);
			timer.unref?.();
			this.composerFlashTimer = timer;
			this.flashTimers.add(timer);
		};
		schedule();
	}

	/** Погасить все вспышки и остановить анимационный цикл (abort/new/resume/clear). */
	cancelTransientAnimations(): void {
		this.clearTransientAnimations(true);
	}

	private clearTransientAnimations(repaint: boolean): void {
		this.animationsPaused = true;
		this.stopAnimationTimer();
		const affected = new Set<string>(this.toolFlashIds);
		if (this.promptFlashId) affected.add(this.promptFlashId);
		for (const timer of this.flashTimers) clearTimeout(timer);
		this.flashTimers.clear();
		this.toolFlashTimers.clear();
		this.toolFlashIds.clear();
		this.promptFlashId = undefined;
		this.promptFlashTimer = undefined;
		this.composerFlashStartedAt = undefined;
		this.composerFlashTimer = undefined;
		this.promptJumpIndex = undefined;
		if (!repaint) return;
		for (const id of affected) this.refreshBlockById(id);
		this.renderComposerRule();
		this.renderer.requestRender?.();
	}

	private flashUserPrompt(id: string): void {
		const exists = this.stateValue.blocks.some((block) => block.kind === "user" && block.id === id);
		if (!exists) return;
		const previous = this.promptFlashId;
		if (this.promptFlashTimer) {
			clearTimeout(this.promptFlashTimer);
			this.flashTimers.delete(this.promptFlashTimer);
			this.promptFlashTimer = undefined;
		}
		this.promptFlashId = id;
		if (previous && previous !== id) this.refreshBlockById(previous);
		this.refreshBlockById(id);
		const timer = setTimeout(() => {
			this.flashTimers.delete(timer);
			if (this.promptFlashTimer === timer) this.promptFlashTimer = undefined;
			if (this.promptFlashId !== id) return;
			this.promptFlashId = undefined;
			this.refreshBlockById(id);
			this.renderer.requestRender?.();
		}, PROMPT_FLASH_MS);
		timer.unref?.();
		this.flashTimers.add(timer);
		this.promptFlashTimer = timer;
	}

	setState(state: UiState): void {
		const previous = this.stateValue;
		const anchor = this.follow ? undefined : this.captureScrollAnchor();
		this.stateValue = state;
		if (previous.blocks.length !== state.blocks.length) this.promptJumpIndex = undefined;
		this.trackToolCompletions(previous.blocks, state.blocks);
		const hadNewBlocks = previous.blocks.length !== state.blocks.length;
		const firstChanged = firstChangedBlock(previous.blocks, state.blocks);
		const lastChanged = lastChangedBlock(previous.blocks, state.blocks, firstChanged);
		// Полная пересборка нужна только при смене темы/размера или удалении
		// блоков. На стриминговых дельтах перерисовываем только изменившийся
		// диапазон блоков, а не всю ленту после него.
		let full = false;
		let grew = false;
		// Появление/исчезновение todo- и task-дублей меняет видимость
		// activity/tool-блоков по всей ленте: пересобираем её целиком.
		const duplicatesChanged =
			this.hasTodoToolIn(previous.blocks) !== this.hasTodoToolIn(state.blocks) ||
			this.hasTaskActivityIn(previous.blocks) !== this.hasTaskActivityIn(state.blocks);
		if (firstChanged === 0 || state.blocks.length < previous.blocks.length || duplicatesChanged) {
			this.renderTranscript(anchor);
			full = true;
		} else if (firstChanged === previous.blocks.length && state.blocks.length > previous.blocks.length) {
			// Дописывание в конец: не пересобираем всю ленту (на длинной
			// истории каждый tool-блок стоил full rebuild и раздувал RSS).
			grew = this.appendTranscriptBlocks(firstChanged);
		} else if (firstChanged > 0 && lastChanged >= firstChanged) {
			grew = this.renderTranscriptRange(firstChanged, lastChanged, previous.blocks.length, anchor);
		}
		if (!full && previous.session !== state.session) this.refreshHeader();
		if (
			full ||
			previous.todos !== state.todos ||
			previous.subagents !== state.subagents ||
			previous.jobs !== state.jobs ||
			previous.dockExpanded !== state.dockExpanded
		) {
			this.scheduleInspector();
		}
		if (full || previous.steering !== state.steering || previous.followUp !== state.followUp) {
			this.renderQueue();
		}
		if (full || previous.session !== state.session) this.renderStatus();
		this.trackScroll(hadNewBlocks, grew);
		this.syncAnimationLoop();
	}

	/** Живая строка над композером; undefined — скрыть. */
	setGeneration(status: GenerationStatus | undefined): void {
		const wasVisible = this.generation !== undefined;
		this.generation = status;
		if (status) this.animationsPaused = false;
		if (!status) {
			this.generationRow.height = 0;
			this.generationText.content = "";
			this.generationRenderKey = "";
			if (wasVisible) this.syncShortHistoryToViewport();
			this.renderer.requestRender?.();
			this.syncAnimationLoop();
			return;
		}
		if (!wasVisible || this.generationRow.height !== 1) {
			this.generationRow.height = 1;
			this.syncShortHistoryToViewport();
		}
		this.renderGeneration(Date.now(), false);
		this.syncAnimationLoop();
	}

	private hasPendingTool(): boolean {
		return this.stateValue.blocks.some((block) => block.kind === "tool" && block.status === "pending");
	}

	private hasRunningSubagents(): boolean {
		return this.stateValue.subagents.some((agent) => agent.status === "running");
	}

	private hasActiveAnimations(): boolean {
		if (this.animationsPaused) return false;
		return (
			this.generation !== undefined ||
			this.hasRunningThinking() ||
			this.hasPendingTool() ||
			this.hasRunningSubagents()
		);
	}

	private stopAnimationTimer(): void {
		if (this.animationTimer) {
			clearTimeout(this.animationTimer);
			this.animationTimer = undefined;
		}
		this.animationTimerDelay = 0;
	}

	private syncAnimationLoop(): void {
		const animations = this.hasActiveAnimations();
		const needLoop = animations || this.inspectorAttached;
		if (!needLoop) {
			this.stopAnimationTimer();
			return;
		}
		const delay = animations ? animationTickMs(this.animationSpeed) : 1000;
		if (this.animationTimer && this.animationTimerDelay === delay) return;
		this.stopAnimationTimer();
		this.animationTimerDelay = delay;
		this.animationTimer = setTimeout(() => {
			this.animationTimer = undefined;
			this.animationTimerDelay = 0;
			this.onAnimationTick();
		}, delay);
	}

	private onAnimationTick(): void {
		const now = Date.now();
		const animations = this.hasActiveAnimations();
		if (animations) this.animationTick += 1;
		let changed = false;
		if (this.generation) {
			this.renderGeneration(now, animations);
			changed = true;
		}
		if (this.hasRunningThinking() && !this.selection.active) {
			this.refreshThinkingLines(now);
			changed = true;
		}
		if (this.hasPendingTool()) {
			this.refreshPendingToolDots();
			changed = true;
		}
		if (this.inspectorAttached) {
			if (now - this.lastInspectorTick >= 1000) {
				this.lastInspectorTick = now;
				this.renderInspector();
			} else {
				this.refreshInspectorAnimations();
			}
			changed = true;
		}
		if (changed) this.renderer.requestRender?.();
		this.syncAnimationLoop();
	}

	private refreshPendingToolDots(): void {
		const colors = this.themeValue.colors;
		const pulse = toolPulseColor(colors, this.animationTick);
		for (const render of this.blockRenders) {
			const block = this.stateValue.blocks.find((entry) => entry.id === render.id);
			if (!block || block.kind !== "tool" || block.status !== "pending") continue;
			const line = render.lines.find((entry) => entry.click?.kind === "tool" && entry.click.id === block.id);
			const dot = line?.parts[0];
			if (!line || !dot || !dot.text.startsWith("●")) continue;
			dot.fg = pulse;
			this.updateBlockNode(render, render.lines, render.trimmed === true);
		}
	}

	private refreshInspectorAnimations(): void {
		if (!this.inspectorAgentsTab && this.inspectorAgentSpinners.size === 0) return;
		const colors = this.themeValue.colors;
		const glyph = subagentSpinnerForTick(this.animationTick);
		const color = subagentSpinnerColor(colors, this.animationTick);
		const tab = this.inspectorAgentsTab;
		if (tab) {
			tab.node.content = styled(this.inspectorAgentsTabParts(tab.count, tab.oldest, tab.selected, glyph, color));
		}
		for (const entry of this.inspectorAgentSpinners.values()) {
			if (!entry.running) continue;
			entry.marker.text = `${glyph} `;
			entry.marker.fg = color;
			entry.node.content = styled(entry.parts);
		}
	}

	private trackToolCompletions(previous: readonly Block[], next: readonly Block[]): void {
		const prevStatus = new Map<string, string>();
		for (const block of previous) {
			if (block.kind === "tool") prevStatus.set(block.id, block.status);
			else if (block.kind === "turnGroup") {
				for (const step of block.steps) {
					if (step.kind === "tool") prevStatus.set(step.id, step.status);
				}
			}
		}
		const flash = (id: string): void => {
			const existing = this.toolFlashTimers.get(id);
			if (existing) {
				clearTimeout(existing);
				this.flashTimers.delete(existing);
			}
			this.toolFlashIds.add(id);
			const timer = setTimeout(() => {
				this.flashTimers.delete(timer);
				this.toolFlashTimers.delete(id);
				if (!this.toolFlashIds.delete(id)) return;
				this.refreshBlockById(id);
				this.renderer.requestRender?.();
			}, TOOL_FLASH_MS);
			timer.unref?.();
			this.flashTimers.add(timer);
			this.toolFlashTimers.set(id, timer);
		};
		for (const block of next) {
			if (block.kind === "tool") {
				if (block.status === "ok" && prevStatus.get(block.id) === "pending") flash(block.id);
			} else if (block.kind === "turnGroup") {
				for (const step of block.steps) {
					if (step.kind === "tool" && step.status === "ok" && prevStatus.get(step.id) === "pending") flash(step.id);
				}
			}
		}
	}

	private refreshBlockById(id: string): void {
		const index = this.stateValue.blocks.findIndex((block) => block.id === id);
		if (index < 0) return;
		const block = this.stateValue.blocks[index]!;
		const render = this.blockRenders[index];
		if (!render || render.id !== block.id) {
			this.renderTranscript();
			return;
		}
		this.updateBlockIncremental(index, block);
		this.renderer.requestRender?.();
	}

	private renderGeneration(now: number, advanceFrame: boolean): void {
		const status = this.generation;
		if (!status) return;
		// Кадр спиннера двигает только базовый animationSpeed-тикер. Стриминговые обновления
		// меняют текст/токены, но не дёргают анимацию рывками.
		if (advanceFrame) this.generationFrame = (this.generationFrame + 1) % 10;
		const segments = generationLineSegments({
			frame: this.generationFrame,
			action: status.action,
			startedAt: status.startedAt,
			now,
			tokens: status.tokens,
			retry: status.retry,
			stalledMs: status.stalledMs,
			cancelHint: this.cancelKeyHint,
		});
		const lineLength = segments.reduce((sum, segment) => sum + segment.text.length, 0);
		const width = Math.max(1, this.renderer.width - 2);
		const padded = Math.max(0, width - lineLength);
		const warn = status.stalledMs !== undefined;
		const key = `${warn ? 1 : 0}:${width}:${this.cancelKeyHint}:${segments.map((segment) => `${segment.role}:${segment.text}`).join("\u0000")}`;
		// setGeneration приходит на каждый стриминговый чанк; без этого кэша
		// одинаковые кадры переписывали бы TextRenderable и рендерили лишний раз.
		if (key === this.generationRenderKey) return;
		this.generationRenderKey = key;
		const colors = this.themeValue.colors;
		const parts = segments.map((segment) => ({
			text: segment.text,
			fg: warn ? colors.warn : segment.role === "spinner" ? colors.accent : colors.muted,
		}));
		if (padded > 0) parts.push({ text: " ".repeat(padded), fg: warn ? colors.warn : colors.muted });
		this.generationText.content = styled(parts);
		this.renderer.requestRender?.();
	}

	/**
	 * Статус над композером: информационный — muted и исчезает через 3s,
	 * ошибка — warn и живёт 5s. Таймер перезапускается на каждом сообщении.
	 */
	setNotice(text: string, level?: "info" | "error"): void {
		if (this.noticeTimer) clearTimeout(this.noticeTimer);
		this.noticeTimer = undefined;
		this.noticeText = text;
		this.noticeLevel =
			level ??
			(/(^|\b)(error|failed|failure|cannot|unable|denied|timeout)(\b|:)/i.test(text) ? "error" : "info");
		this.renderNotice();
		if (!text) return;
		this.noticeTimer = setTimeout(() => {
			this.noticeTimer = undefined;
			if (this.noticeText !== text) return;
			this.noticeText = "";
			this.renderNotice();
		}, this.noticeLevel === "error" ? 5_000 : 3_000);
		this.noticeTimer.unref?.();
	}

	private renderNotice(): void {
		for (const child of this.noticeRow.getChildren()) child.destroy();
		if (!this.noticeText) {
			this.noticeRow.height = 0;
			this.syncShortHistoryToViewport();
			this.renderer.requestRender?.();
			return;
		}
		this.noticeRow.height = 1;
		this.syncShortHistoryToViewport();
		this.noticeRow.add(
			new TextRenderable(this.renderer, {
				content: styled([
					{ text: this.noticeText, fg: this.noticeLevel === "error" ? this.themeValue.colors.warn : this.themeValue.colors.muted },
				]),
				truncate: true,
				selectable: false,
			}),
		);
		this.renderer.requestRender?.();
	}

	getInput(): string {
		return this.textarea.plainText ?? "";
	}

	getCursorOffset(): number {
		try {
			return this.textarea.cursorOffset ?? this.getInput().length;
		} catch {
			return this.getInput().length;
		}
	}

	getAttachments(): readonly PromptImage[] {
		return this.attachments;
	}

	/** Показать прикреплённые к следующему prompt картинки над композером. */
	setAttachments(images: readonly PromptImage[]): void {
		this.attachments = [...images];
		this.renderAttachments();
	}

	setInput(text: string, options: { cursor?: "start" | "end" | "keep" } = {}): void {
		this.textarea.setText(text);
		if (options.cursor === "end") this.moveCursorToEnd();
		else if (options.cursor === "start") this.textarea.cursorOffset = 0;
		this.updateAutocomplete();
	}

	moveCursorToEnd(): void {
		try {
			this.textarea.cursorOffset = this.getInput().length;
		} catch {
			// старый рендерер мог не знать offset
		}
	}

	/** Номер логической строки с курсором (0-based). */
	cursorRow(): number {
		try {
			return this.textarea.logicalCursor?.row ?? 0;
		} catch {
			return 0;
		}
	}

	lineCount(): number {
		try {
			return this.textarea.lineCount ?? 1;
		} catch {
			return 1;
		}
	}

	cursorOnFirstLine(): boolean {
		return this.cursorRow() === 0;
	}

	cursorOnLastLine(): boolean {
		return this.cursorRow() >= this.lineCount() - 1;
	}

	markSteerSubmit(): void {
		this.nextSubmitSteer = true;
	}

	isComposerFocused(): boolean {
		return this.textarea.focused;
	}

	/** Shift+Enter / Ctrl+J: перевод строки в позиции курсора, без submit. */
	insertNewline(): void {
		if (!this.textarea.newLine()) this.textarea.insertText("\n");
		this.syncComposerHeight();
		this.updateAutocomplete();
		this.renderer.requestRender?.();
	}

	/** Вставка текста из системного буфера в позицию курсора. */
	insertText(text: string): void {
		if (!text) return;
		this.textarea.insertText(text);
		this.syncComposerHeight();
		this.updateAutocomplete();
		this.renderer.requestRender?.();
	}

	/** Последний submit, если он был только что: для Alt/Ctrl+Enter после textarea. */
	takeRecentSubmit(withinMs = 600): string | undefined {
		const last = this.lastSubmit;
		if (!last || Date.now() - last.at > withinMs) return undefined;
		this.lastSubmit = undefined;
		return last.text;
	}

	submit(behavior?: "followUp" | "steer"): void {
		const mode = behavior ?? (this.nextSubmitSteer ? "steer" : "followUp");
		this.nextSubmitSteer = false;
		const text = this.getInput().trim();
		if (!text && this.attachments.length === 0) return;
		const now = Date.now();
		const signature = text || `[images:${this.attachments.length}]`;
		if (this.lastSubmit && this.lastSubmit.text === signature && this.lastSubmit.images === this.attachments.length && now - this.lastSubmit.at < 250) return;
		this.lastSubmit = { text: signature, images: this.attachments.length, at: now };
		this.textarea.setText("");
		this.syncComposerHeight();
		this.dismissAutocomplete();
		this.handlers.onSubmit(text, mode, [...this.attachments]);
	}



	/** Отладочный дамп Yoga-дерева (только для PTY-диагностики). */
	debugLayout(): string {
		const lines: string[] = [];
		const walk = (node: Renderable, depth: number): void => {
			const text = node instanceof TextRenderable ? String(node.content ?? "") : "";
			const label = text ? ` text=${JSON.stringify(text.slice(0, 40))}` : "";
			lines.push(
				`${"  ".repeat(depth)}${node.constructor.name} id=${node.id || "-"} visible=${node.visible} y=${node.y} screenY=${node.screenY} h=${node.height}${label}`,
			);
			for (const child of node.getChildren()) walk(child, depth + 1);
		};
		walk(this.root, 0);
		return lines.join("\n");
	}

	destroy(): void {
		this.renderer.off("resize", this.onResize);
		this.introStart = 0;
		clearTimeout(this.introTimer);
		this.introTimer = undefined;
		this.clearTransientAnimations(false);
		clearTimeout(this.inspectorTimer);
		clearTimeout(this.noticeTimer);
		for (const timer of this.flashTimers) clearTimeout(timer);
		this.flashTimers.clear();
		this.stopAnimationTimer();
		setSheetHost(undefined);
	}

	// ── tabbed inspector + queue strips ────────────────────────────────────────

	private detachInspector(): void {
		this.inspectorAgentsTab = undefined;
		this.inspectorAgentSpinners.clear();
		for (const child of this.inspectorBox.getChildren()) child.destroy();
		this.inspectorBox.height = 0;
		if (this.inspectorAttached) {
			try {
				this.root.remove(this.inspectorBox);
			} catch {
				// уже вынут
			}
		}
		this.inspectorAttached = false;
		this.inspectorRows = 0;
		this.syncShortHistoryToViewport();
	}

	private ensureInspector(): void {
		if (this.inspectorAttached) return;
		try {
			this.root.insertBefore(this.inspectorBox, this.generationRow);
		} catch {
			this.root.add(this.inspectorBox);
		}
		this.inspectorAttached = true;
	}

	private detachQueue(): void {
		for (const child of this.queueBox.getChildren()) child.destroy();
		this.queueBox.height = 0;
		if (this.queueAttached) {
			try {
				this.root.remove(this.queueBox);
			} catch {
				// уже вынут
			}
		}
		this.queueAttached = false;
		this.queueRows = 0;
		this.syncShortHistoryToViewport();
	}

	private ensureQueue(): void {
		if (this.queueAttached) return;
		try {
			this.root.insertBefore(this.queueBox, this.autocompleteDock);
		} catch {
			try {
				this.root.insertBefore(this.queueBox, this.composerTopRule);
			} catch {
				this.root.add(this.queueBox);
			}
		}
		this.queueAttached = true;
	}

	private static seconds(startedAt: number, finishedAt?: number): string {
		const end = finishedAt ?? Date.now();
		return `${Math.max(0, Math.round((end - startedAt) / 1000))}s`;
	}

	private static clip(text: string, width: number): string {
		const one = text.replace(/\s+/g, " ").trim();
		if (width <= 0) return "";
		if (one.length <= width) return one;
		return `${one.slice(0, Math.max(1, width - 1)).trimEnd()}…`;
	}

	private static clipDisplayLine(text: string, width: number): string {
		const one = text.replace(/\s+/g, " ").trim();
		if (width <= 0) return "";
		if (displayWidth(one) <= width) return one;
		let out = "";
		let used = 0;
		for (const char of one) {
			const charWidth = displayWidth(char);
			if (used + charWidth > width - 1) break;
			out += char;
			used += charWidth;
		}
		return `${out}…`;
	}

	private static partsText(parts: readonly LinePart[]): string {
		return parts.map((part) => part.text).join("");
	}

	/** Subagent progress может идти 60 раз/с: инспектор пересобираем не чаще 20 FPS. */
	private scheduleInspector(): void {
		this.inspectorDirty = true;
		if (this.inspectorTimer) return;
		this.inspectorTimer = setTimeout(() => {
			this.inspectorTimer = undefined;
			if (!this.inspectorDirty) return;
			this.inspectorDirty = false;
			this.renderInspector();
		}, 50);
		this.inspectorTimer.unref?.();
	}

	private inspectorAgentsTabParts(
		count: number,
		oldest: number,
		selected: boolean,
		glyph: string,
		color: string,
	): LinePart[] {
		const t = this.themeValue.colors;
		return [
			{ text: `${glyph} `, fg: color },
			{ text: `${count} agent${count === 1 ? "" : "s"} (${App.seconds(oldest)})`, fg: selected ? t.accent : t.muted, bold: selected },
			{ text: "   ", fg: t.bg },
		];
	}

	/** Одна строка вкладок + (при раскрытии) панель выбранной секции. */
	private renderInspector(): void {
		const t = this.themeValue.colors;
		const state = this.stateValue;
		this.inspectorAgentsTab = undefined;
		this.inspectorAgentSpinners.clear();
		// Шторка/автокомплит получают всё место: нижние панели временно убираем
		// из flex-потока, иначе лента/подсказки вылезают за экран.
		if (this.sheetDock.getChildren().length > 0 || this.autocomplete?.state) {
			this.detachInspector();
			this.syncAnimationLoop();
			return;
		}
		const runningAgents = state.subagents.filter((agent) => agent.status === "running");
		const todos = state.todos.flatMap((phase) => phase.tasks);
		const doneTodos = todos.filter((task) => task.status === "completed").length;
		// task/subagent-джобы живут во вкладке agents, не в bg job.
		const runningJobs = state.jobs.filter((job) => job.status === "running" && isRealBackgroundJob(job));
		const tabs: Array<{ id: "agents" | "todos" | "jobs"; label: LinePart[] }> = [];
		if (runningAgents.length > 0) {
			const oldest = Math.min(...runningAgents.map((agent) => agent.startedAt));
			tabs.push({
				id: "agents",
				label: this.inspectorAgentsTabParts(
					runningAgents.length,
					oldest,
					false,
					subagentSpinnerForTick(this.animationTick),
					subagentSpinnerColor(t, this.animationTick),
				),
			});
		}
		if (todos.length > 0 && doneTodos < todos.length) {
			tabs.push({
				id: "todos",
				label: [
					{ text: "✓ ", fg: t.success },
					{ text: `${doneTodos}/${todos.length} todos`, fg: t.muted },
				],
			});
		}
		if (runningJobs.length > 0) {
			tabs.push({
				id: "jobs",
				label: [
					{ text: "● ", fg: t.accent },
					{ text: `${runningJobs.length} bg job${runningJobs.length === 1 ? "" : "s"}`, fg: t.muted },
				],
			});
		}

		if (tabs.length === 0) {
			this.detachInspector();
			this.syncShortHistoryToViewport();
			this.renderer.requestRender?.();
			this.syncAnimationLoop();
			return;
		}
		this.ensureInspector();
		for (const child of this.inspectorBox.getChildren()) child.destroy();
		if (!this.inspectorTabPinned || !tabs.some((tab) => tab.id === this.inspectorTab)) {
			this.inspectorTab = tabs[0]!.id;
			this.inspectorTabPinned = false;
		}
		const active = tabs.find((tab) => tab.id === this.inspectorTab) ?? tabs[0]!;

		const width = Math.max(20, Math.floor(this.renderer.width));
		const rule = new TextRenderable(this.renderer, {
			content: styled([{ text: "─".repeat(width), fg: t.rule }]),
			wrapMode: "none",
			truncate: true,
			selectable: false,
		});
		this.inspectorBox.add(rule);

		const tabBar = new BoxRenderable(this.renderer, {
			flexDirection: "row",
			width: "100%",
			height: 1,
			paddingX: 1,
			backgroundColor: t.bg,
		});
		for (const tab of tabs) {
			const selected = tab.id === active.id;
			const parts: LinePart[] =
				tab.id === "agents"
					? this.inspectorAgentsTabParts(
							runningAgents.length,
							Math.min(...runningAgents.map((agent) => agent.startedAt)),
							selected,
							subagentSpinnerForTick(this.animationTick),
							subagentSpinnerColor(t, this.animationTick),
						)
					: [
							...tab.label.map((part) => {
								// Активный таб: белый жирный текст и нижняя accent-полоса.
								// Цветной остаётся только сам маркер (●/✓), как в макете.
								const marker = part.text.trimStart().startsWith("●") || part.text.trimStart().startsWith("✓");
								return {
									...part,
									// Никакого underline: он наезжал на линию панели. Активный таб
									// выделяется цветом/жирностью, маркер сохраняет свой цвет.
									fg: selected ? (marker ? part.fg : t.accent) : part.fg,
									bold: selected || part.text.startsWith("✓"),
								};
							}),
							{ text: "   ", fg: t.bg },
						];
			const node = new TextRenderable(this.renderer, {
				content: styled(parts),
				truncate: true,
				selectable: false,
			});
			if (tab.id === "agents") {
				this.inspectorAgentsTab = {
					node,
					count: runningAgents.length,
					oldest: Math.min(...runningAgents.map((agent) => agent.startedAt)),
					selected,
				};
			}
			node.onMouseDown = () => {
				if (selected) {
					this.handlers.onToggleDock();
				} else {
					this.inspectorTab = tab.id;
					this.inspectorTabPinned = true;
					this.inspectorScroll = 0;
					if (!this.stateValue.dockExpanded) this.handlers.onToggleDock();
					else this.renderInspector();
				}
			};
			tabBar.add(node);
		}
		const spacer = new BoxRenderable(this.renderer, { flexGrow: 1, height: 1, backgroundColor: t.bg });
		tabBar.add(spacer);
		const collapse = new TextRenderable(this.renderer, {
			content: styled([{ text: state.dockExpanded ? "▾ collapse" : "▸ inspect", fg: t.dim }]),
			selectable: false,
		});
		collapse.onMouseDown = () => this.handlers.onToggleDock();
		tabBar.add(collapse);
		this.inspectorBox.add(tabBar);
		this.inspectorRows = 2;

		if (!state.dockExpanded) {
			this.inspectorBox.height = 2;
			this.inspectorRows = 2;
			this.syncShortHistoryToViewport();
			this.renderer.requestRender?.();
			this.syncAnimationLoop();
			return;
		}

		type PanelLine = {
			parts: LinePart[];
			click?: () => void;
			agentSpinner?: { id: string; marker: LinePart };
		};
		const lines: PanelLine[] = [];
		if (active.id === "agents" && runningAgents.length > 0) {
			const agents = [...state.subagents].sort((a, b) => {
				if ((a.status === "running") !== (b.status === "running")) return a.status === "running" ? -1 : 1;
				return a.startedAt - b.startedAt;
			});
			const selected = agents.find((agent) => agent.id === this.selectedAgentId) ?? agents[0];
			if (selected) this.selectedAgentId = selected.id;
			const selectedIndex = Math.max(0, agents.findIndex((agent) => agent.id === selected?.id));
			const split = width >= 100;
			const leftWidth = split ? Math.max(24, Math.floor(width * 0.56)) : Math.max(20, width - 2);
			const rightWidth = split ? Math.max(10, width - leftWidth - 5) : 0;
			const logs = selected?.logs ?? (selected?.action ? [selected.action] : []);
			const rowCount = split ? Math.max(agents.length, selectedIndex + logs.length) : agents.length;
			for (let index = 0; index < rowCount; index += 1) {
				const agent = agents[index];
				if (!agent) {
					const log = split && index >= selectedIndex ? logs[index - selectedIndex] : undefined;
					if (log) lines.push({ parts: [{ text: " ".repeat(leftWidth), fg: t.bg }, { text: " │ ", fg: t.rule }, { text: App.clip(log, rightWidth), fg: t.dim }] });
					continue;
				}
				const running = agent.status === "running";
				const dot = agent.status === "error" ? t.warn : running ? t.accent : t.success;
				const marker: LinePart = running
					? { text: `${subagentSpinnerForTick(this.animationTick)} `, fg: subagentSpinnerColor(t, this.animationTick) }
					: { text: "● ", fg: dot };
				const age = App.seconds(agent.startedAt, running ? undefined : agent.finishedAt ?? agent.updatedAt);
				// В omp role — тип агента (`task`), а name/id — конкретный запуск
				// (DemoScout2). Показываем идентификатор запуска.
				const role = agent.name || agent.role || "agent";
				const tools = agent.tools ?? 0;
				// Точный бюджет шага: иначе длинный action съедает padding и
				// вертикальный разделитель уезжает на первой строке.
				const prefixWidth = 4 + role.length + 2;
				const suffixWidth = 3 + `${tools} tools · ${age}`.length;
				const step = App.clip(agent.action ?? "working", Math.max(1, leftWidth - prefixWidth - suffixWidth));
				const leftParts: LinePart[] = [
					{ text: agent.id === selected?.id ? "▸ " : "  ", fg: t.accent },
					marker,
					{ text: role, fg: t.fg, bold: true },
					{ text: `  ${step}`, fg: t.muted },
					{ text: `   ${tools} tools · ${age}`, fg: t.dim },
				];
				const leftText = App.partsText(leftParts);
				const padding = " ".repeat(Math.max(0, leftWidth - leftText.length));
				const parts: LinePart[] = [
					...leftParts,
					{ text: padding, fg: t.bg },
					...(split
						? [{ text: " │ ", fg: t.rule } as LinePart, { text: App.clip(index >= selectedIndex ? logs[index - selectedIndex] ?? "" : "", rightWidth), fg: t.dim } as LinePart]
						: []),
				];
				lines.push({
					parts,
					click: () => {
						this.selectedAgentId = agent.id;
						this.inspectorScroll = 0;
						this.renderInspector();
					},
					...(running ? { agentSpinner: { id: agent.id, marker } } : {}),
				});
			}
		} else if (active.id === "todos") {
			for (const task of todos) {
				const mark = task.status === "completed" ? "✓" : task.status === "in_progress" ? "●" : "○";
				const fg = task.status === "completed" ? t.success : task.status === "in_progress" ? t.accent : t.muted;
				lines.push({ parts: [{ text: `${mark} `, fg }, { text: task.content, fg: task.status === "pending" ? t.muted : t.fg }] });
			}
		} else if (active.id === "jobs") {
			for (const job of state.jobs) {
				if (job.status !== "running" || !isRealBackgroundJob(job)) continue;
				const age = App.seconds(job.startedAt, job.finishedAt ?? job.updatedAt);
				lines.push({
					parts: [
						{ text: "● ", fg: t.accent },
						{ text: App.clip(job.command, Math.max(12, width - 24)), fg: t.fg, bold: true },
						{ text: ` · ${age}`, fg: t.dim },
						...(job.cancellable === false ? [] : [{ text: "  [kill]", fg: t.warn } as LinePart]),
					],
					click: job.cancellable === false ? undefined : () => this.handlers.onKillJob(job.id),
				});
				if (job.output) lines.push({ parts: [{ text: `  ${App.clip(job.output.split("\n").at(-1) ?? job.output, width - 4)}`, fg: t.dim }] });
			}
		}
		if (lines.length === 0) lines.push({ parts: [{ text: "No activity", fg: t.dim }] });

		// Панель не должна выдавливать composer/инфобар: на маленьком экране
		// ужимаем её, оставляя строку транскрипта и 2 строки инфобара.
		const fixedBottomRows =
			1 +
			Math.max(1, Number(this.composer.height) || 2) +
			2 +
			Math.max(0, Number(this.queueBox.height) || 0) +
			Math.max(0, Number(this.attachmentBox.height) || 0) +
			(this.generationRow.height > 0 ? 1 : 0) +
			(this.noticeRow.height > 0 ? 1 : 0) +
			(this.newOutputRow.height > 0 ? 1 : 0);
		const maxPanelRows = Math.max(
			1,
			Math.min(lines.length, this.renderer.height - fixedBottomRows - 5),
		);
		const maxScroll = Math.max(0, lines.length - maxPanelRows);
		this.inspectorMaxScroll = maxScroll;
		this.inspectorScroll = Math.min(this.inspectorScroll, maxScroll);
		const panelRows = Math.min(maxPanelRows, lines.length);
		this.inspectorPanelRows = panelRows;
		this.inspectorPanel = new BoxRenderable(this.renderer, {
			flexDirection: "column",
			width: "100%",
			height: panelRows + 1,
			flexShrink: 0,
			border: ["top"],
			borderColor: t.rule,
			paddingX: 1,
			backgroundColor: t.bg,
		});
		this.inspectorPanel.onMouseScroll = (event: MouseEvent) => {
			const direction = event.scroll?.direction === "up" ? -1 : event.scroll?.direction === "down" ? 1 : 0;
			if (direction === 0) return;
			this.inspectorScroll = Math.max(0, Math.min(maxScroll, this.inspectorScroll + direction));
			this.renderInspector();
		};
		for (const line of lines.slice(this.inspectorScroll, this.inspectorScroll + panelRows)) {
			const row = new TextRenderable(this.renderer, {
				content: styled(line.parts),
				truncate: true,
				wrapMode: "none",
				selectable: false,
				height: 1,
			});
			if (line.click) row.onMouseDown = line.click;
			if (line.agentSpinner) {
				this.inspectorAgentSpinners.set(line.agentSpinner.id, {
					node: row,
					parts: line.parts,
					marker: line.agentSpinner.marker,
					running: true,
				});
			}
			this.inspectorPanel.add(row);
		}
		this.inspectorBox.add(this.inspectorPanel);
		// Явная линия на всю ширину между панелью и Gen Bar.
		this.inspectorBox.add(
			new TextRenderable(this.renderer, {
				content: styled([{ text: "─".repeat(width), fg: t.rule }]),
				wrapMode: "none",
				truncate: true,
				selectable: false,
			}),
		);
		this.inspectorRows = 2 + panelRows + 2;
		this.inspectorBox.height = this.inspectorRows;
		this.syncShortHistoryToViewport();
		this.renderer.requestRender?.();
		this.syncAnimationLoop();
	}

	/** PageUp/PageDown по раскрытой панели инспектора; false — скроллить ленту. */
	scrollInspector(direction: "up" | "down", options: { shift?: boolean } = {}): boolean {
		if (!this.stateValue.dockExpanded || this.inspectorMaxScroll <= 0) return false;
		const page = pageScrollStep(Math.max(1, this.inspectorPanelRows), Boolean(options.shift));
		this.inspectorScroll = Math.max(
			0,
			Math.min(this.inspectorMaxScroll, this.inspectorScroll + (direction === "up" ? -page : page)),
		);
		this.renderInspector();
		return true;
	}

	/** Строка вложений `[image N] name · WxH · size` над линией композера. */
	private renderAttachments(): void {
		const t = this.themeValue.colors;
		for (const child of this.attachmentBox.getChildren()) child.destroy();
		if (this.attachments.length === 0) {
			this.attachmentRows = 0;
			this.attachmentBox.height = 0;
			this.syncShortHistoryToViewport();
			this.renderer.requestRender?.();
			return;
		}
		const visible = this.attachments.slice(0, 4);
		visible.forEach((image, index) => {
			const row = new BoxRenderable(this.renderer, {
				flexDirection: "row",
				width: "100%",
				height: 1,
				paddingX: 1,
				backgroundColor: t.bg,
			});
			const tag = new TextRenderable(this.renderer, {
				content: styled([{ text: `[image ${index + 1}]`, fg: t.accent, bold: true }]),
				flexShrink: 0,
				selectable: false,
			});
			const dims = image.width && image.height ? ` · ${image.width}x${image.height}` : "";
			const size = image.size ? ` · ${formatImageBytes(image.size)}` : "";
			const details = ` ${image.name ?? "image"}${dims}${size}`;
			const meta = new TextRenderable(this.renderer, {
				content: styled([{ text: details, fg: t.muted }]),
				flexGrow: 1,
				flexShrink: 1,
				minWidth: 0,
				truncate: true,
				wrapMode: "none",
				selectable: false,
			});
			const remove = new TextRenderable(this.renderer, {
				content: styled([{ text: "  ×", fg: t.dim }]),
				flexShrink: 0,
				selectable: false,
			});
			remove.onMouseDown = () => this.handlers.onRemoveImage?.(index);
			row.add(tag);
			row.add(meta);
			row.add(remove);
			this.attachmentBox.add(row);
		});
		const extra = this.attachments.length - visible.length;
		if (extra > 0) {
			const row = new BoxRenderable(this.renderer, {
				flexDirection: "row",
				width: "100%",
				height: 1,
				paddingX: 1,
				backgroundColor: t.bg,
			});
			const more = new TextRenderable(this.renderer, {
				content: styled([{ text: `  +${extra} more image${extra === 1 ? "" : "s"}`, fg: t.muted }]),
				selectable: false,
			});
			row.add(more);
			this.attachmentBox.add(row);
		}
		this.attachmentRows = visible.length + (extra > 0 ? 1 : 0);
		this.attachmentBox.height = this.attachmentRows;
		this.syncShortHistoryToViewport();
		this.renderer.requestRender?.();
	}

	/** Полосы `[steer]` / `[queue]` прямо над верхней линией композера. */
	private renderQueue(): void {
		const t = this.themeValue.colors;
		const state = this.stateValue;
		if (this.sheetDock.getChildren().length > 0 || this.autocomplete?.state) {
			this.detachQueue();
			return;
		}
		type Item = { kind: "steering" | "followUp"; text: string };
		const items: Item[] = [
			...state.steering.map((text): Item => ({ kind: "steering", text })),
			...state.followUp.map((text): Item => ({ kind: "followUp", text })),
		];
		if (items.length === 0) {
			this.detachQueue();
			this.syncShortHistoryToViewport();
			this.renderer.requestRender?.();
			return;
		}
		this.ensureQueue();
		for (const child of this.queueBox.getChildren()) child.destroy();
		// Полоса очереди — полупрозрачный userBg поверх общего --bg.
		// Никакого отдельного surface: экран остаётся единым.
		const stripBg = mixHex(t.bg, t.userBg, 0.48);
		for (const item of items) {
			const row = new BoxRenderable(this.renderer, {
				flexDirection: "row",
				width: "100%",
				height: 1,
				paddingX: 1,
				backgroundColor: stripBg,
			});
			const tag = new TextRenderable(this.renderer, {
				content: styled([{ text: item.kind === "steering" ? "[steer]" : "[queue]", fg: item.kind === "steering" ? t.modeEdit : t.fg, bold: true }]),
				flexShrink: 0,
				selectable: false,
			});
			const chevron = new TextRenderable(this.renderer, {
				content: styled([{ text: " > ", fg: t.muted }]),
				flexShrink: 0,
				selectable: false,
			});
			const promptText = App.clipDisplayLine(item.text, Math.max(1, this.renderer.width - 2 - (7 + 3 + (item.kind === "followUp" ? 9 + 8 + 5 : 8 + 5))));
			const text = new TextRenderable(this.renderer, {
				content: styled([{ text: promptText, fg: t.fg }]),
				flexGrow: 1,
				flexShrink: 1,
				minWidth: 0,
				truncate: false,
				wrapMode: "none",
				selectable: false,
			});
			row.add(tag);
			row.add(chevron);
			row.add(text);
			// Кнопки в отдельном не сжимаемом контейнере: длинный промпт
			// обрезается только в text, а [steer]/[edit]/[×] остаются видны.
			const actions = new BoxRenderable(this.renderer, {
				flexDirection: "row",
				flexShrink: 0,
				backgroundColor: stripBg,
			});
			if (item.kind === "followUp") {
				const promote = new TextRenderable(this.renderer, {
					content: styled([{ text: "  [steer]", fg: t.fg }]),
					flexShrink: 0,
					selectable: false,
				});
				promote.onMouseDown = () => this.handlers.onPromoteQueued?.(item.text);
				actions.add(promote);
			}
			const edit = new TextRenderable(this.renderer, {
				content: styled([{ text: "  [edit]", fg: t.fg }]),
				flexShrink: 0,
				selectable: false,
			});
			edit.onMouseDown = () => this.handlers.onEditQueued?.(item.kind, item.text);
			actions.add(edit);
			const remove = new TextRenderable(this.renderer, {
				content: styled([{ text: "  [×]", fg: t.fg }]),
				flexShrink: 0,
				selectable: false,
			});
			remove.onMouseDown = () => this.handlers.onRemoveQueued?.(item.kind, item.text);
			actions.add(remove);
			row.add(actions);
			this.queueBox.add(row);
		}
		this.queueRows = items.length;
		this.queueBox.height = items.length;
		this.syncShortHistoryToViewport();
		this.renderer.requestRender?.();
	}

	/** Колесо мыши: направление берём из события; вверх — пауза автоскролла. */
	private onWheel(event: MouseEvent): void {
		const direction = event.scroll?.direction === "up" ? -1 : event.scroll?.direction === "down" ? 1 : 0;
		if (direction === 0) return;
		this.scrollRequestId += 1;
		this.scroll.scrollBy(direction * 3);
		this.applyWindow(true);
		const viewport = this.scroll.viewport?.height ?? 0;
		const atEnd = this.scroll.scrollTop + viewport >= this.scroll.scrollHeight - 1;
		this.follow = atEnd;
		this.pendingOutput = !atEnd;
		this.renderNewOutputRow();
		this.renderer.requestRender?.();
	}

	/** PageUp/PageDown: листание ленты и пауза/возврат автоскролла. Shift — полная страница. */
	pageScroll(direction: "up" | "down", options: { lines?: number; shift?: boolean } = {}): void {
		this.scrollRequestId += 1;
		const lines = options.lines ?? 10;
		const viewport = this.scroll.viewport?.height ?? 10;
		const step = pageScrollStep(Math.max(lines, viewport - 1), options.shift);
		this.scroll.scrollBy(direction === "up" ? -step : step);
		this.applyWindow(true);
		const atEnd = this.scroll.scrollTop + viewport >= this.scroll.scrollHeight - 1;
		this.follow = atEnd;
		if (atEnd) this.pendingOutput = false;
		else if (direction === "up") this.pendingOutput = true;
		this.renderNewOutputRow();
		this.renderer.requestRender?.();
	}

	/** Логическая позиция начала ленты, попавшая в верхнюю строку viewport. */
	private captureScrollAnchor(): ScrollAnchor | undefined {
		if (this.blockRenders.length === 0) return undefined;
		const top = Math.max(0, this.scroll.scrollTop - HEADER_ROWS);
		const lineIndex = Math.min(this.lineViews.length - 1, Math.floor(top));
		if (lineIndex < 0) return undefined;
		for (let index = 0; index < this.blockRenders.length; index += 1) {
			const render = this.blockRenders[index]!;
			const end = render.start + render.lines.length;
			if (lineIndex < render.start) break;
			if (lineIndex < end) {
				return {
					id: render.id,
					blockIndex: index,
					offset: lineIndex - render.start,
					lineKind: this.lineViews[lineIndex]?.kind,
				};
			}
		}
		const last = this.blockRenders.length - 1;
		const render = this.blockRenders[last]!;
		const offset = Math.max(0, render.lines.length - 1);
		return {
			id: render.id,
			blockIndex: last,
			offset,
			lineKind: render.lines[offset]?.kind,
		};
	}

	/** Поставить scroll после ближайшего layout: до него native знает старую высоту. */
	private applyScrollAfterLayout(target: number): void {
		const requestId = ++this.scrollRequestId;
		this.scroll.afterLayout(() => {
			if (requestId !== this.scrollRequestId) return;
			this.scroll.scrollTo({ x: 0, y: target });
			if (this.lineViews.length > 1500) this.applyWindow(true, target);
			this.renderer.requestRender?.();
		});
	}

	/** Восстановить верхнюю видимую строку после изменения высоты блоков. */
	private restoreScrollAnchor(anchor: ScrollAnchor): void {
		let render = this.blockRenders.find((entry) => entry.id === anchor.id);
		if (!render) render = this.blockRenders[Math.min(anchor.blockIndex, this.blockRenders.length - 1)];
		if (!render) {
			this.applyWindow(true);
			return;
		}
		// Если строка-якорь исчезла (например, раскрытая серия шагов свернулась),
		// держим начало блока, а не последнюю строку: у свёрнутой группы это
		// заголовок, а не пустой spacer под ним.
		const clamped = Math.min(anchor.offset, Math.max(0, render.lines.length - 1));
		const sameKind = !anchor.lineKind || render.lines[clamped]?.kind === anchor.lineKind;
		const offset = anchor.offset >= render.lines.length || !sameKind ? 0 : clamped;
		const target = Math.max(0, render.start + offset + HEADER_ROWS);
		// Окно монтируем сразу, иначе после layout высота content будет старой;
		// точный offset доводим в afterLayout, когда layout уже видит новую ленту.
		this.applyWindow(true, target);
		this.scroll.scrollTo({ x: 0, y: target });
		this.applyScrollAfterLayout(target);
	}

	/** Прижать ленту к низу: для длинной истории сначала монтируем нижнее окно. */
	private scrollToFollowBottom(): void {
		const windowed = this.lineViews.length > 1500;
		const bottomTarget = (): number => {
			const viewport = Math.max(8, this.scrollViewportHeight());
			return Math.max(0, this.lineViews.length + HEADER_ROWS - viewport);
		};
		this.applyWindow(true, windowed ? bottomTarget() : undefined);
		this.scroll.scrollTo({ x: 0, y: Number.MAX_SAFE_INTEGER });
		const requestId = ++this.scrollRequestId;
		this.scroll.afterLayout(() => {
			if (requestId !== this.scrollRequestId) return;
			const isWindowed = this.lineViews.length > 1500;
			this.applyWindow(true, isWindowed ? bottomTarget() : undefined);
			this.scroll.scrollTo({ x: 0, y: Number.MAX_SAFE_INTEGER });
			this.renderer.requestRender?.();
		});
	}

	/** Возврат к низу ленты и включение автоскролла (кнопка «↓ New output» / End). */
	scrollToEnd(): void {
		this.follow = true;
		this.pendingOutput = false;
		this.scrollRequestId += 1;
		this.scrollToFollowBottom();
		this.renderNewOutputRow();
		this.renderer.requestRender?.();
	}

	/** Пауза автоскролла: показываем кнопку возврата, когда лента ушла вверх. */
	private renderNewOutputRow(): void {
		const t = this.themeValue.colors;
		for (const child of this.newOutputRow.getChildren()) child.destroy();
		if (!this.pendingOutput) {
			this.newOutputRow.height = 0;
			this.syncShortHistoryToViewport();
			return;
		}
		this.newOutputRow.height = 1;
		this.syncShortHistoryToViewport();
		const row = new TextRenderable(this.renderer, {
			content: styled([{ text: "↓ New output", fg: t.accent }]),
			selectable: false,
		});
		row.onMouseDown = () => this.handlers.onNewOutput();
		this.newOutputRow.add(row);
	}

	/** Вызывается после каждого состояния: лента либо следует за низом, либо копит «New output». */
	private trackScroll(hadNewBlocks: boolean, grew: boolean): void {
		const wasPending = this.pendingOutput;
		const changed = hadNewBlocks || grew;
		if (this.follow) {
			// Scroll only when высота ленты реально выросла/добавились строки:
			// переписывание того же числа строк не должно дёргать скролл и layout.
			if (changed) this.scrollToFollowBottom();
			this.pendingOutput = false;
		} else if (changed && !this.pendingOutput) {
			// Пользователь открутил вверх: не прыгаем вниз, показываем «↓ New output».
			this.pendingOutput = true;
		}
		if (wasPending !== this.pendingOutput) this.renderNewOutputRow();
	}

	// ── статус ────────────────────────────────────────────────────────────────

	private renderStatus(): void {
		const t = this.themeValue.colors;
		const session = this.stateValue.session;
		const used = session.contextUsed ?? 0;
		const window = session.contextWindow ?? 0;
		const percent = contextPercent(used, window);
		const { filled } = contextBar(percent);
		const tone = contextBarTone(percent);
		const cells = 12;

		// Строка 1: `<provider/model> • <thinking> | <бар> <used> / <limit>`.
		const parts: Array<{ text: string; fg: string }> = [];
		if (session.model) parts.push({ text: session.model, fg: t.inlineCode });
		if (session.thinkingLevel) {
			parts.push({ text: `${session.model ? " • " : ""}${session.thinkingLevel}`, fg: t.inlineCode });
		}
		if (window > 0) {
			const fillColor = tone === "error" ? t.warn : tone === "warn" ? t.accent : t.success;
			parts.push({ text: " | ", fg: t.dim });
			parts.push({ text: "▓".repeat(filled), fg: fillColor });
			parts.push({ text: "░".repeat(Math.max(0, cells - filled)), fg: t.dim });
			parts.push({ text: ` ${formatTokens(used)} / ${formatTokens(window)}`, fg: t.muted });
		}

		// Укорачиваем только имя модели, чтобы truncate OpenTUI не «съел»
		// бар и абсолютные значения контекста.
		const width = Math.max(20, this.renderer.width - 2);
		const total = parts.reduce((sum, part) => sum + part.text.length, 0);
		if (total > width && parts[0]) {
			const overflow = total - width;
			const model = parts[0];
			const keep = Math.max(6, model.text.length - overflow - 1);
			model.text = `${model.text.slice(0, keep)}…`;
		}
		this.infoLine1.content = styled(parts);

		// Строка 2: полный путь | ветка | MCP [| >> plan mode] | хоткеи. Путь — не
		// basename: на узком экране усекаем его середину, конечная папка
		// остаётся. Индикатор plan mode важнее ветки/MCP — его не скрываем,
		// пока он активен; хоткеи всегда остаются целиком.
		const cwd = session.cwd ?? this.info.cwd;
		const branch = session.branch;
		const mcpText = `MCP: ${session.mcpServers ?? 0} servers`;
		const plan = this.planMode;
		const vibe = this.vibeMode;
		const precise = this.preciseMode;
		const loop = this.loopState;
		const goal = goalIndicator(session.goal);
		const goalFg =
			goal?.tone === "warn" ? t.warn : goal?.tone === "success" ? t.success : goal?.tone === "dim" ? t.dim : t.accent;
		const hints2: Array<{ text: string; fg: string }> = [
			{ text: " | ", fg: t.dim },
			{ text: "ctrl+o ctrl+t ctrl+f ctrl+h", fg: t.dim },
		];
		const width2 = Math.max(20, this.renderer.width - 2);
		const widthOf = (parts: readonly { text: string }[]) => parts.reduce((sum, part) => sum + part.text.length, 0);
		const buildLine2 = (
			pathWidth: number | undefined,
			options: { branch: boolean; mcp: boolean; plan: boolean; vibe: boolean; precise: boolean; loop: boolean },
		): Array<{ text: string; fg: string }> => {
			const parts: Array<{ text: string; fg: string }> = [
				{ text: formatCwd(cwd, pathWidth === undefined ? {} : { width: pathWidth }), fg: t.muted },
			];
			if (options.branch && branch) parts.push({ text: " | ", fg: t.dim }, { text: branch, fg: t.muted });
			if (options.mcp) parts.push({ text: " | ", fg: t.dim }, { text: mcpText, fg: t.muted });
			if (goal) parts.push({ text: " | ", fg: t.dim }, { text: goal.label, fg: goalFg });
			if (this.rpcState && this.rpcState.status === "disconnected") {
				parts.push(
					{ text: " | ", fg: t.dim },
					{ text: `RPC disconnected${this.rpcState.exitCode !== undefined ? ` (code ${this.rpcState.exitCode})` : ""}`, fg: t.warn },
					{ text: " | ", fg: t.dim },
					{ text: "[R] Restart on same session · [L] Logs", fg: t.dim },
				);
			}
			if (options.plan) parts.push({ text: " | ", fg: t.dim }, { text: ">> plan mode", fg: t.modePlan });
			if (options.vibe) parts.push({ text: " | ", fg: t.dim }, { text: ">> vibe mode", fg: t.accent });
			if (options.precise) parts.push({ text: " | ", fg: t.dim }, { text: ">> precise mode", fg: t.modeEdit });
			if (options.loop && loop) {
				parts.push({ text: " | ", fg: t.dim }, { text: loop, fg: loop === ">> loop paused" ? t.dim : t.warn });
			}
			parts.push(...hints2);
			return parts;
		};
		const lineOptions = { branch: true, mcp: true, plan, vibe, precise, loop: Boolean(loop) };
		let line2 = buildLine2(undefined, lineOptions);
		if (widthOf(line2) > width2 && branch) line2 = buildLine2(undefined, { ...lineOptions, branch: false });
		if (widthOf(line2) > width2) {
			line2 = buildLine2(undefined, { ...lineOptions, branch: false, mcp: false });
		}
		if (widthOf(line2) > width2) {
			line2 = buildLine2(Math.max(6, width2 - widthOf(hints2)), { ...lineOptions, branch: false, mcp: false });
		}
		this.infoLine2.content = styled(line2);
	}

	// ── лента ─────────────────────────────────────────────────────────────────

	private hasRunningThinking(): boolean {
		return this.stateValue.blocks.some((block) => block.kind === "thinking" && block.endedAt === undefined);
	}

	/**
	 * Точечно обновляет заголовки незавершённых Thinking. Не трогает дерево
	 * OpenTUI: только `TextRenderable.content` уже существующих строк.
	 */
	private refreshThinkingLines(now: number): void {
		const running = new Set(
			this.stateValue.blocks
				.filter((block) => block.kind === "thinking" && block.endedAt === undefined)
				.map((block) => block.id),
		);
		if (running.size === 0) return;
		let changed = false;
		for (const render of this.blockRenders) {
			const block = this.stateValue.blocks.find((entry) => entry.id === render.id);
			if (!block || block.kind !== "thinking" || !running.has(block.id)) continue;
			const offset = render.lines.findIndex((line) => line.click?.kind === "thinking");
			if (offset < 0) continue;
			const header = formatThinkingHeader(
				block,
				this.themeValue.colors,
				now,
				thinkingStarForTick(this.animationTick, true),
			);
			const line = render.lines[offset]!;
			line.parts = header.parts;
			line.text = header.text;
			this.lineViews[render.start + offset] = line;
			this.updateBlockNode(render, render.lines, render.trimmed === true);
			changed = true;
		}
		if (changed) this.renderer.requestRender?.();
	}

	private contentWidth(): number {
		return Math.max(20, this.renderer.width - 6);
	}

	/** Ширина заливки фона (плашка юзера, queue strips) до правого края. */
	private fillWidth(): number {
		return Math.max(20, this.renderer.width - 2);
	}

	/** Строки одного блока: кэш по blockId, без пересборки остальной ленты. */
	private hasTodoToolIn(blocks: readonly Block[]): boolean {
		return blocks.some(
			(entry) => entry.kind === "tool" && ["todo", "todo_write", "todowrite"].includes(entry.name.toLowerCase()),
		);
	}

	private hasTaskActivityIn(blocks: readonly Block[]): boolean {
		return blocks.some((entry) => entry.kind === "activity" && entry.id === "activity-agents");
	}

	private computeBlockLines(block: Block): ViewLine[] {
		// Блоки строятся по одному, поэтому флаги «в ленте есть todo/task»
		// считаем по полному state, а не по переданному массиву из одного блока.
		const hasTodoTool = this.hasTodoToolIn(this.stateValue.blocks);
		const hasTaskActivity = this.hasTaskActivityIn(this.stateValue.blocks);
		const index = this.stateValue.blocks.findIndex((entry) => entry.id === block.id);
		const colors = this.themeValue.colors;
		const lines = buildTranscriptLines(
			{ ...this.stateValue, blocks: [block] },
			colors,
			this.contentWidth(),
			Date.now(),
			{
				hasTodoTool,
				hasTaskActivity,
				thinkingStar: thinkingStarForTick(this.animationTick, true),
				toolPulseColor: toolPulseColor(colors, this.animationTick),
				toolFlashIds: this.toolFlashIds,
				highlightUserId: this.promptFlashId,
				cancelHint: this.cancelKeyHint,
				renderMarkdown: (assistant, text, colors) => {
					let cache = this.markdownCaches.get(assistant.id);
					if (!cache) {
						cache = createMarkdownLineCache();
						this.markdownCaches.set(assistant.id, cache);
					}
					return renderMarkdownLinesCached(text, colors, cache, assistant.endedAt !== undefined);
				},
			},
		);
		// Межблочный отступ принадлежит следующему блоку (его ведущий
		// spacer), а не предыдущему: иначе перестройка одного блока делала
		// соседние отступы устаревшими (например, пустой assistant между
		// Thinking и текстом, пока не придёт первый дельта-чанк).
		// Срезаем только хвостовые spacer'ы одиночной сборки.
		while (lines.length > 0 && lines[lines.length - 1]?.kind === "spacer") lines.pop();
		if (lines.length === 0 || lines.every((line) => line.kind === "spacer")) return [];
		const hasVisibleBefore = this.stateValue.blocks
			.slice(0, Math.max(0, index))
			.some((entry) => this.blockHasVisibleLines(entry, hasTodoTool, hasTaskActivity));
		if (!hasVisibleBefore && lines[0]?.kind === "spacer") lines.shift();
		return lines;
	}

	/** Даст ли блок хотя бы одну видимую строку в транскрипте. */
	private blockHasVisibleLines(block: Block, hasTodoTool: boolean, hasTaskActivity: boolean): boolean {
		if (block.kind === "metrics") return false;
		if (block.kind === "activity") {
			if (block.id === "activity-todos" && hasTodoTool) return false;
			return true;
		}
		if (block.kind === "tool" && hasTaskActivity && ["task", "task_write", "subagent"].includes(block.name.toLowerCase())) {
			return false;
		}
		if (block.kind === "tool" && block.streaming && this.stateValue.toolDisplayVariant === 4) {
			return false;
		}
		if (block.kind === "assistant") return block.text.trim().length > 0 || block.metrics !== undefined;
		return true;
	}

	private blockStyledParts(lines: readonly ViewLine[], highlight?: ReadonlyMap<number, SelectionSpan>, start = 0): LinePart[] {
		const t = this.themeValue.colors;
		const width = this.fillWidth();
		const parts: LinePart[] = [];
		for (let index = 0; index < lines.length; index += 1) {
			const line = lines[index]!;
			const span = highlight?.get(start + index);
			const lineParts = span ? this.highlightParts(line.parts, span) : line.parts;
			if (index > 0) parts.push({ text: "\n", fg: lineParts[0]?.fg ?? t.fg, ...(line.bg ? { bg: line.bg } : {}) });
			for (const part of lineParts) parts.push(line.bg && !part.bg ? { ...part, bg: line.bg } : part);
			if (line.bg) {
				const fill = Math.max(0, width - line.text.length);
				if (fill > 0) parts.push({ text: " ".repeat(fill), fg: line.bg, bg: line.bg });
			}
		}
		return parts;
	}

	/** Один TextRenderable на блок вместо Box+Text на каждую строку. */
	private createBlockNode(block: Block, lines: ViewLine[], trimmed = false): BlockRender {
		const t = this.themeValue.colors;
		const box = new BoxRenderable(this.renderer, {
			flexDirection: "row",
			width: "100%",
			height: lines.length,
			flexShrink: 0,
			backgroundColor: t.bg,
		});
		box.selectable = false;
		const text = new TextRenderable(this.renderer, {
			// На длинной истории offscreen-блоки создаются пустыми: текст
			// подгрузит applyWindow, когда блок попадёт в окно. Иначе каждый
			// full rebuild держит в native-сцене всю историю сразу.
			content: trimmed ? "" : styled(this.blockStyledParts(lines)),
			fg: t.fg,
			wrapMode: "none",
			truncate: false,
			height: lines.length,
			selectable: false,
		});
		box.add(text);
		box.onMouseDown = (event: MouseEvent) => this.beginSelection(event);
		box.onMouseDrag = (event: MouseEvent) => this.updateSelection(event);
		box.onMouseUp = (event: MouseEvent) => this.endSelection(event);
		return { id: block.id, box, text, start: 0, count: lines.length, lines, ...(trimmed ? { trimmed } : {}) };
	}

	private updateBlockNode(render: BlockRender, lines: ViewLine[], keepTrimmed = false): void {
		render.lines = lines;
		render.count = lines.length;
		render.box.height = lines.length;
		render.box.backgroundColor = this.themeValue.colors.bg;
		if (keepTrimmed) {
			// Offscreen-текст остаётся выгруженным из native-сцены.
			render.trimmed = true;
			return;
		}
		render.trimmed = false;
		render.text.height = lines.length;
		render.text.content = styled(this.blockStyledParts(lines));
	}

	/**
	 * Инкрементально обновляет один блок: пересобирает строки только этого
	 * блока и правит его срез в lineViews/lineNodes. Остальные BlockRender,
	 * их Box/Text и Yoga-дети не трогаются.
	 */
	private updateBlockIncremental(index: number, block: Block): { lineDelta: number; heightDelta: number } {
		const render = this.blockRenders[index]!;
		const lines = this.computeBlockLines(block);
		this.blockLines.set(block.id, lines);
		const oldCount = render.lines.length;
		const delta = lines.length - oldCount;
		const heightDelta = lines.length - oldCount;
		const start = render.start;
		const mounted =
			this.windowKey === "all" ||
			(index >= this.windowStart && index < this.windowEnd);
		if (mounted) {
			this.updateBlockNode(render, lines);
		} else {
			render.lines = lines;
			render.count = lines.length;
			render.box.height = lines.length;
			render.box.backgroundColor = this.themeValue.colors.bg;
			if (!render.trimmed) {
				render.text.content = "";
				render.trimmed = true;
			}
		}
		const box = render.box;
		const text = render.text;
		if (delta === 0) {
			for (let offset = 0; offset < lines.length; offset += 1) {
				const line = lines[offset]!;
				this.lineViews[start + offset] = line;
				this.lineNodes[start + offset] = { box, text, line, offset };
			}
			return { lineDelta: 0, heightDelta };
		}
		if (index === this.blockRenders.length - 1) {
			// Активный стримящийся блок в конце: обновляем только хвост
			// индекса, без O(всей ленты) rebuildLineIndex. Проверяем именно
			// индекс, а не только конец lineViews: пустой блок (0 строк)
			// после него имеет тот же start.
			this.lineViews.length = start;
			this.lineNodes.length = start;
			for (let offset = 0; offset < lines.length; offset += 1) {
				const line = lines[offset]!;
				this.lineViews.push(line);
				this.lineNodes.push({ box, text, line, offset });
			}
			return { lineDelta: delta, heightDelta };
		}
		const beforeViews = this.lineViews.slice(0, start);
		const afterViews = this.lineViews.slice(start + oldCount);
		const beforeNodes = this.lineNodes.slice(0, start);
		const afterNodes = this.lineNodes.slice(start + oldCount);
		const nextNodes = lines.map((line, offset) => ({ box, text, line, offset }));
		this.lineViews = [...beforeViews, ...lines, ...afterViews];
		this.lineNodes = [...beforeNodes, ...nextNodes, ...afterNodes];
		for (let next = index + 1; next < this.blockRenders.length; next += 1) {
			this.blockRenders[next]!.start += delta;
		}
		return { lineDelta: delta, heightDelta };
	}

	private scrollViewportHeight(): number {
		const computed = Math.max(0, this.renderer.height - this.bottomRows());
		if (computed > 0) return computed;
		const live = Number(this.scroll.viewport?.height) || 0;
		return live > 0 ? live : Math.max(0, this.renderer.height - 5);
	}

	/** Короткая история прижата к низу: сдвигаем только верхний spacer. */
	private adjustShortHistorySpacer(heightDelta: number): void {
		if (heightDelta === 0) return;
		if (this.shortBaseHeight <= 0) {
			this.shortBaseHeight = this.lineViews.length + Math.max(4, Number(this.headerNode?.height) || 0) + 2;
		}
		this.shortBaseHeight = Math.max(0, this.shortBaseHeight + heightDelta);
		const viewportHeight = this.scrollViewportHeight();
		const desiredTop = Math.max(0, viewportHeight - this.shortBaseHeight);
		const spacerMounted = this.content.getChildren().includes(this.topSpacer);
		if (desiredTop !== this.topSpacer.height) this.topSpacer.height = desiredTop;
		if (desiredTop > 0 && !spacerMounted) {
			const first = this.blockRenders[0]?.box;
			if (first) this.content.insertBefore(this.topSpacer, first);
			else this.content.add(this.topSpacer);
		}
	}

	/** Пересчитать верхний spacer короткой ленты при смене высоты нижних панелей. */
	private syncShortHistoryToViewport(): void {
		if (this.windowKey !== "all" || this.shortBaseHeight <= 0) return;
		const viewportHeight = this.scrollViewportHeight();
		const desiredTop = Math.max(0, viewportHeight - this.shortBaseHeight);
		if (desiredTop === this.topSpacer.height) return;
		this.topSpacer.height = desiredTop;
		const spacerMounted = this.content.getChildren().includes(this.topSpacer);
		if (desiredTop > 0 && !spacerMounted) {
			const first = this.blockRenders[0]?.box;
			if (first) this.content.insertBefore(this.topSpacer, first);
			else this.content.add(this.topSpacer);
		}
		if (this.follow) this.scroll.scrollTo({ x: 0, y: Number.MAX_SAFE_INTEGER });
		this.renderer.requestRender?.();
	}

	/** Сохранить позицию ленты (или остаться внизу) после изменения высоты блоков. */
	private applyLayoutScroll(anchor: ScrollAnchor | undefined): void {
		this.scrollRequestId += 1;
		if (this.follow) this.scrollToFollowBottom();
		else if (anchor) this.restoreScrollAnchor(anchor);
		else this.applyWindow(true);
	}

	private rebuildLineIndex(): void {
		this.lineViews = [];
		this.lineNodes = [];
		let start = 0;
		for (const render of this.blockRenders) {
			render.start = start;
			for (let offset = 0; offset < render.lines.length; offset += 1) {
				const line = render.lines[offset]!;
				this.lineViews.push(line);
				this.lineNodes.push({ box: render.box, text: render.text, line, offset });
			}
			start += render.lines.length;
		}
	}

	/** Монтируем только видимые блоки (+буфер), остальное — два spacer'а. */
	private applyWindow(force = false, scrollTop = this.scroll.scrollTop): void {
		if (this.blockRenders.length === 0) {
			this.topSpacer.height = 0;
			this.bottomSpacer.height = 0;
			this.windowStart = 0;
			this.windowEnd = 0;
			this.windowKey = "";
			this.shortBaseHeight = 0;
			return;
		}
		// На обычной истории виртуализация не нужна: держим все блоки, чтобы
		// выделение/поиск/прыжки работали без оконных эвристик.
		if (this.lineViews.length <= 1500) {
			// Короткая история прижата к низу: между последним футером и
			// линией композера не должно быть пустых экранов.
			const viewportHeight = this.scrollViewportHeight();
			let blocksHeight = 0;
			for (const render of this.blockRenders) blocksHeight += render.lines.length;
			// Детерминированная высота без чтения устаревшего content.height:
			// два applyWindow(true) подряд до layout иначе накапливали ошибку.
			const baseHeight = blocksHeight + Math.max(4, Number(this.headerNode?.height) || 0) + 2;
			this.shortBaseHeight = baseHeight;
			const desiredTop = Math.max(0, viewportHeight - baseHeight);
			if (!force && this.windowKey === "all" && this.topSpacer.height === desiredTop) return;
			this.windowKey = "all";
			this.windowStart = 0;
			this.windowEnd = this.blockRenders.length;
			this.topSpacer.height = desiredTop;
			this.bottomSpacer.height = 0;
			for (const child of this.content.getChildren()) {
				if (child !== this.headerNode) this.content.remove(child);
			}
			if (this.topSpacer.height > 0) this.content.add(this.topSpacer);
			for (const render of this.blockRenders) {
				// Окно снова вмещает всю историю: возвращаем выгруженный текст.
				if (render.trimmed) this.updateBlockNode(render, render.lines);
				this.content.add(render.box);
			}
			if (this.selection.active) this.applySelectionHighlight(true);
			this.renderer.requestRender?.();
			return;
		}
		const viewport = Math.max(8, this.scroll.viewport?.height ?? this.renderer.height - 10);
		// Header уже часть content; его высота 6 строк с margin.
		const top = Math.max(0, scrollTop - HEADER_ROWS);
		const bottom = top + viewport;
		const buffer = viewport;
		let first = 0;
		while (first < this.blockRenders.length && this.blockRenders[first]!.start + this.blockRenders[first]!.count <= top - buffer) first += 1;
		let last = first;
		while (last < this.blockRenders.length && this.blockRenders[last]!.start < bottom + buffer) last += 1;
		if (last <= first) last = Math.min(this.blockRenders.length, first + 1);
		const key = `${first}:${last}`;
		if (!force && key === this.windowKey) return;
		this.windowKey = key;
		this.windowStart = first;
		this.windowEnd = last;
		// Native-сцена держит текст каждого TextRenderable даже вне вьюпорта.
		// На длинной истории это гигабайты RSS: offscreen-блоки выгружаем,
		// при возврате в окно текст восстанавливается из render.lines.
		for (let index = 0; index < this.blockRenders.length; index += 1) {
			const render = this.blockRenders[index]!;
			if (index >= first && index < last) {
				if (render.trimmed) this.updateBlockNode(render, render.lines);
			} else if (!render.trimmed) {
				render.text.content = "";
				render.trimmed = true;
			}
		}
		for (const child of this.content.getChildren()) {
			if (child !== this.headerNode) this.content.remove(child);
		}
		let topHeight = 0;
		for (let index = 0; index < first; index += 1) topHeight += this.blockRenders[index]!.count;
		let bottomHeight = 0;
		for (let index = last; index < this.blockRenders.length; index += 1) bottomHeight += this.blockRenders[index]!.count;
		this.topSpacer.height = topHeight;
		this.bottomSpacer.height = bottomHeight;
		if (topHeight > 0) this.content.add(this.topSpacer);
		for (let index = first; index < last; index += 1) this.content.add(this.blockRenders[index]!.box);
		if (bottomHeight > 0) this.content.add(this.bottomSpacer);
		if (this.selection.active) this.applySelectionHighlight(true);
		this.renderer.requestRender?.();
	}

	private renderTranscript(anchor?: ScrollAnchor): void {
		const keep = this.scroll.scrollTop;
		const preserve = anchor ?? (this.follow ? undefined : this.captureScrollAnchor());
		this.markdownCaches.clear();
		for (const child of this.content.getChildren()) {
			if (child !== this.topSpacer && child !== this.bottomSpacer) child.destroy();
		}
		this.headerNode = this.renderHeader();
		this.content.add(this.headerNode);
		this.blockLines.clear();
		this.blockRenders = [];
		const rendered = this.stateValue.blocks.map((block) => {
			const lines = this.computeBlockLines(block);
			this.blockLines.set(block.id, lines);
			return { block, lines };
		});
		const windowed = rendered.reduce((sum, entry) => sum + entry.lines.length, 0) > 1500;
		for (const { block, lines } of rendered) {
			this.blockRenders.push(this.createBlockNode(block, lines, windowed));
		}
		this.rebuildLineIndex();
		this.windowKey = "";
		if (this.follow) {
			this.scrollToFollowBottom();
		} else if (preserve) {
			this.restoreScrollAnchor(preserve);
		} else {
			this.applyWindow(true);
			this.scroll.scrollTop = keep;
			this.applyWindow(true);
		}
		this.applySelectionHighlight();
	}

	/** Дописать новые блоки, сохранив уже созданные Box/Text старых. */
	private appendTranscriptBlocks(from: number): boolean {
		const added: Array<{ block: Block; lines: ViewLine[] }> = [];
		let addedLines = 0;
		let addedHeight = 0;
		// Межблочные spacer'ы живут в начале следующего блока, поэтому
		// прошлый хвост не нужно обновлять при дописывании.
		for (let index = from; index < this.stateValue.blocks.length; index += 1) {
			const block = this.stateValue.blocks[index]!;
			const lines = this.computeBlockLines(block);
			this.blockLines.set(block.id, lines);
			added.push({ block, lines });
			addedLines += lines.length;
			addedHeight += lines.length;
		}
		const windowed = this.lineViews.length + addedLines > 1500;
		const previouslyAll = this.windowKey === "all";
		const created: BlockRender[] = [];
		for (const entry of added) {
			const render = this.createBlockNode(entry.block, entry.lines, windowed || !previouslyAll);
			render.start = this.lineViews.length;
			this.blockRenders.push(render);
			created.push(render);
			for (let offset = 0; offset < entry.lines.length; offset += 1) {
				const line = entry.lines[offset]!;
				this.lineViews.push(line);
				this.lineNodes.push({ box: render.box, text: render.text, line, offset });
			}
		}
		if (windowed || !previouslyAll) {
			this.applyWindow(true);
			if (this.selection.active) this.applySelectionHighlight();
			return addedLines > 0;
		}
		// Короткая история: просто дописываем новые Box в конец content,
		// не пересоздавая и не перемонтируя прошлые блоки.
		for (const render of created) this.content.add(render.box);
		this.windowStart = 0;
		this.windowEnd = this.blockRenders.length;
		this.adjustShortHistorySpacer(addedHeight);
		if (this.selection.active) this.applySelectionHighlight();
		this.renderer.requestRender?.();
		return addedLines > 0;
	}

	/** Обновить только изменившиеся блоки, не пересоздавая их Box/Text. */
	private renderTranscriptRange(
		firstChanged: number,
		lastChanged: number,
		previousBlockCount: number,
		anchor?: ScrollAnchor,
	): boolean {
		if (this.stateValue.blocks.length !== previousBlockCount) {
			this.renderTranscript(anchor);
			return true;
		}
		const blocks = this.stateValue.blocks;
		let lineDelta = 0;
		let heightDelta = 0;
		for (let index = firstChanged; index <= lastChanged; index += 1) {
			const block = blocks[index]!;
			const render = this.blockRenders[index];
			if (!render || render.id !== block.id) {
				this.renderTranscript(anchor);
				return true;
			}
			const deltas = this.updateBlockIncremental(index, block);
			lineDelta += deltas.lineDelta;
			heightDelta += deltas.heightDelta;
		}
		if (lineDelta !== 0 || heightDelta !== 0) this.applyLayoutScroll(anchor);
		this.applySelectionHighlight();
		this.renderer.requestRender?.();
		return lineDelta > 0;
	}

	/** Обновить только шапку (модель/cwd/ветка) без пересборки транскрипта. */
	private refreshHeader(): void {
		const next = this.renderHeader();
		if (this.headerNode) {
			this.content.insertBefore(next, this.headerNode);
			this.headerNode.destroy();
		} else {
			this.content.add(next);
		}
		this.headerNode = next;
		this.renderer.requestRender?.();
	}

	private scheduleHeaderIntro(): void {
		if (!this.introStart || this.introTimer) return;
		const tick = (): void => {
			this.introTimer = undefined;
			if (!this.introStart) return;
			this.paintHeaderIntro();
			if (Date.now() - this.introStart >= INTRO_DURATION_MS) {
				this.introStart = 0;
				this.paintHeaderIntro();
				return;
			}
			this.introTimer = setTimeout(tick, 40);
			this.introTimer.unref?.();
		};
		this.introTimer = setTimeout(tick, 40);
		this.introTimer.unref?.();
	}

	private paintHeaderIntro(): void {
		const t = this.themeValue.colors;
		if (this.headerMascotNodes.length === 0 || !this.headerTitleNode) return;
		if (!this.introStart) {
			for (let row = 0; row < MASCOT.length; row += 1) {
				this.headerMascotNodes[row]!.content = styled([{ text: MASCOT[row] ?? "", fg: t.accent }]);
			}
			this.headerTitleNode.content = styled([
				{ text: "shigma code", fg: t.accent, bold: true },
				{ text: ` v${this.info.version}`, fg: t.dim },
			]);
			this.renderer.requestRender?.();
			return;
		}
		const frame = introFrame(Date.now() - this.introStart);
		const stops = themeGradientStops(this.themeValue);
		const maxWidth = Math.max(...MASCOT.map((line) => [...line].length), 1);
		const rowCount = Math.max(1, MASCOT.length);
		for (let row = 0; row < MASCOT.length; row += 1) {
			const chars = [...(MASCOT[row] ?? "")];
			const parts: LinePart[] = chars.map((char, column) => {
				if (char === " ") return { text: char, fg: t.bg };
				const base = (column / Math.max(1, maxWidth - 1) + row / Math.max(1, rowCount - 1)) / 2;
				const phase = (base + frame.phase) % 1;
				const shine =
					Math.min(1, Math.max(0, 1 - Math.abs(phase - frame.shinePos) / 0.2)) * frame.shineStrength;
				return {
					text: char,
					fg: gradientColor(base, stops, shine),
					bold: shine > 0.25,
				};
			});
			this.headerMascotNodes[row]!.content = styled(parts);
		}
		const title = "shigma code";
		const titleParts: LinePart[] = [...title].map((char, column) => {
			const base = column / Math.max(1, title.length - 1);
			const phase = (base + frame.phase) % 1;
			const shine =
				Math.min(1, Math.max(0, 1 - Math.abs(phase - frame.shinePos) / 0.22)) * frame.shineStrength;
			return {
				text: char,
				fg: gradientColor(base, stops, shine),
				bold: true,
			};
		});
		titleParts.push({ text: ` v${this.info.version}`, fg: t.dim });
		this.headerTitleNode.content = styled(titleParts);
		this.renderer.requestRender?.();
	}

	private renderHeader(): BoxRenderable {
		const t = this.themeValue.colors;
		const session = this.stateValue.session;
		const box = new BoxRenderable(this.renderer, {
			flexDirection: "row",
			width: "100%",
			marginTop: 1,
			marginBottom: 1,
			backgroundColor: t.bg,
		});
		box.selectable = false;
		const mascot = new BoxRenderable(this.renderer, { flexDirection: "column", backgroundColor: t.bg });
		mascot.selectable = false;
		const mascotNodes: TextRenderable[] = [];
		for (const line of MASCOT) {
			const node = new TextRenderable(this.renderer, { content: line, fg: t.accent, selectable: false });
			mascotNodes.push(node);
			mascot.add(node);
		}
		this.headerMascotNodes = mascotNodes;
		const meta = new BoxRenderable(this.renderer, { flexDirection: "column", backgroundColor: t.bg });
		meta.selectable = false;
		const titleNode = new TextRenderable(this.renderer, {
			content: styled([
				{ text: "shigma code", fg: t.accent, bold: true },
				{ text: ` v${this.info.version}`, fg: t.dim },
			]),
			selectable: false,
		});
		this.headerTitleNode = titleNode;
		meta.add(titleNode);
		const modelLine = session.model
			? `${session.model}${session.thinkingLevel ? ` · ${session.thinkingLevel}` : ""}`
			: "no model selected";
		meta.add(new TextRenderable(this.renderer, { content: modelLine, fg: t.muted, selectable: false }));
		meta.add(new TextRenderable(this.renderer, { content: session.cwd ?? this.info.cwd, fg: t.dim, selectable: false }));
		box.add(mascot);
		box.add(meta);
		this.paintHeaderIntro();
		return box;
	}

	// ── выделение мышью ──────────────────────────────────────────────────────

	private pointFromEvent(event: MouseEvent): { row: number; col: number } | undefined {
		if (this.blockRenders.length === 0) return undefined;
		let index = -1;
		for (let blockIndex = this.windowStart; blockIndex < this.windowEnd; blockIndex += 1) {
			const render = this.blockRenders[blockIndex]!;
			const top = render.box.screenY;
			if (event.y >= top && event.y < top + render.count) {
				index = render.start + (event.y - top);
				break;
			}
		}
		if (index < 0) {
			const first = this.blockRenders[this.windowStart]?.box.screenY ?? 0;
			const last = this.blockRenders[Math.max(this.windowStart, this.windowEnd - 1)]!;
			if (event.y < first) index = this.blockRenders[this.windowStart]!.start;
			else if (event.y > last.box.screenY + last.count - 1) index = Math.min(this.lineNodes.length - 1, last.start + last.count - 1);
			else index = this.blockRenders[this.windowStart]!.start;
		}
		const node = this.lineNodes[index];
		if (!node) return undefined;
		const rawColumn = Math.max(0, event.x - node.text.screenX);
		const col = columnToIndex(node.line.text, rawColumn);
		return { row: index, col };
	}

	private beginSelection(event: MouseEvent): void {
		const point = this.pointFromEvent(event);
		if (!point) return;
		this.dragging = false;
		this.downPoint = { x: event.x, y: event.y };
		this.downSelectionPoint = point;
		this.downLine = point.row;
	}

	private updateSelection(event: MouseEvent): void {
		if (!this.downPoint) return;
		if (!this.dragging && maxDelta(this.downPoint, { x: event.x, y: event.y }) > 1) {
			this.dragging = true;
			if (this.downSelectionPoint) this.selection.begin(this.downSelectionPoint);
			// Автоскролл у краёв viewport.
			const viewportTop = this.scroll.screenY;
			const viewportHeight = this.scroll.viewport?.height ?? 0;
			if (event.y <= viewportTop + 1) this.scroll.scrollBy(-1);
			else if (event.y >= viewportTop + viewportHeight - 2) this.scroll.scrollBy(1);
		}
		if (!this.dragging) return;
		const point = this.pointFromEvent(event);
		if (point) {
			this.selection.update(point);
			this.applySelectionHighlight();
			this.renderer.requestRender?.();
		}
	}

	private endSelection(event: MouseEvent): void {
		if (!this.downPoint) return;
		if (this.dragging) {
			const point = this.pointFromEvent(event);
			if (point) this.selection.finish(point);
			else this.selection.finish();
			this.applySelectionHighlight();
			const text = this.selectedText();
			if (text) this.handlers.onSelectionFinished?.(text);
		} else {
			// Короткий клик (<= 1 клетки) — действие блока, а не выделение.
			const index = this.downLine ?? -1;
			const line = index >= 0 ? this.lineNodes[index]?.line : undefined;
			this.selection.clear();
			this.applySelectionHighlight();
			if (line?.click?.kind === "thinking") this.handlers.onToggleThinking(line.click.id);
			else if (line?.click?.kind === "tool") this.handlers.onToggleTool(line.click.id);
			else if (line?.click?.kind === "turnGroup") this.handlers.onToggleTurnGroup(line.click.id);
		}
		this.dragging = false;
		this.downPoint = undefined;
		this.downSelectionPoint = undefined;
		this.downLine = undefined;
		this.renderer.requestRender?.();
	}

	private applySelectionHighlight(force = false): void {
		if (this.blockRenders.length === 0) return;
		if (!force && !this.selection.active) return;
		const extracted = this.selection.extract(this.lineViews);
		const spans = new Map<number, SelectionSpan>();
		for (const span of extracted.spans) spans.set(span.row, span);
		for (let blockIndex = this.windowStart; blockIndex < this.windowEnd; blockIndex += 1) {
			const render = this.blockRenders[blockIndex]!;
			render.text.content = styled(this.blockStyledParts(render.lines, spans, render.start));
		}
	}

	private highlightParts(parts: readonly LinePart[], span: SelectionSpan): LinePart[] {
		const out: LinePart[] = [];
		let offset = 0;
		for (const part of parts) {
			const from = offset;
			const to = offset + part.text.length;
			offset = to;
			const left = Math.max(span.start, from);
			const right = Math.min(span.end, to);
			if (right <= left) {
				out.push(part);
				continue;
			}
			if (left > from) out.push({ ...part, text: part.text.slice(0, left - from) });
			out.push({
				...part,
				text: part.text.slice(left - from, right - from),
				fg: this.selectedFg,
				bg: this.selectedBg,
				bold: false,
			});
			if (right < to) out.push({ ...part, text: part.text.slice(right - from) });
		}
		return out;
	}
}
