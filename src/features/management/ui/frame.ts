/**
 * Каркас модалки в стиле Adaptive Bottom Sheet: без внешней коробки,
 * `--bg` фон, accent-линия сверху, заголовок, body и footer.
 * В приложении монтируется в общий SheetDock между лентой и композером.
 */
import {
	BoxRenderable,
	TextRenderable,
	type CliRenderer,
	type KeyEvent,
	type MouseEvent,
	type PasteEvent,
	type Renderable,
} from "@opentui/core";
import type { ThemeTokens } from "../types.ts";
import { getSheetHost } from "./sheet.ts";
import { opaqueParts, styled, type Part } from "./styled.ts";

export type RowView = {
	/** Части строки; для клика/колеса. */
	parts: Part[];
	selected?: boolean;
	/** Клик по строке. */
	onPress?: () => void;
	/** Колесо над строкой. */
	onWheel?: (direction: number) => void;
	/** Не рисовать фон выделения. */
	flat?: boolean;
	/** Явный фон строки (фильтр и т.п.). */
	background?: string;
};

export type ModalFrameOptions = {
	title: string;
	subtitle?: string;
	footer?: string;
	/** Правая подпись футера, например `/resume` или `Alt+P`. */
	footerRight?: string;
	/** Своя линия статуса под списком. */
	status?: string;
	/** Разрешить split-preview на широком экране. */
	split?: boolean;
	/** Клик по `[Esc]` и Esc-логика модалки. */
	onClose?: () => void;
	/** Желаемая ширина fallback-режима без SheetDock. */
	width?: number;
	/** Желаемая высота fallback-режима без SheetDock. */
	height?: number;
	maxWidth?: number;
	maxHeight?: number;
};

const MIN_WIDTH = 34;
const MIN_HEIGHT = 7;
const MAX_SHEET_RATIO = 0.48;

export class ModalFrame {
	readonly renderer: CliRenderer;
	theme: ThemeTokens;
	readonly root: BoxRenderable;
	protected readonly header: TextRenderable;
	protected readonly subtitleText: TextRenderable;
	/** Левая колонка списка. */
	protected readonly body: BoxRenderable;
	protected readonly footerText: TextRenderable;
	protected readonly sheetMode: boolean;
	private readonly host?: BoxRenderable;
	private readonly headerRow: BoxRenderable;
	private readonly titleWrap: BoxRenderable;
	private readonly closeText: TextRenderable;
	private readonly bodyOuter: BoxRenderable;
	private readonly previewBox: BoxRenderable;
	private readonly statusText: TextRenderable;
	private readonly footerRule: TextRenderable;
	private readonly footerRow: BoxRenderable;
	private readonly footerRightText: TextRenderable;
	private readonly options: ModalFrameOptions;
	private readonly onResize: () => void;
	protected split = false;
	private splitWanted = false;
	private destroyed = false;
	private fixedBodyHeight: number | undefined;
	private titleValue: string;
	private subtitleValue: string | undefined;
	private footerValue: string;
	private footerRightValue: string;
	private statusValue: string;
	private closeLabelValue = "[Esc]";

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: ModalFrameOptions) {
		this.renderer = renderer;
		this.theme = theme;
		this.options = options;
		this.titleValue = options.title;
		this.subtitleValue = options.subtitle;
		this.footerValue = options.footer ?? "";
		this.footerRightValue = options.footerRight ?? "";
		this.statusValue = options.status ?? "";
		this.host = getSheetHost();
		this.sheetMode = Boolean(this.host);

		const maxSheetHeight = this.maxSheetHeight();
		this.root = new BoxRenderable(renderer, {
			position: this.sheetMode ? undefined : "absolute",
			zIndex: this.sheetMode ? 0 : 200,
			flexDirection: "column",
			width: this.sheetMode ? Math.max(20, renderer.width) : Math.max(MIN_WIDTH, options.width ?? 76),
			height: this.sheetMode ? "auto" : Math.max(MIN_HEIGHT, options.height ?? 20),
			maxHeight: this.sheetMode ? maxSheetHeight : options.maxHeight,
			border: ["top"],
			borderColor: theme.accent,
			backgroundColor: theme.bg,
		});

		this.headerRow = new BoxRenderable(renderer, {
			flexDirection: "row",
			width: "100%",
			height: 1,
			paddingX: 1,
			backgroundColor: theme.bg,
		});
		this.titleWrap = new BoxRenderable(renderer, {
			flexDirection: "row",
			flexGrow: 1,
			height: 1,
			backgroundColor: theme.bg,
		});
		this.header = new TextRenderable(renderer, {
			content: "",
			fg: theme.fg,
			wrapMode: "none",
			truncate: true,
			selectable: false,
		});
		this.subtitleText = new TextRenderable(renderer, {
			content: "",
			fg: theme.muted,
			wrapMode: "none",
			truncate: true,
			selectable: false,
		});
		this.closeText = new TextRenderable(renderer, {
			content: styled(opaqueParts([{ text: "[Esc]", fg: theme.dim }], theme.bg)),
			wrapMode: "none",
			selectable: false,
		});
		this.closeText.onMouseDown = () => this.requestClose();
		this.titleWrap.add(this.header);
		this.titleWrap.add(this.subtitleText);
		this.headerRow.add(this.titleWrap);
		this.headerRow.add(this.closeText);

		this.bodyOuter = new BoxRenderable(renderer, {
			flexDirection: "column",
			width: "100%",
			minHeight: 0,
			minWidth: 0,
			backgroundColor: theme.bg,
		});
		this.body = new BoxRenderable(renderer, {
			flexDirection: "column",
			flexGrow: 1,
			flexShrink: 1,
			minHeight: 0,
			minWidth: 0,
			width: "100%",
			overflow: "hidden",
			backgroundColor: theme.bg,
		});
		this.previewBox = new BoxRenderable(renderer, {
			flexDirection: "column",
			width: "44%",
			flexShrink: 0,
			paddingLeft: 1,
			paddingRight: 1,
			border: ["left"],
			borderColor: theme.rule,
			overflow: "hidden",
			backgroundColor: theme.bg,
			visible: false,
		});
		this.bodyOuter.add(this.body);
		this.bodyOuter.add(this.previewBox);

		this.statusText = new TextRenderable(renderer, {
			content: "",
			fg: theme.accent,
			wrapMode: "none",
			truncate: true,
			paddingX: 1,
			selectable: false,
		});
		this.statusText.visible = false;
		this.footerRule = new TextRenderable(renderer, {
			content: styled([{ text: "", fg: theme.rule }]),
			wrapMode: "none",
			selectable: false,
		});
		this.footerRow = new BoxRenderable(renderer, {
			flexDirection: "row",
			width: "100%",
			height: 1,
			paddingX: 1,
			backgroundColor: theme.bg,
		});
		this.footerText = new TextRenderable(renderer, {
			content: "",
			fg: theme.dim,
			wrapMode: "none",
			truncate: true,
			flexGrow: 1,
			selectable: false,
		});
		this.footerRightText = new TextRenderable(renderer, {
			content: styled(opaqueParts([{ text: options.footerRight ? `  ${options.footerRight}` : "", fg: theme.muted }], theme.bg)),
			wrapMode: "none",
			selectable: false,
		});
		this.footerRow.add(this.footerText);
		this.footerRow.add(this.footerRightText);

		this.root.add(this.headerRow);
		this.root.add(this.bodyOuter);
		this.root.add(this.statusText);
		this.root.add(this.footerRule);
		this.root.add(this.footerRow);

		if (this.host) this.host.add(this.root);
		else renderer.root.add(this.root);
		this.setTitle(options.title, options.subtitle);
		this.setFooter(options.footer ?? "");
		if (options.status) this.setStatus(options.status);
		this.updateFooterRule();
		this.layout();
		this.onResize = () => {
			this.layout();
			// OpenTUI может прислать resize до обновления renderer.width.
			// Второй проход после layout-фазы фиксирует ширину линий/превью.
			setTimeout(() => {
				if (!this.destroyed) this.layout();
			}, 0).unref?.();
		};
		renderer.on("resize", this.onResize);
		renderer.requestRender();
	}

	get isOpen(): boolean {
		return !this.destroyed && this.root.visible;
	}

	get innerWidth(): number {
		if (this.split) {
			// 44% уходит под preview (округление flex), остальное — body;
			// вычитаем 2 колонки paddingX у строк списка.
			const total = Math.max(1, this.root.width);
			return Math.max(10, total - Math.round(total * 0.44) - 2);
		}
		return Math.max(1, this.root.width - 2);
	}

	get innerHeight(): number {
		if (this.sheetMode) {
			if (this.fixedBodyHeight !== undefined) return this.fixedBodyHeight;
			if (this.split) return 9;
			return this.maxBodyHeight;
		}
		return Math.max(1, this.root.height - 6);
	}

	/** Максимальная высота body в шторке (без header/footer/status). */
	get maxBodyHeight(): number {
		if (!this.sheetMode) return Math.max(1, this.root.height - 6);
		const chrome = 4 + (this.statusText.visible ? 1 : 0);
		return Math.max(1, this.maxSheetHeight() - chrome);
	}

	/** Нажатие на `[Esc]` в шапке: подкласс закрывает свою модалку. */
	protected requestClose(): void {
		this.options.onClose?.();
	}

	/**
	 * Живая смена темы: обновляем статичные узлы рамки и просим подкласс
	 * перерисовать свои строки текущим `this.theme`.
	 */
	setTheme(theme: ThemeTokens): void {
		if (this.destroyed) return;
		this.theme = theme;
		this.root.backgroundColor = theme.bg;
		this.root.borderColor = theme.accent;
		this.headerRow.backgroundColor = theme.bg;
		this.titleWrap.backgroundColor = theme.bg;
		this.bodyOuter.backgroundColor = theme.bg;
		this.body.backgroundColor = theme.bg;
		this.previewBox.backgroundColor = theme.bg;
		this.previewBox.borderColor = theme.rule;
		this.footerRow.backgroundColor = theme.bg;
		this.header.fg = theme.fg;
		this.subtitleText.fg = theme.muted;
		this.statusText.fg = theme.accent;
		this.footerText.fg = theme.dim;
		this.footerRightText.fg = theme.muted;
		this.setTitle(this.titleValue, this.subtitleValue);
		this.setFooter(this.footerValue);
		this.setFooterRight(this.footerRightValue);
		this.setStatus(this.statusValue);
		this.setCloseLabel(this.closeLabelValue);
		this.updateFooterRule();
		this.render();
		this.requestRender();
	}

	/** Подклассы перерисовывают динамический контент; база — no-op. */
	protected render(): void {}

	setTitle(title: string, subtitle?: string): void {
		if (this.destroyed) return;
		this.titleValue = title;
		this.subtitleValue = subtitle;
		this.header.content = styled(opaqueParts([{ text: title, fg: this.theme.fg, bold: true }], this.theme.bg));
		this.subtitleText.content = subtitle
			? styled(opaqueParts([{ text: `  ${subtitle}`, fg: this.theme.muted }], this.theme.bg))
			: "";
		this.subtitleText.visible = Boolean(subtitle);
		this.requestRender();
	}

	setFooter(text: string): void {
		if (this.destroyed) return;
		this.footerValue = text;
		this.footerText.content = text ? styled(opaqueParts([{ text, fg: this.theme.dim }], this.theme.bg)) : "";
		this.updateFooterRule();
		this.requestRender();
	}

	setFooterRight(text: string): void {
		if (this.destroyed) return;
		this.footerRightValue = text;
		this.footerRightText.content = text
			? styled(opaqueParts([{ text: `  ${text}`, fg: this.theme.muted }], this.theme.bg))
			: "";
		this.requestRender();
	}

	setStatus(text: string): void {
		if (this.destroyed) return;
		const value = text.trim();
		this.statusValue = value;
		this.statusText.content = value ? styled(opaqueParts([{ text: value, fg: this.theme.accent }], this.theme.bg)) : "";
		this.statusText.visible = Boolean(value);
		this.requestRender();
	}

	/** Текст правой подписи шапки, например `[Esc skip]`. */
	setCloseLabel(text: string): void {
		if (this.destroyed) return;
		this.closeLabelValue = text;
		this.closeText.content = styled(opaqueParts([{ text, fg: this.theme.dim }], this.theme.bg));
		this.requestRender();
	}

	/**
	 * Фиксированная высота тела шторки. Нужна диалогам, где навигация не должна
	 * менять верхнюю границу (`ask`): высота зависит от вопроса, не от выбора.
	 */
	setBodyHeight(height: number | "auto"): void {
		if (this.destroyed) return;
		if (!this.sheetMode) return;
		if (height === "auto") {
			this.fixedBodyHeight = undefined;
			this.bodyOuter.height = "auto";
			this.body.height = "auto";
			this.previewBox.height = "auto";
		} else {
			const value = Math.max(1, Math.min(Math.round(height), this.maxBodyHeight));
			this.fixedBodyHeight = value;
			this.bodyOuter.height = value;
			this.body.height = value;
			this.previewBox.height = value;
		}
		this.updateSheetHeight();
		this.requestRender();
	}

	/** Полностью заменить строки списка. */
	setRows(rows: readonly RowView[]): void {
		if (this.destroyed) return;
		for (const child of this.body.getChildren()) child.destroy();
		for (const row of rows) this.body.add(this.buildRow(row));
		this.updateSheetHeight();
		this.requestRender();
	}

	/** Строки правой split-preview. */
	setPreviewRows(rows: readonly RowView[]): void {
		if (this.destroyed) return;
		for (const child of this.previewBox.getChildren()) child.destroy();
		for (const row of rows) this.previewBox.add(this.buildRow(row));
		this.requestRender();
	}

	setSplit(enabled: boolean): void {
		if (this.destroyed) return;
		this.splitWanted = enabled;
		this.applySplit();
	}

	protected applySplit(): void {
		const next = this.splitWanted && this.renderer.width >= 100;
		if (next === this.split) {
			this.previewBox.visible = next;
			return;
		}
		this.split = next;
		this.bodyOuter.flexDirection = next ? "row" : "column";
		this.body.width = next ? "auto" : "100%";
		this.body.flexBasis = next ? 0 : "auto";
		this.previewBox.visible = next;
		this.previewBox.width = "44%";
		if (this.sheetMode) {
			if (next) {
				const height = this.fixedBodyHeight ?? 9;
				this.bodyOuter.height = height;
				this.body.height = height;
				this.previewBox.height = height;
			} else {
				this.bodyOuter.height = this.fixedBodyHeight ?? "auto";
				this.body.height = this.fixedBodyHeight ?? "auto";
				this.previewBox.height = this.fixedBodyHeight ?? "auto";
				this.root.height = "auto";
			}
		}
		this.updateSheetHeight();
		this.requestRender();
	}

	/** Строка-фильтр (`> query`) или другой однострочный элемент. */
	buildTextRow(parts: readonly Part[], background?: string): BoxRenderable {
		const box = new BoxRenderable(this.renderer, {
			width: "100%",
			height: 1,
			flexDirection: "row",
			paddingX: 1,
			backgroundColor: background ?? this.theme.bg,
		});
		box.add(
			new TextRenderable(this.renderer, {
				content: styled(opaqueParts(parts, background ?? this.theme.bg)),
				bg: background ?? this.theme.bg,
				wrapMode: "none",
				truncate: true,
				selectable: false,
			}),
		);
		return box;
	}

	private buildRow(row: RowView): BoxRenderable {
		const background = row.background ?? (row.selected && !row.flat ? this.theme.userBg : this.theme.bg);
		const box = new BoxRenderable(this.renderer, {
			width: "100%",
			height: 1,
			flexShrink: 0,
			flexDirection: "row",
			paddingX: 1,
			backgroundColor: background,
		});
		box.add(
			new TextRenderable(this.renderer, {
				content: styled(opaqueParts(row.parts, background)),
				bg: background,
				wrapMode: "none",
				truncate: true,
				selectable: false,
			}),
		);
		if (row.onPress) {
			box.onMouseDown = () => row.onPress?.();
		}
		if (row.onWheel) {
			box.onMouseScroll = (event: MouseEvent) => {
				const direction = event.scroll?.direction;
				row.onWheel?.(direction === "up" ? -1 : direction === "down" ? 1 : 0);
			};
		}
		return box;
	}

	layout(): void {
		if (this.destroyed) return;
		if (this.sheetMode) {
			this.root.width = Math.max(20, this.renderer.width);
			this.root.maxHeight = this.maxSheetHeight();
			this.applySplit();
			this.updateSheetHeight();
			this.updateFooterRule();
			this.requestRender();
			this.onLayout();
			return;
		}
		const cols = this.renderer.width;
		const rows = this.renderer.height;
		const maxWidth = Math.min(this.options.maxWidth ?? 96, Math.max(MIN_WIDTH, cols - 4));
		const maxHeight = Math.min(this.options.maxHeight ?? 30, Math.max(MIN_HEIGHT, rows - 2));
		const width = Math.max(MIN_WIDTH, Math.min(this.options.width ?? 76, maxWidth));
		const height = Math.max(MIN_HEIGHT, Math.min(this.options.height ?? 20, maxHeight));
		this.root.width = width;
		this.root.height = height;
		this.root.left = Math.max(1, Math.floor((cols - width) / 2));
		this.root.top = Math.max(1, Math.floor((rows - height) / 2));
		this.requestRender();
		this.onLayout();
	}

	/** Хук после resize/layout: пикеры пересчитывают строки и высоту. */
	protected onLayout(): void {}

	/** Клавиши по умолчанию обрабатывает наследник; база закрывается по Esc. */
	handleKey(_key: KeyEvent): boolean {
		return false;
	}

	/** Bracketed paste по умолчанию не поглощается (нет поля ввода). */
	handlePaste(_event: PasteEvent): boolean {
		return false;
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.renderer.off("resize", this.onResize);
		try {
			this.host?.remove(this.root);
		} catch {
			// уже вынут/хоста нет
		}
		try {
			this.root.destroyRecursively();
		} catch {
			// renderer мог уже умереть
		}
		this.requestRender();
	}

	protected requestRender(): void {
		this.renderer.requestRender?.();
	}

	protected addToBody(node: Renderable): void {
		this.body.add(node);
	}

	private maxSheetHeight(): number {
		return Math.max(MIN_HEIGHT, Math.floor(this.renderer.height * MAX_SHEET_RATIO));
	}

	/** Для auto-height: не даём коротким спискам занимать пустые строки. */
	private updateSheetHeight(): void {
		if (!this.sheetMode) return;
		this.root.maxHeight = this.maxSheetHeight();
		if (!this.split) this.root.height = "auto";
	}

	private updateFooterRule(): void {
		const width = Math.max(1, this.root.width);
		this.footerRule.content = styled([{ text: "─".repeat(width), fg: this.theme.rule }]);
	}
}
