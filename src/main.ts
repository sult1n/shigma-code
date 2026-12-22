#!/usr/bin/env node
/**
 * shigma-code: минималистичный TUI над бэкендом omp.
 *
 *   shigma-code [--mock] [--cwd DIR] [--theme NAME]
 *
 * --mock     детерминированная тестовая сессия без модели
 * по умолчанию: omp --mode rpc-ui (JSONL, protocol v2)
 */
import { CliRenderEvents, createCliRenderer, type CliRenderer } from "@opentui/core";
import { existsSync, writeFileSync } from "node:fs";
import { App } from "./ui/app.ts";
import { MockBackend } from "./backend/mock.ts";
import { OmpRpcBackend, StreamStallWatchdog, isCompactionNoOpMessage } from "./backend/rpc.ts";
import { detectOmpCapabilities } from "./backend/omp-capabilities.ts";
import { TransportProxy } from "./backend/transport-proxy.ts";
import type { Backend } from "./backend/types.ts";
import {
	applyEvent,
	finishOpenBlocks,
	initialState,
	pruneFinishedJobs,
	settleRunningJobs,
	syncLatestMetricsContext,
	toggleAll,
	toggleDock,
	toggleThinking,
	toggleThinkingVisibility,
	toggleTool,
	toggleTurnGroups,
	toggleTurnGroup,
} from "./state/reducer.ts";
import { collapseCompletedTurns, expandTurnGroups, flattenTurnGroups } from "./state/turn-groups.ts";
import { PromptHistory } from "./state/history.ts";
import { parseInput } from "./format/dock.ts";
import { COMMAND_HELP, builtinCatalog } from "./format/commands.ts";
import { latinKeyName, shortcutKeyName } from "./format/keyboard.ts";
import { RpcActions } from "./features/management/services/rpc-actions.ts";
import { ManagementController, type AskEvent } from "./features/management/controller.ts";
import { SettingsStore } from "./features/management/services/settings-store.ts";
import { readMcpSnapshot, resolveMcpPaths } from "./features/management/services/mcp-manager.ts";
import type { McpReconnectResult } from "./features/management/ui/mcp-modal.ts";
import { blocksFromHistory, sessionStateFromSnapshot } from "./features/management/services/session-history.ts";
import { loadSessionHistory } from "./features/management/services/session-history-loader.ts";
import {
	findSession,
	indexSessions,
	openSessionSafely,
	readSessionMessages,
	readSessionSummary,
	shouldRestartForCwd,
	type OpenSessionOutcome,
	type SessionSummary,
} from "./features/management/services/session-store.ts";
import type { ConfiguredThinkingLevel } from "./features/management/types.ts";
import {
	applyLoopSpec,
	beginLoopIteration,
	disableLoop,
	evaluateLoopCondition,
	evaluateLoopLimit,
	finishLoopIteration,
	initialLoopState,
	loopConditionNotice,
	loopIndicator,
	parseLoopCommand,
	pauseLoop,
	resetLoopCounter,
	resumeLoop,
	shouldSteerLoopMessage,
	toggleLoopCompact,
	withLoopPrompt,
	type LoopCondition,
	type LoopConditionExit,
	type LoopState,
} from "./features/management/services/loop.ts";
import { ModelPickerModal } from "./features/management/ui/model-picker.ts";
import { ThemePickerModal, type ThemeChoice } from "./features/management/ui/theme-picker.ts";
import {
	THINKING_FALLBACK_LEVELS,
	ThinkingPickerModal,
	loadThinkingLevels,
	validateThinkingLevel,
} from "./features/management/ui/thinking-picker.ts";
import { BELL } from "./format/osc52.ts";
import { pasteText } from "./format/paste.ts";
import { isRealBackgroundJob } from "./format/dock.ts";
import { parseComposingTool } from "./format/tool-display.ts";
import { loadImageFile, resolvePastedImagePaths, splitPathArgs } from "./features/images/image-input.ts";
import { readClipboardImageAsync, readClipboardText } from "./features/images/clipboard-image.ts";
import type { GenerationRetry, GenerationStatus } from "./ui/generation-status.ts";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_THEME, loadThemes, type Theme } from "./themes/index.ts";
import {
	ConfigStore,
	SearchBar,
	SearchBarController,
	HELP_TEXT,
	LogsModal,
	RingLog,
	RpcWatchdog,
	DiagnosticLogger,
	TokenSmoother,
	copyText,
	parseCliArgs,
	performCtrlC,
	restartOnSameSession,
} from "./features/resilience/index.ts";
import { cleanupTerminal, configureTerminalCleanup } from "./terminal/cleanup.ts";
import {
	createTerminalTitle,
	findTerminalTitlePreset,
	formatTerminalTitleSpeed,
	normalizeTerminalTitlePreset,
	normalizeTerminalTitleSpeed,
	terminalTitlePresetLabel,
	type TerminalTitleController,
} from "./terminal/title.ts";
import type { BackendEvent, PromptImage, UiState } from "./state/types.ts";

const VERSION = "19.5.0";
const PLAN_MODE_EXTENSION = fileURLToPath(new URL("./backend/plan-mode-extension.ts", import.meta.url));
const VIBE_MODE_EXTENSION = fileURLToPath(new URL("./backend/vibe-mode-extension.ts", import.meta.url));
const PRECISE_MODE_EXTENSION = fileURLToPath(new URL("./backend/precise-mode-extension.ts", import.meta.url));
const GUIDED_GOAL_EXTENSION = fileURLToPath(new URL("./backend/guided-goal-extension.ts", import.meta.url));
const HARNESS_TUNING_EXTENSION = fileURLToPath(new URL("./backend/harness-tuning-extension.ts", import.meta.url));
/** Режимы `/compact <mode>` из omp: это builtin slash-команда, а не customInstructions. */
const COMPACT_MODES: Record<string, true> = {
	remote: true,
	snapcompact: true,
	handoff: true,
	soft: true,
	spotlight: true,
	shake: true,
	smolscan: true,
};

type Args = {
	mock: boolean;
	cwd: string;
	theme?: string;
	print?: string;
	model?: string;
	resume?: string;
	continueSession: boolean;
	errors: string[];
	help: boolean;
	version: boolean;
	configPath?: string;
};

/** CLI-флаги модуля resilience + `--cwd`, которого в нём нет. */
function parseArgs(argv: readonly string[]): Args {
	// `--cwd` — наш собственный флаг: модуль CLI о нём не знает, поэтому
	// вынимаем его до разбора, иначе в errors попадёт «неизвестный флаг».
	let cwd = process.cwd();
	const rest: string[] = [];
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index]!;
		if (arg === "--cwd") {
			cwd = argv[++index] ?? cwd;
			continue;
		}
		if (arg.startsWith("--cwd=")) {
			cwd = arg.slice("--cwd=".length);
			continue;
		}
		rest.push(arg);
	}
	const cli = parseCliArgs(rest);
	return {
		mock: cli.mock,
		cwd,
		theme: cli.theme,
		print: cli.print,
		model: cli.model,
		resume: cli.resume,
		continueSession: cli.continue,
		errors: cli.errors,
		help: cli.help,
		version: cli.version,
		configPath: cli.configPath,
	};
}

function envDurationMs(names: readonly string[], fallback: number): number {
	for (const name of names) {
		const raw = process.env[name];
		if (!raw) continue;
		const value = Number(raw);
		if (Number.isFinite(value) && value > 0) return Math.floor(value);
	}
	return fallback;
}

/** Текущая ветка git или undefined (не репозиторий). */
function readGitBranch(cwd: string): string | undefined {
	try {
		const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
			cwd,
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 1500,
		})
			.toString()
			.trim();
		return branch && branch !== "HEAD" ? branch : undefined;
	} catch {
		return undefined;
	}
}



async function main(): Promise<void> {
	const args = parseArgs(process.argv.slice(2));
	if (args.help) {
		console.log(HELP_TEXT);
		return;
	}
	if (args.version) {
		console.log(`shigma code ${VERSION}`);
		return;
	}
	if (args.errors.length > 0) {
		console.error(args.errors.join("\n"));
		process.exitCode = 2;
		return;
	}
	// `msb exec <name> -- shigma` does not allocate a PTY: the TUI exits
	// silently and the terminal keeps the old frame from the previous process.
	if (!process.stdin.isTTY || !process.stdout.isTTY) {
		console.error("shigma: interactive TUI requires a TTY. Run `msbx sh <sandbox>` and then `shigma`.");
		process.exitCode = 1;
		return;
	}

	const logger = new DiagnosticLogger({ version: VERSION });
	const cleanupTimers = new Set<ReturnType<typeof setInterval>>();
	let appRef: App | undefined;
	let rendererRef: CliRenderer | undefined;
	let backendRef: Backend | undefined;
	let transportRef: TransportProxy | undefined;
	let watchdogRef: RpcWatchdog | undefined;
	let ringLogRef: RingLog | undefined;
	let terminalTitleRef: TerminalTitleController | undefined;
	let crashSnapshot: () => Record<string, unknown> = () => ({});

	logger.log("start", "shigma-code starting", {
		version: VERSION,
		pid: process.pid,
		node: process.version,
		bun: (process.versions as Record<string, string | undefined>).bun ?? null,
		terminal: { columns: process.stdout.columns, rows: process.stdout.rows },
		cwd: args.cwd,
		mock: args.mock,
		model: args.model,
		resume: args.resume,
		continue: args.continueSession,
	});

	configureTerminalCleanup({
		stdin: process.stdin,
		stop: () => {
			for (const timer of cleanupTimers) clearInterval(timer);
			cleanupTimers.clear();
			try {
				terminalTitleRef?.dispose();
			} catch {
				// заголовок уже сброшен
			}
			try {
				watchdogRef?.dispose();
			} catch {
				// watchdog уже остановлен
			}
			try {
				backendRef?.dispose();
			} catch {
				// дочерний процесс уже завершён
			}
			try {
				transportRef?.dispose();
			} catch {
				// прокси уже отключён
			}
		},
		destroy: () => {
			try {
				appRef?.destroy();
			} finally {
				rendererRef?.destroy();
			}
		},
	});
	// `exit` обязан использовать только синхронный cleanup, без async.
	process.on("exit", () => {
		cleanupTerminal();
	});

	const registry = loadThemes();
	const configStore = new ConfigStore({ path: args.configPath });
	const ompCaps = args.mock ? { command: "", nativePlanMode: false } : detectOmpCapabilities();
	let themeName = args.theme ?? configStore.config.theme ?? DEFAULT_THEME;
	if (!registry.has(themeName)) themeName = DEFAULT_THEME;
	let theme: Theme = registry.get(themeName);
	const cancelKeyLabel = (): string => (configStore.config.cancelWithEsc ? "Esc" : "Shift+Esc");

	let backendCwd = args.cwd;
	const makeBackend = (): Backend =>
		args.mock
			? new MockBackend()
			: new OmpRpcBackend({
					cwd: backendCwd,
					// Vibe mode в RPC-режиме omp не имеет нативного входа: расширение
					// всегда даёт `/vibe on|off` и промпт директора.
					// Precise mode — prompt-only fallback на всех версиях omp (в RPC
					// нет классификатора/Jev-режима).
					// На omp >= 19.8.3 plan mode нативный; на старых версиях — fallback.
					args: ompCaps.nativePlanMode
						? [
								"--mode",
								"rpc-ui",
								"-e",
								VIBE_MODE_EXTENSION,
								"-e",
								PRECISE_MODE_EXTENSION,
								"-e",
								GUIDED_GOAL_EXTENSION,
								"-e",
								HARNESS_TUNING_EXTENSION,
							]
						: [
								"--mode",
								"rpc-ui",
								"-e",
								VIBE_MODE_EXTENSION,
								"-e",
								PLAN_MODE_EXTENSION,
								"-e",
								PRECISE_MODE_EXTENSION,
								"-e",
								GUIDED_GOAL_EXTENSION,
								"-e",
								HARNESS_TUNING_EXTENSION,
							],
					// Диалоги расширений обрабатывает ManagementController через
					// raw-кадры; backend не должен отвечать за него автоматически.
					onUiRequest: () => undefined,
					log: (line) => logger.log("rpc", line),
				});
	let backend: Backend = makeBackend();
	const transportProxy = new TransportProxy(backend.transport as never);
	backendRef = backend;
	transportRef = transportProxy;

	let state: UiState = {
		...initialState(),
		collapseLongTurns: configStore.config.collapseLongTurns,
		toolDisplayVariant: configStore.config.toolDisplayVariant,
	};
	/** Картинки, прикреплённые к следующему prompt (Ctrl+V / /image). */
	let pendingImages: PromptImage[] = [];
	terminalTitleRef = createTerminalTitle({
		env: process.env,
		preset: configStore.config.terminalTitlePreset,
		speed: configStore.config.terminalTitleSpeed,
	});
	let titleDoneUntil = 0;
	let titleDoneElapsedSeconds: number | undefined;
	let titleLastElapsedSeconds = 0;
	const updateTerminalTitle = (): void => {
		const title = terminalTitleRef;
		if (!title) return;
		const label = state.session.sessionName?.trim() || basename(state.session.cwd ?? backendCwd);
		title.setLabel(label);
		const disconnected = watchdogRef?.stateValue.status === "disconnected";
		if (disconnected) {
			title.setDetails({});
			title.setState("error");
			return;
		}
		const busy = isBusy() || state.session.isCompacting === true;
		const now = Date.now();
		let elapsedSeconds: number | undefined;
		if (generationActive && generationStartedAt > 0) {
			titleLastElapsedSeconds = Math.max(0, Math.floor((now - generationStartedAt) / 1000));
			elapsedSeconds = titleLastElapsedSeconds;
		} else if (busy) {
			elapsedSeconds = titleLastElapsedSeconds;
		} else if (titleDoneUntil > now) {
			elapsedSeconds = titleDoneElapsedSeconds;
		}
		let pendingAsk = false;
		let pendingTool: string | undefined;
		const blocks = flattenTurnGroups(state.blocks);
		for (let index = blocks.length - 1; index >= 0; index -= 1) {
			const block = blocks[index]!;
			if (block.kind !== "tool" || block.status !== "pending") continue;
			const name = block.name.toLowerCase();
			if (name === "ask" || name === "ask_user_question" || block.id.startsWith("ask:")) {
				pendingAsk = true;
				break;
			}
			pendingTool ??= block.name;
		}
		if (pendingAsk) {
			title.setDetails({ elapsedSeconds });
			title.setState("ask");
			return;
		}
		if (busy) {
			const runningAgents = state.subagents.filter((agent) => agent.status === "running").length;
			if (runningAgents > 0) {
				title.setDetails({ agentCount: runningAgents, elapsedSeconds });
				title.setState("agents");
				return;
			}
			if (pendingTool) {
				title.setDetails({ toolName: pendingTool, elapsedSeconds });
				title.setState("tool");
				return;
			}
			if (shellOnly) {
				title.setDetails({ toolName: "bash", elapsedSeconds });
				title.setState("tool");
				return;
			}
			title.setDetails({ elapsedSeconds });
			if (generationStreamKind === "assistant" || generationAction === "Generating") {
				title.setState("generating");
			} else {
				title.setState("thinking");
			}
			return;
		}
		if (titleDoneUntil > now) {
			title.setDetails({ elapsedSeconds });
			title.setState("done");
			return;
		}
		title.setDetails({ elapsedSeconds: undefined });
		title.setState("idle");
	};
	// Реальная git-ветка рабочей директории: если не репозиторий — сегмента не будет.
	let branch = readGitBranch(backendCwd);
	let planMode = configStore.config.permissionMode === "plan mode";
	let vibeMode = false;
	let preciseMode = false;
	let loop: LoopState = initialLoopState();
	/** Эпоха состояния loop: отменяет устаревшие async-проверки условий/компакции. */
	let loopEpoch = 0;
	let loopAdvancing = false;
	let loopConditionSeq = 0;
	let loopConditionChild: ChildProcess | undefined;
	let loopCompactionSeq = 0;
	let pendingLoopCompaction: { token: number; finish: () => void } | undefined;

	const renderer = await createCliRenderer({
		screenMode: "alternate-screen",
		useMouse: true,
		// Kitty keyboard protocol нужен для Shift+Enter по CSI-u
		// (`\x1b[13;2u`) и modifyOtherKeys (`\x1b[27;2;13~`).
		useKittyKeyboard: {},
		autoFocus: false,
		backgroundColor: theme.colors.bg,
		exitOnCtrlC: false,
		// Сигналы обрабатывает shigma-code: cleanupTerminal должен успеть
		// записать reset-последовательности до того, как OpenTUI закроет PTY.
		exitSignals: [],
		targetFps: 60,
		maxFps: 60,
		// synchronizedOutput оставляем "auto": msbx/PTY сам решает, безопасно ли
		// оборачивать кадр в synchronized-update (на медленном PTY это дороже).
		synchronizedOutput: "auto",
		gatherStats: false,
	});
	rendererRef = renderer;
	renderer.on("resize", () => {
		logger.log("ui", "resize", { columns: renderer.width, rows: renderer.height });
	});
	renderer.on(CliRenderEvents.RENDER_ERROR, (event: { error?: unknown }) => {
		const error = event?.error;
		logger.log("error", "renderer error", {
			error: error instanceof Error ? error.message : String(error),
			stack: error instanceof Error ? error.stack : undefined,
		});
	});
	const themeColorsProxy = () => theme.colors;
	const app = new App(
		renderer,
		theme,
		{ version: VERSION, cwd: backendCwd },
		{
			onSubmit: (text, behavior, images) => void submit(text, behavior, images),
			onAbort: () => cancelWork(),
			onQuit: () => shutdown(0),
			onToggleThinking: (id) => {
				state = toggleThinking(state, id);
				syncSearch();
			app.setState(state);
			},
			onToggleTool: (id) => {
				state = toggleTool(state, id);
				syncSearch();
				app.setState(state);
			},
			onToggleTurnGroup: (id) => {
				// Состав шагов для поиска не меняется, курсор Ctrl+F сохраняется.
				state = toggleTurnGroup(state, id);
				app.setState(state);
			},
			onToggleThinkingVisibility: () => {
				state = toggleThinkingVisibility(state);
				syncSearch();
			app.setState(state);
			},
			onToggleAll: () => {
				state = toggleAll(state);
				syncSearch();
			app.setState(state);
			},
			onRewind: (blockId) => {
				void backend
					.rewind?.(blockId)
					.then((text) => {
						if (text) app.setInput(text);
						app.setNotice("Rewound: edit and send again");
					})
					.catch((error: unknown) => {
						watchdogLog.push("error", `rewind: ${error instanceof Error ? error.message : String(error)}`);
						app.setNotice(`Rewind failed: ${error instanceof Error ? error.message : String(error)}`);
					});
			},
			onJump: (blockId) => app.jumpToPrompt(blockId),
			onToggleDock: () => {
				state = toggleDock(state);
				syncSearch();
			app.setState(state);
			},
			onKillJob: (jobId) => {
				backend.abortShell?.();
				const now = Date.now();
				state = {
					...state,
					jobs: state.jobs.map((job) =>
						job.id === jobId ? { ...job, status: "done" as const, updatedAt: now, finishedAt: job.finishedAt ?? now } : job,
					),
				};
				syncActivity();
				syncSearch();
			app.setState(state);
			},
			onEditQueued: (kind, text) => void editQueued(kind, text),
			onRemoveQueued: (kind, text) => void dropQueued(kind, text),
			onPromoteQueued: (text) => void promoteQueued(text),
			onNewOutput: () => {
				app.scrollToEnd();
			},
			onSelectionFinished: (text) => {
				if (!configStore.config.copyOnSelect || !text) return;
				const result = copyText(text, { env: process.env });
				app.clearSelection();
				app.setNotice(result.status);
			},
			onRemoveImage: (index) => {
				removePendingImage(index);
			},
		},
	);
	appRef = app;
	app.setPlanMode(planMode);
	app.setVibeMode(vibeMode);
	app.setPreciseMode(preciseMode);
	app.setLoopState(loopIndicator(loop));
	app.setAnimationSpeed(configStore.config.animationSpeed);
	app.setCancelKeyHint(cancelKeyLabel().toLowerCase());

	const MAX_PENDING_IMAGES = 8;
	function addPendingImages(loaded: readonly PromptImage[], errors: readonly string[] = []): void {
		const added: PromptImage[] = [];
		for (const image of loaded) {
			if (pendingImages.length + added.length >= MAX_PENDING_IMAGES) {
				errors = [...errors, `Max ${MAX_PENDING_IMAGES} images per prompt`];
				break;
			}
			added.push(image);
		}
		if (added.length > 0) {
			pendingImages = [...pendingImages, ...added];
			app.setAttachments(pendingImages);
		}
		if (errors.length > 0 && added.length === 0) {
			app.setNotice(errors[0]!, "error");
			return;
		}
		if (errors.length > 0) {
			app.setNotice(`Attached ${added.length} image${added.length === 1 ? "" : "s"}; ${errors[0]}`, "error");
			return;
		}
		if (added.length === 1) {
			const image = added[0]!;
			const dims = image.width && image.height ? ` (${image.width}x${image.height})` : "";
			app.setNotice(`Attached ${image.name ?? "image"}${dims}`);
			return;
		}
		app.setNotice(`Attached ${added.length} images`);
	}
	function attachImageFiles(paths: readonly string[]): void {
		const loaded: PromptImage[] = [];
		const errors: string[] = [];
		for (const raw of paths) {
			let target = raw;
			if (raw.startsWith("file://")) {
				try {
					target = fileURLToPath(raw);
				} catch {
					errors.push(`Invalid path: ${raw}`);
					continue;
				}
			} else if (raw === "~" || raw.startsWith("~/")) {
				target = resolve(homedir(), raw.slice(2));
			} else {
				target = resolve(backendCwd, raw);
			}
			const result = loadImageFile(target);
			if (result.ok) loaded.push(result.image);
			else errors.push(`${raw}: ${result.error}`);
		}
		addPendingImages(loaded, errors);
	}
	let clipboardReadInFlight = false;
	async function pasteClipboard(): Promise<void> {
		if (clipboardReadInFlight) return;
		clipboardReadInFlight = true;
		try {
			const image = await readClipboardImageAsync({ env: process.env });
			if (image.ok) {
				addPendingImages([image.image]);
				return;
			}
			const text = await readClipboardText({ env: process.env });
			if (text) {
				const paths = resolvePastedImagePaths(text, backendCwd);
				if (paths.length > 0) {
					attachImageFiles(paths);
					return;
				}
				app.insertText(text);
				return;
			}
			app.setNotice(image.error === "Clipboard has no image" ? "Clipboard is empty" : image.error, "error");
		} finally {
			clipboardReadInFlight = false;
		}
	}
	function clearPendingImages(notice = true): void {
		pendingImages = [];
		app.setAttachments([]);
		if (notice) app.setNotice("Images cleared");
	}
	function removePendingImage(index: number): boolean {
		if (index < 0 || index >= pendingImages.length) return false;
		const removed = pendingImages[index]!;
		pendingImages = pendingImages.filter((_, current) => current !== index);
		app.setAttachments(pendingImages);
		app.setNotice(`Removed ${removed.name ?? "image"}`);
		return true;
	}
	let catalog = builtinCatalog();
	app.initAutocomplete(catalog, backendCwd);
	const actions = new RpcActions(transportProxy as never, {
		negotiateV2: false,
		onNotice: (notice) => app.setNotice(notice.message),
	});

	const settings = new SettingsStore(
		{
			keepMenusOpen: configStore.config.keepMenusOpen,
			collapseLongTurns: configStore.config.collapseLongTurns,
			animationSpeed: configStore.config.animationSpeed,
			terminalTitlePreset: configStore.config.terminalTitlePreset,
			terminalTitleSpeed: configStore.config.terminalTitleSpeed,
			cancelWithEsc: configStore.config.cancelWithEsc,
			toolDisplayVariant: configStore.config.toolDisplayVariant,
		},
		{
			load: () => ({
				keepMenusOpen: configStore.config.keepMenusOpen,
				collapseLongTurns: configStore.config.collapseLongTurns,
				animationSpeed: configStore.config.animationSpeed,
				terminalTitlePreset: configStore.config.terminalTitlePreset,
				terminalTitleSpeed: configStore.config.terminalTitleSpeed,
				cancelWithEsc: configStore.config.cancelWithEsc,
				toolDisplayVariant: configStore.config.toolDisplayVariant,
			}),
			save: (value) => {
				configStore.set({
					keepMenusOpen: value.keepMenusOpen,
					collapseLongTurns: value.collapseLongTurns,
					animationSpeed: value.animationSpeed,
					terminalTitlePreset: value.terminalTitlePreset,
					terminalTitleSpeed: value.terminalTitleSpeed,
					cancelWithEsc: value.cancelWithEsc,
					toolDisplayVariant: value.toolDisplayVariant,
				});
			},
		},
	);

	settings.subscribe((value, changed) => {
		if ("animationSpeed" in changed) app.setAnimationSpeed(value.animationSpeed);
		if ("cancelWithEsc" in changed) app.setCancelKeyHint(cancelKeyLabel().toLowerCase());
		if ("terminalTitlePreset" in changed) terminalTitleRef?.setPreset(value.terminalTitlePreset);
		if ("terminalTitleSpeed" in changed) terminalTitleRef?.setSpeed(value.terminalTitleSpeed);
		if ("terminalTitlePreset" in changed || "terminalTitleSpeed" in changed) updateTerminalTitle();
		if ("collapseLongTurns" in changed) {
			state = { ...state, collapseLongTurns: value.collapseLongTurns };
			state = value.collapseLongTurns ? collapseCompletedTurns(state) : expandTurnGroups(state);
			syncSearch();
			app.setState(state);
		}
		if ("toolDisplayVariant" in changed) {
			state = { ...state, toolDisplayVariant: value.toolDisplayVariant };
			syncSearch();
			app.setState(state);
		}
	});

	let reconnectMcp: (() => Promise<McpReconnectResult>) | undefined;

	const syncAfterSheetClose = (): void => {
		// ModalPicker.close might still be unwinding; repeat on next tick.
		app.syncSheetOpen();
		setTimeout(() => app.syncSheetOpen(), 0);
	};

	// Модуль управления: модалки сессий/дерева/MCP/настроек и «тяжёлые» команды.
	// Свой автокомплит он не использует — список `/` рисует App.
	const management = new ManagementController({
		renderer,
		theme: theme.colors,
		actions,
		settings,
		cwd: backendCwd,
		themes: registry.names,
		onTheme: (name) => applyThemeName(name),
		onNotice: (message) => app.setNotice(message),
		onEditorText: (text) => app.setInput(text),
		onCopyText: (text) => {
			const result = copyText(text, { env: process.env });
			app.setNotice(result.status);
		},
		onUiResponse: (request) => {
			if (request.approval === true) {
				// omp выходит из plan mode после Approve; отдельного события нет,
				// поэтому перечитываем get_state.
				setTimeout(() => void refreshBackendState(), 120);
			}
		},
		onSheetOpen: () => {
			app.dismissAutocomplete();
			// Шторка создаётся после resetModal: снимаем autocompleteDock с
			// layout сразу после её добавления, не дожидаясь тика.
			setTimeout(() => app.syncSheetOpen(), 0);
		},
		onSheetClose: () => syncAfterSheetClose(),
		onAskEvent: (event) => handleAskEvent(event),
		onSessionChanged: (summary) => void loadSession(summary),
		onSwitchAcrossCwd: (summary) => switchSessionAcrossCwd(summary),
		isGenerating: () => isBusy(),
		abortGeneration,
		onModelsChanged: async () => {
			await watchdog?.restart();
		},
		onMcpReconnect: async () =>
			reconnectMcp
				? reconnectMcp()
					: {
							snapshot: readMcpSnapshot(resolveMcpPaths({ cwd: backendCwd })),
							activeCount: readMcpSnapshot(resolveMcpPaths({ cwd: backendCwd })).activeCount,
						},
		onSkillsChanged: async () => {
			await watchdog?.restart();
		},
	});
	let modelPicker: ModelPickerModal | undefined;
	let logs: LogsModal | undefined;
	const openModelPicker = (): void => {
		app.dismissAutocomplete();
		modelPicker?.close();
		modelPicker = new ModelPickerModal(renderer, theme.colors, {
			actions,
			keepOpen: settings.current.keepMenusOpen,
			onModelsChanged: async () => {
				await watchdog?.restart();
			},
			onClose: () => {
				modelPicker = undefined;
				syncAfterSheetClose();
				app.requestRender();
			},
			onChanged: (row) => app.setNotice(`Model: ${row.provider}/${row.id}`),
			onError: (message) => app.setNotice(`Model: ${message}`),
		});
		app.attachOverlay(modelPicker.root);
	};

	/** CLI startup: -m model, -c continue, -r resume. */
	async function applyStartupOptions(): Promise<void> {
		try {
			await actions.waitForReady(15_000);
			if (args.model) {
				const slash = args.model.indexOf("/");
				if (slash > 0) {
					await actions.setModel(args.model.slice(0, slash), args.model.slice(slash + 1));
					const snapshot = await actions.getState();
					state = { ...state, session: { ...state.session, ...sessionStateFromSnapshot(snapshot, backendCwd) } };
					app.setState(state);
				}
			}
			let summary: SessionSummary | undefined;
			if (args.resume) {
				summary = args.resume.endsWith(".jsonl")
					? readSessionSummary(args.resume)
					: findSession(indexSessions({ all: true, collapseContinuations: false }), args.resume);
				if (!summary) app.setNotice(`Resume target not found: ${args.resume}`);
			} else if (args.continueSession) {
				summary = indexSessions({ cwd: backendCwd })[0];
			}
			if (summary) {
				const outcome =
					backend instanceof OmpRpcBackend && shouldRestartForCwd(backendCwd, summary.cwd)
						? await switchSessionAcrossCwd(summary)
						: await openSessionSafely(
								{ sessionFile: summary.path, sessionDir: dirname(summary.path) },
								{ actions },
							);
				if (outcome.status === "opened") await loadSession(summary);
				else if (outcome.status === "failed") app.setNotice(`Resume failed: ${outcome.error}`);
				else if (outcome.status === "model_unavailable") app.setNotice(`Cannot restore model: ${outcome.requestedModel ?? outcome.error}`);
				else app.setNotice("Resume cancelled");
			}
		} catch (error) {
			watchdogLog.push("error", `startup options: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Replace the feed with the selected session history. */
	async function loadSession(summary?: SessionSummary): Promise<void> {
		app.cancelTransientAnimations();
		resetSessionModes();
		const previousSession = state.session;
		const collapseLongTurns = state.collapseLongTurns;
		state = {
			...initialState(),
			collapseLongTurns,
			toolDisplayVariant: state.toolDisplayVariant ?? configStore.config.toolDisplayVariant,
			session: { ...previousSession, ...(summary ? { cwd: summary.cwd } : {}) },
		};
		syncSearch();
		app.setState(state);
		app.scrollToEnd();
		app.setNotice(summary ? "Loading session…" : "Opening new session…");

		const statePromise = actions.getState().catch(() => undefined);
		let messages: unknown[] = [];
		let warnings: string[] = [];
		let source: "rpc-page" | "rpc-monolithic" | "disk" = "rpc-page";
		let failure: unknown;
		let usedDisk = false;
		try {
			const loaded = await loadSessionHistory(actions, {
				pageSize: 100,
				pageTimeoutMs: 20_000,
				monolithTimeoutMs: 30_000,
			});
			messages = loaded.messages;
			warnings = loaded.warnings;
			source = loaded.source;
			logger.log("rpc", "session history loaded", {
				source,
				pages: loaded.pages,
				messages: messages.length,
				total: loaded.total,
			});
		} catch (error) {
			failure = error;
			const message = error instanceof Error ? error.message : String(error);
			watchdogLog.push("error", `history: ${message}`);
			logger.log("error", "session history rpc failed", { error: message });
		}

		// Полный .jsonl — источник правды для истории на диске: он содержит и
		// сообщения до компакции, которые RPC может не отдавать в get_messages_page.
		if (summary?.path) {
			const disk = readSessionMessages(summary.path);
			warnings = [...warnings, ...disk.warnings];
			const replacedRpc = messages.length > 0;
			const diskHasMore = disk.messages.length > messages.length;
			const diskHasCompaction = disk.compactions > 0 && disk.messages.length >= messages.length;
			if (disk.messages.length > 0 && (diskHasMore || diskHasCompaction)) {
				if (replacedRpc) {
					warnings.push(`history: disk has ${disk.messages.length} messages vs rpc ${messages.length}; using full .jsonl`);
				}
				messages = disk.messages;
				source = "disk";
				usedDisk = true;
				logger.log("warn", "session history loaded from disk", {
					path: summary.path,
					messages: messages.length,
					replacedRpc,
				});
			}
		}

		const earlySnapshot = await statePromise;
		if (failure && !usedDisk) {
			for (const warning of warnings) {
				watchdogLog.push("warn", `history: ${warning}`);
				logger.log("warn", "history", { warning });
			}
			const message = failure instanceof Error ? failure.message : String(failure);
			app.setNotice(`Session load failed: ${message}`);
			return;
		}

		// История могла грузиться секундами; берём контекст уже после неё,
		// а earlySnapshot оставляем запасным вариантом для занятого RPC.
		const snapshot = (await actions.getState().catch(() => undefined)) ?? earlySnapshot;

		for (const warning of warnings) {
			watchdogLog.push("warn", `history: ${warning}`);
			logger.log("warn", "history", { warning, source });
		}

		const mapped = snapshot ? sessionStateFromSnapshot(snapshot, summary?.cwd ?? backendCwd) : {};
		if (typeof mapped.planModeEnabled === "boolean") syncPlanModeFromBackend(mapped.planModeEnabled);
		const session = {
			...previousSession,
			...mapped,
			...(summary?.model ? { model: summary.model } : {}),
			cwd: mapped.cwd ?? summary?.cwd ?? backendCwd,
			...(summary ? {} : { contextUsed: 0 }),
		};
		const blocks = blocksFromHistory(messages, { contextWindow: session.contextWindow });
		state = collapseCompletedTurns({
			...initialState(),
			collapseLongTurns,
			toolDisplayVariant: state.toolDisplayVariant ?? configStore.config.toolDisplayVariant,
			session,
			blocks,
		});
		// Футер истории берёт контекст из usage последнего ответа, а инфобар —
		// из get_state. Синхронизируем их, иначе 525.8k и 526.0k расходятся.
		if (typeof session.contextUsed === "number") {
			state = syncLatestMetricsContext(state, session.contextUsed, session.contextWindow);
		}
		syncSearch();
		app.setState(state);
		app.scrollToEnd();
		trimHeap();
		const title = summary ? summary.title || summary.preview || summary.id.slice(0, 8) : "New session started";
		app.setNotice(usedDisk ? `Session: ${title} · history from disk` : `Session: ${title}`);
	}

	const searchBar = new SearchBar(renderer, theme.colors);
	const search = new SearchBarController(flattenTurnGroups(state.blocks), {
		onChange: (value) => {
			searchBar.setState(value);
			const current = search.search.current;
			if (value.open && current) revealBlock(current.blockId);
			app.requestRender();
		},
	});

	/** После загрузки большого JSONL освобождаем временные message-объекты. */
	function trimHeap(): void {
		const gc = (globalThis as { gc?: () => void }).gc;
		if (!gc) return;
		// Два прохода после возврата из loadSession: первый освобождает
		// разобранные message-объекты, второй — уже осиротевшие строки.
		setTimeout(() => {
			gc();
			gc();
		}, 0);
		setTimeout(gc, 250);
	}

	/** Поиск видит и шаги внутри свёрнутых групп. */
	function syncSearch(): void {
		search.setBlocks(flattenTurnGroups(state.blocks));
	}

	/** Прыжок к совпадению: развернуть группу хода, если матч внутри неё. */
	function revealBlock(blockId: string): void {
		const group = state.blocks.find(
			(block) => block.kind === "turnGroup" && block.steps.some((step) => step.id === blockId),
		);
		if (group?.kind === "turnGroup" && !group.expanded) {
			// Набор шагов для поиска не меняется: раскрытие группы не должно
			// сбрасывать текущее совпадение и курсор Enter/Shift+Enter.
			state = toggleTurnGroup(state, group.id);
			app.setState(state);
		}
		app.scrollToBlock(blockId);
	}

	const history = new PromptHistory({ path: join(dirname(configStore.path), "history.json") });
	let lastTurnStartedAt: number | undefined;
	let shellRunning = false;
	let streaming = false;
	let forwardingCommand = false;
	let forwardedCommandId: string | undefined;
	let earlyCommandResult: Extract<BackendEvent, { type: "command_result" }> | undefined;
	let compacting = false;
	let lastEsc = 0;
	/** Мгновенный сброс сглаженного буфера на abort/message_end/turn_end. */
	let flushTokenStream: (() => void) | undefined;
	let disposeTokenStream: (() => void) | undefined;

	// ── живая строка генерации ───────────────────────────────────────────────
	let generationActive = false;
	let generationStartedAt = 0;
	/** Счётчик stream-событий: watchdog guided-goal понимает, стартовал ли ход. */
	let streamActivitySeq = 0;
	let guidedStartSeq = 0;
	let generationTokens = 0;
	/** Текущий стримящийся блок (thinking/assistant): токены = round(chars/4), как в заголовке. */
	let generationChars = 0;
	let generationStreamKind: "thinking" | "assistant" | "tool" | undefined;
	let generationStreamId: string | undefined;
	let generationAction = "Thinking";
	let generationRetry: GenerationRetry | undefined;
	let shellOnly = false;
	let generationStalled = false;
	let stallSilenceMs = 0;
	let lastStalledSeconds = 0;
	const streamStall = new StreamStallWatchdog({
		warnMs: envDurationMs(["SHIGMA_STREAM_STALL_WARN_MS", "SHIGMA_STALL_WARN_MS"], 45_000),
		// Порог тишины = интервал между попытками `resume`; попытки не ограничены.
		abortMs: envDurationMs(
			[
				"SHIGMA_STREAM_STALL_ABORT_MS",
				"SHIGMA_STALL_ABORT_MS",
				"SHIGMA_STREAM_STALL_RETRY_MS",
				"SHIGMA_STALL_RETRY_MS",
			],
			90_000,
		),
	});
	/** `maxAttempts: 0` в Gen Bar означает неограниченные попытки. */
	const STALL_ATTEMPTS_UNLIMITED = 0;
	let stallRetryPending = false;
	let stallRetryLabel = false;
	let stallAttempts = 0;

	function isBusy(): boolean {
		return generationActive || streaming || shellRunning || compacting || forwardingCommand || loop.compacting;
	}

	updateTerminalTitle();
	const titleTimer = setInterval(updateTerminalTitle, 200);
	titleTimer.unref?.();
	cleanupTimers.add(titleTimer);

	/** Чистый LLM-стрим: без выполняющихся тулзов/wait/task и без auto-retry. */
	function isPureLlmStream(): boolean {
		if (!generationActive || compacting || shellRunning || forwardingCommand) return false;
		if (generationRetry && !stallRetryPending && !stallRetryLabel) return false;
		const preparing = generationAction.startsWith("Preparing ") || generationAction.startsWith("Composing ");
		if (
			generationAction !== "Thinking" &&
			generationAction !== "Generating" &&
			!preparing &&
			!((stallRetryPending || stallRetryLabel) && generationAction === "Retrying")
		) {
			return false;
		}
		if (state.subagents.some((agent) => agent.status === "running")) return false;
		for (const block of flattenTurnGroups(state.blocks)) {
			if (block.kind === "tool" && block.status === "pending" && !block.streaming) return false;
		}
		return true;
	}

	function beginGeneration(action = "Thinking"): void {
		titleDoneUntil = 0;
		generationActive = true;
		generationStartedAt = Date.now();
		generationTokens = 0;
		generationChars = 0;
		generationStreamKind = undefined;
		generationStreamId = undefined;
		generationAction = action;
		generationRetry = undefined;
		stallRetryPending = false;
		stallRetryLabel = false;
		stallAttempts = 0;
		shellOnly = action === "Running bash";
		generationStalled = false;
		stallSilenceMs = 0;
		lastStalledSeconds = 0;
		streamStall.reset(generationStartedAt);
		app.setGeneration({ action, startedAt: generationStartedAt, tokens: 0 });
	}

	function isStreamActivityEvent(event: BackendEvent): boolean {
		switch (event.type) {
			case "thinking_start":
			case "thinking_delta":
			case "thinking_end":
			case "assistant_start":
			case "assistant_text":
			case "assistant_end":
			case "stream_activity":
			case "tool_call":
			case "tool_call_stream":
			case "tool_result":
			case "shell_result":
			case "subagent_update":
			case "job_update":
			case "retry_start":
			case "retry_end":
			case "retry_fallback":
			case "turn_started":
			case "user_message":
				return true;
			default:
				return false;
		}
	}

	function updateGeneration(status?: GenerationStatus): void {
		if (!generationActive) {
			app.setGeneration(undefined);
			return;
		}
		if (status) generationAction = status.action;
		app.setGeneration({
			action: generationAction,
			startedAt: generationStartedAt,
			tokens: generationTokens,
			retry: generationRetry,
			...(generationStalled ? { stalledMs: stallSilenceMs } : {}),
		});
	}

	function composingGenerationAction(name: string, rawArgs: string): string {
		const preview = parseComposingTool(name, rawArgs);
		if (configStore.config.toolDisplayVariant === 4) {
			return `Composing ${preview.label}${preview.meta ? ` (${preview.meta})` : ""}`;
		}
		return `Preparing ${name.trim() || "tool"}`;
	}

	function endGeneration(): void {
		if (generationActive && generationStartedAt > 0) {
			titleDoneElapsedSeconds = Math.max(0, Math.floor((Date.now() - generationStartedAt) / 1000));
			titleDoneUntil = Date.now() + 1200;
		}
		generationActive = false;
		generationTokens = 0;
		generationChars = 0;
		generationStreamKind = undefined;
		generationStreamId = undefined;
		generationRetry = undefined;
		stallRetryPending = false;
		stallRetryLabel = false;
		stallAttempts = 0;
		shellOnly = false;
		generationStalled = false;
		stallSilenceMs = 0;
		lastStalledSeconds = 0;
		streamStall.reset();
		app.setGeneration(undefined);
	}

	/** Завершить forwarded slash-команду (локальную или aborted). */
	function finishForwarded(result: { agentInvoked?: boolean; status?: string; error?: string }): void {
		forwardingCommand = false;
		forwardedCommandId = undefined;
		earlyCommandResult = undefined;
		if (result.error) app.setNotice(`Command failed: ${result.error}`);
		if (result.agentInvoked === false || result.status === "aborted") {
			streaming = false;
			endGeneration();
		}
	}

	/** Выход только по /quit, /exit или Ctrl+C: гасим backend и терминал. */
	function quitApp(): void {
		shutdown(0);
	}

	/** Прервать активный ход и дождаться, пока isBusy() сбросится. */
	async function abortGeneration(): Promise<void> {
		if (!isBusy()) return;
		cancelWork();
		const deadline = Date.now() + 3_000;
		while (isBusy() && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	}

	function cancelWork(): void {
		lastEsc = 0;
		guidedStartSeq += 1;
		app.cancelTransientAnimations();
		// Отмена активного /loop ставит цикл на паузу, а не выключает его.
		const loopWasActive = loop.status === "running" || loop.status === "armed";
		if (loopWasActive) {
			abortLoopCondition();
			loopCompactionSeq += 1;
			finishPendingLoopCompaction();
			loopAdvancing = false;
			setLoop(pauseLoop(loop), { epoch: true });
		}
		const cancelNotice = (text: string): void => app.setNotice(loopWasActive ? "Loop paused" : text);
		// Forwarded slash-command мог оставить флаг навсегда: после abort
		// isBusy() обязан сброситься, иначе смена сессии залочена.
		forwardingCommand = false;
		forwardedCommandId = undefined;
		earlyCommandResult = undefined;
		flushTokenStream?.();
		streamStall.reset();
		logger.log("turn", "abort requested", { compacting, shellRunning, streaming });
		if (compacting) {
			// omp выполняет RPC `compact` на серийной очереди: abort доходит
			// после компакции и не прерывает её. Не показываем ложный
			// «Cancelled» — ждём compaction_end; mock пришлёт его синхронно.
			backend.abort();
			if (compacting) {
				generationAction = "Cancelling compaction";
				updateGeneration();
				cancelNotice("Cancelling compaction…");
			}
			return;
		}
		endGeneration();
		// Abort не гарантирует thinking_end от omp: закрываем открытые блоки
		// сами, иначе тикер Thinking продолжает идти после остановки.
		state = finishOpenBlocks(state, Date.now());
		syncSearch();
		app.setState(state);
		if (shellRunning) {
			backend.abortShell?.();
			shellRunning = false;
			cancelNotice("Cancelled");
			return;
		}
		void backend
			.restoreQueue?.()
			.then((restored) => {
				const text = restored ? [...restored.steering, ...restored.followUp][0] : undefined;
				if (text) app.setInput(text);
			})
			.catch((error: unknown) => watchdogLog.push("error", `restore queue: ${error instanceof Error ? error.message : String(error)}`));
		backend.abort();
		streaming = false;
		shellOnly = false;
		cancelNotice("Cancelled");
	}

	/** Авто-перегенерация после зависшего LLM-стрима (omp `resume`).
	 * Попытки бесконечны: ход завершает только пользователь (Shift+Esc/Ctrl+C). */
	function retryStalledStream(silenceMs: number): void {
		const seconds = Math.max(1, Math.round(silenceMs / 1000));
		stallAttempts += 1;
		stallRetryPending = true;
		stallRetryLabel = true;
		generationStalled = false;
		stallSilenceMs = 0;
		lastStalledSeconds = 0;
		flushTokenStream?.();
		logger.log("turn", "stream_stall_retry", {
			silenceMs,
			seconds,
			attempt: stallAttempts,
		});
		generationRetry = {
			attempt: stallAttempts,
			maxAttempts: STALL_ATTEMPTS_UNLIMITED,
			errorMessage: "stream stalled",
			startedAt: Date.now(),
		};
		generationAction = "Retrying";
		streamStall.reset();
		updateGeneration();
		app.setNotice(`Regenerating response after stall (attempt ${stallAttempts})`);
		if (!backend.resume) {
			stallRetryPending = false;
			watchdogLog.push("warn", "stream stall retry: backend.resume unavailable");
			return;
		}
		void backend.resume().catch((error: unknown) => {
			// После abort пользователя generationActive уже false — не трогаем UI.
			if (!generationActive) return;
			stallRetryPending = false;
			// Оставляем Retrying-статус; watchdog повторит `resume` через
			// интервал тишины, не завершая ход ошибкой.
			generationRetry = {
				attempt: stallAttempts,
				maxAttempts: STALL_ATTEMPTS_UNLIMITED,
				errorMessage: "stream stalled",
				startedAt: Date.now(),
			};
			generationAction = "Retrying";
			watchdogLog.push("error", `stream stall retry: ${error instanceof Error ? error.message : String(error)}`);
			updateGeneration();
		});
	}

	/** Ctrl+C по матрице resilience: copy → abort → clear input → exit. */
	function handleCtrlC(): void {
		const transcriptSelection = app.hasSelection() ? app.selectedText() : "";
		const promptSelection = transcriptSelection ? "" : app.selectedPromptText();
		performCtrlC(
			{
				selectionText: transcriptSelection || promptSelection,
				isStreaming: streaming || shellRunning || compacting,
				inputText: app.getInput(),
			},
			{
				copy: (text) => copyText(text, { env: process.env }),
				clearSelection: () => {
					if (transcriptSelection) app.clearSelection();
					if (promptSelection) app.clearPromptSelection();
				},
				abort: () => cancelWork(),
				clearInput: () => app.setInput(""),
				exit: () => quitApp(),
				status: (text) => app.setNotice(text),
			},
		);
	}

	async function submit(
		raw: string,
		behavior: "followUp" | "steer" = "followUp",
		images: readonly PromptImage[] = [],
	): Promise<void> {
		const parsed = parseInput(raw);
		if (parsed.kind === "command") {
			await commandFrom(parsed.name, parsed.argument);
			history.add(raw);
			return;
		}
		if (parsed.kind === "bash") {
			if (!parsed.command) return;
			shellRunning = true;
			logger.log("turn", "turn_start", { kind: "bash", chars: parsed.command.length });
			beginGeneration("Running bash");
			if (backend.shell) backend.shell(parsed.command, { excludeFromContext: parsed.excludeFromContext });
			history.add(raw);
			return;
		}
		if (!parsed.text && images.length === 0) return;
		history.add(parsed.text || `[${images.length} image${images.length === 1 ? "" : "s"}]`);
		sendUserText(parsed.text, behavior, images);
		if (pendingImages.length > 0) {
			pendingImages = [];
			app.setAttachments([]);
		}
	}

	/** Начать новый ход с готовым prompt (обычным или loop-итерацией). */
	function sendPromptNow(text: string, images: readonly PromptImage[] = []): void {
		lastTurnStartedAt = Date.now();
		streaming = true;
		// Новый ход: старые running-агенты/джобы не должны висеть в инспекторе.
		state = { ...state, subagents: [], jobs: [] };
		logger.log("turn", "turn_start", { kind: "prompt", chars: text.length, images: images.length });
		beginGeneration("Thinking");
		backend.sendPrompt(text, images);
	}

	/** Отправить пользовательский текст (не slash-команду) с учётом очереди/steer. */
	function sendUserText(
		text: string,
		behavior: "followUp" | "steer" = "followUp",
		images: readonly PromptImage[] = [],
	): void {
		const busy =
			streaming || generationActive || state.followUp.length > 0 || state.steering.length > 0 || isBusy();
		// Armed loop: следующий обычный пользовательский промпт становится loop prompt.
		if (loop.status === "armed" && !busy) {
			setLoop(withLoopPrompt(loop, text), { epoch: true });
			startLoopIteration(images);
			return;
		}
		if (busy) {
			// При активном loop ввод во время хода уходит как steer один раз,
			// а не в follow-up очередь и не новой loop-итерацией.
			if (shouldSteerLoopMessage(loop)) behavior = "steer";
			// Не начинаем новый ход: Enter — follow-up, Alt+Enter — steer.
			logger.log("turn", behavior === "steer" ? "turn_steered" : "turn_queued", { chars: text.length, images: images.length });
			if (behavior === "steer" && backend.steerPrompt) backend.steerPrompt(text, images);
			else backend.queuePrompt(text, images);
			return;
		}
		sendPromptNow(text, images);
	}

	async function convertQueuedToSteer(text: string): Promise<void> {
		try {
			const result = await actions.request<{ removed?: boolean }>({
				type: "remove_queued_message",
				message: text,
				queue: "followUp",
			});
				if (result?.removed === false) return;
			if (backend.steerPrompt) backend.steerPrompt(text);
			else backend.queuePrompt(text);
		} catch (error: unknown) {
			app.setNotice(`Steer: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	async function removeQueued(kind: "steering" | "followUp", text: string): Promise<boolean> {
		try {
			const result = await actions.request<{ removed?: boolean }>({ type: "remove_queued_message", message: text, queue: kind });
			if (result?.removed === false) {
				app.setNotice("Queue: message already delivered");
				return false;
			}
			return true;
		} catch (error: unknown) {
			const message = error instanceof Error ? error.message : String(error);
			app.setNotice(`Queue: ${message}`);
			return false;
		}
	}

	async function editQueued(kind: "steering" | "followUp", text: string): Promise<void> {
		if (!(await removeQueued(kind, text))) return;
		app.setInput(text, { cursor: "end" });
		app.setNotice("Queue: edit and press Enter");
	}

	async function dropQueued(kind: "steering" | "followUp", text: string): Promise<void> {
		if (await removeQueued(kind, text)) app.setNotice("Removed from queue");
	}

	async function promoteQueued(text: string): Promise<void> {
		try {
			const result = await actions.request<{ promoted?: boolean }>({ type: "promote_queued_message", message: text });
			if (result?.promoted === false) {
				app.setNotice("Queue: message already delivered");
				return;
			}
			app.setNotice("Queue: promoted to steer");
		} catch (error: unknown) {
			app.setNotice(`Queue: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	async function applyThinkingLevel(level: ConfiguredThinkingLevel | string): Promise<void> {
		try {
			await actions.setThinkingLevel(level as ConfiguredThinkingLevel);
			state = { ...state, session: { ...state.session, thinkingLevel: String(level) } };
			app.setState(state);
			app.setNotice(`thinking: ${level}`);
		} catch (error) {
			app.setNotice(`thinking: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	function applyThemeName(name: string): void {
		if (!registry.has(name)) return;
		configStore.set({ theme: name });
		themeName = name;
		theme = registry.get(name);
		app.setTheme(theme);
		renderer.setBackgroundColor?.(theme.colors.bg);
		management.setTheme(theme.colors);
		app.setNotice(`Theme: ${name}`);
	}

	let themePicker: ThemePickerModal | undefined;
	const openThemePicker = (): void => {
		app.dismissAutocomplete();
		themePicker?.close();
		const choices: ThemeChoice[] = registry.names.map((id) => {
			const value = registry.get(id);
			return { id, name: value.name, accent: value.colors.accent, success: value.colors.success, inlineCode: value.colors.inlineCode };
		});
		themePicker = new ThemePickerModal(renderer, theme.colors, {
			themes: choices,
			current: themeName,
			onSelect: (choice) => applyThemeName(choice.id),
			onClose: () => {
				themePicker = undefined;
				syncAfterSheetClose();
				app.requestRender();
			},
		});
		app.attachOverlay(themePicker.root);
	};

	let thinkingPicker: ThinkingPickerModal | undefined;
	const openThinkingPicker = async (): Promise<void> => {
		app.dismissAutocomplete();
		try {
			const levels = await loadThinkingLevels(actions);
			thinkingPicker?.close();
			thinkingPicker = new ThinkingPickerModal(renderer, theme.colors, {
				levels,
				current: state.session.thinkingLevel,
				onSelect: (level) => void applyThinkingLevel(level),
				onClose: () => {
					thinkingPicker = undefined;
					syncAfterSheetClose();
					app.requestRender();
				},
			});
			app.attachOverlay(thinkingPicker.root);
			app.setNotice("");
		} catch (error) {
			// loadThinkingLevels не бросает, но оставляем безопасный путь.
			thinkingPicker = new ThinkingPickerModal(renderer, theme.colors, {
				levels: THINKING_FALLBACK_LEVELS,
				current: state.session.thinkingLevel,
				onSelect: (level) => void applyThinkingLevel(level),
				onClose: () => {
					thinkingPicker = undefined;
					syncAfterSheetClose();
					app.requestRender();
				},
			});
			app.attachOverlay(thinkingPicker.root);
			app.setNotice(error instanceof Error ? error.message : String(error));
		}
	};

	/** Состояние plan mode пришло из omp (нативный get_state): не трогаем config. */
	function syncPlanModeFromBackend(enabled: boolean): void {
		if (enabled === planMode) return;
		planMode = enabled;
		app.setPlanMode(enabled);
	}

	async function refreshBackendState(): Promise<void> {
		try {
			const snapshot = await actions.getState();
			const mapped = sessionStateFromSnapshot(snapshot, state.session.cwd ?? backendCwd);
			if (typeof mapped.planModeEnabled === "boolean") syncPlanModeFromBackend(mapped.planModeEnabled);
			state = { ...state, session: { ...state.session, ...mapped } };
			if (typeof state.session.contextUsed === "number") {
				state = syncLatestMetricsContext(state, state.session.contextUsed, state.session.contextWindow);
			}
			app.setState(state);
		} catch {
			// состояние недоступно — оставляем прежнее
		}
	}

	function setLoop(next: LoopState, options: { epoch?: boolean } = {}): void {
		loop = next;
		if (options.epoch) loopEpoch += 1;
		app.setLoopState(loopIndicator(loop));
	}

	function abortLoopCondition(): void {
		loopConditionSeq += 1;
		if (!loopConditionChild) return;
		try {
			loopConditionChild.kill();
		} catch {
			// процесс условия уже завершился
		}
		loopConditionChild = undefined;
	}

	function finishPendingLoopCompaction(): void {
		const pending = pendingLoopCompaction;
		pendingLoopCompaction = undefined;
		pending?.finish();
	}

	/** Выполнить shell-условие `/loop` в cwd сессии; коды выхода трактует evaluateLoopCondition. */
	function runLoopCondition(condition: LoopCondition): Promise<LoopConditionExit> {
		return new Promise((resolve) => {
			const token = ++loopConditionSeq;
			let settled = false;
			const finish = (exit: LoopConditionExit): void => {
				if (settled) return;
				settled = true;
				if (token === loopConditionSeq) loopConditionChild = undefined;
				resolve(exit);
			};
			let child: ChildProcess;
			try {
				child = spawn("bash", ["-c", condition.command], {
					cwd: state.session.cwd ?? backendCwd,
					stdio: "ignore",
					env: process.env,
				});
			} catch (error) {
				finish({ exitCode: null, error: error instanceof Error ? error.message : String(error) });
				return;
			}
			loopConditionChild = child;
			child.once("error", (error) => finish({ exitCode: null, error: error.message }));
			child.once("close", (code, signal) => finish({ exitCode: code, signal }));
		});
	}

	/** Тихий авто-выход из plan mode при переключении на vibe/precise. */
	async function disablePlanForSwitch(): Promise<void> {
		if (!planMode) return;
		if (backend.setPlanMode) {
			try {
				await backend.setPlanMode(false);
			} catch (error) {
				watchdogLog.push("error", `plan mode auto-disable: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		planMode = false;
		app.setPlanMode(false);
		configStore.set({ permissionMode: "default" });
	}

	async function disableVibeForSwitch(): Promise<void> {
		if (!vibeMode) return;
		if (backend.setVibeMode) {
			try {
				await backend.setVibeMode(false);
			} catch (error) {
				watchdogLog.push("error", `vibe mode auto-disable: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		vibeMode = false;
		app.setVibeMode(false);
	}

	async function disablePreciseForSwitch(): Promise<void> {
		if (!preciseMode) return;
		if (backend.setPreciseMode) {
			try {
				await backend.setPreciseMode(false);
			} catch (error) {
				watchdogLog.push("error", `precise mode auto-disable: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		preciseMode = false;
		app.setPreciseMode(false);
	}

	async function setPlanMode(enabled: boolean): Promise<boolean> {
		if (enabled) {
			await disableVibeForSwitch();
			await disablePreciseForSwitch();
		}
		if (enabled === planMode) return true;
		if (backend.setPlanMode) {
			try {
				await backend.setPlanMode(enabled);
			} catch (error) {
				app.setNotice(`Plan mode failed: ${error instanceof Error ? error.message : String(error)}`);
				return false;
			}
		}
		planMode = enabled;
		app.setPlanMode(planMode);
		configStore.set({ permissionMode: planMode ? "plan mode" : "default" });
		app.setNotice(planMode ? "Plan mode enabled" : "Plan mode disabled");
		return true;
	}

	async function togglePlanMode(argument = ""): Promise<void> {
		const raw = argument.trim();
		const verb = raw.toLowerCase();
		// `/plan <task>` включает plan mode и сразу отправляет задачу, как в omp.
		if (raw && verb !== "on" && verb !== "off") {
			if (!(await setPlanMode(true))) return;
			sendUserText(raw);
			return;
		}
		await setPlanMode(verb === "on" ? true : verb === "off" ? false : !planMode);
	}

	/** Сессия сменилась: vibe/precise принадлежат одному транскрипту. */
	function resetVibeModeForSession(): void {
		if (!vibeMode) return;
		vibeMode = false;
		app.setVibeMode(false);
		void backend.setVibeMode?.(false).catch((error: unknown) => {
			watchdogLog.push("error", `vibe mode reset: ${error instanceof Error ? error.message : String(error)}`);
		});
	}

	function resetPreciseModeForSession(): void {
		if (!preciseMode) return;
		preciseMode = false;
		app.setPreciseMode(false);
		void backend.setPreciseMode?.(false).catch((error: unknown) => {
			watchdogLog.push("error", `precise mode reset: ${error instanceof Error ? error.message : String(error)}`);
		});
	}

	function resetLoopForSession(): void {
		abortLoopCondition();
		loopCompactionSeq += 1;
		finishPendingLoopCompaction();
		loopAdvancing = false;
		loopEpoch += 1;
		loop = initialLoopState();
		app.setLoopState(undefined);
	}

	function resetSessionModes(): void {
		resetVibeModeForSession();
		resetPreciseModeForSession();
		resetLoopForSession();
	}

	function hasActiveGoal(): boolean {
		const goal = state.session.goal;
		if (!goal) return false;
		const status = goal.status ?? goal.state;
		return goal.enabled === true || status === "active" || status === "paused" || status === "budget-limited";
	}

	async function setVibeMode(enabled: boolean): Promise<boolean> {
		if (enabled && hasActiveGoal()) {
			app.setNotice("Exit goal mode first.");
			return false;
		}
		if (enabled) {
			await disablePlanForSwitch();
			await disablePreciseForSwitch();
		}
		if (enabled === vibeMode) return true;
		if (backend.setVibeMode) {
			try {
				await backend.setVibeMode(enabled);
			} catch (error) {
				app.setNotice(`Vibe mode failed: ${error instanceof Error ? error.message : String(error)}`);
				return false;
			}
		}
		vibeMode = enabled;
		app.setVibeMode(vibeMode);
		app.setNotice(vibeMode ? "Vibe mode enabled" : "Vibe mode disabled");
		return true;
	}

	async function toggleVibeMode(argument = ""): Promise<void> {
		const raw = argument.trim();
		const verb = raw.toLowerCase();
		// `/vibe <task>` включает режим и сразу отправляет задачу директору.
		if (raw && verb !== "on" && verb !== "off") {
			if (!(await setVibeMode(true))) return;
			sendUserText(raw);
			return;
		}
		await setVibeMode(verb === "on" ? true : verb === "off" ? false : !vibeMode);
	}

	async function setPreciseMode(enabled: boolean): Promise<boolean> {
		if (enabled && hasActiveGoal()) {
			app.setNotice("Exit goal mode first.");
			return false;
		}
		if (enabled) {
			await disablePlanForSwitch();
			await disableVibeForSwitch();
		}
		if (enabled === preciseMode) return true;
		if (backend.setPreciseMode) {
			try {
				await backend.setPreciseMode(enabled);
			} catch (error) {
				app.setNotice(`Precise mode failed: ${error instanceof Error ? error.message : String(error)}`);
				return false;
			}
		}
		preciseMode = enabled;
		app.setPreciseMode(preciseMode);
		app.setNotice(preciseMode ? "Precise mode enabled" : "Precise mode disabled");
		return true;
	}

	async function togglePreciseMode(argument = ""): Promise<void> {
		const raw = argument.trim();
		const verb = raw.toLowerCase();
		// `/precise <task>` включает режим и сразу отправляет задачу.
		if (raw && verb !== "on" && verb !== "off") {
			if (!(await setPreciseMode(true))) return;
			sendUserText(raw);
			return;
		}
		await setPreciseMode(verb === "on" ? true : verb === "off" ? false : !preciseMode);
	}

	function disableActiveLoop(message?: string): void {
		abortLoopCondition();
		loopCompactionSeq += 1;
		finishPendingLoopCompaction();
		loopAdvancing = false;
		setLoop(disableLoop(loop), { epoch: true });
		if (message) app.setNotice(message);
	}

	function startLoopIteration(images: readonly PromptImage[] = []): void {
		if (loop.status !== "running" || !loop.prompt) return;
		if (isBusy()) {
			setLoop({ ...loop, inFlight: true }, { epoch: false });
			return;
		}
		const next = beginLoopIteration(loop, Date.now());
		setLoop(next, { epoch: false });
		sendPromptNow(next.prompt, images);
	}

	/** `/compact` между итерациями: ждём compaction_end (включая skipped/no-op), но не зависаем. */
	async function runLoopCompactionBetweenIterations(): Promise<boolean> {
		const token = ++loopCompactionSeq;
		const epoch = loopEpoch;
		setLoop({ ...loop, compacting: true }, { epoch: false });
		const done = new Promise<void>((resolve) => {
			let finished = false;
			let fallback: ReturnType<typeof setTimeout> | undefined;
			const finish = (): void => {
				if (finished) return;
				finished = true;
				if (fallback) clearTimeout(fallback);
				if (pendingLoopCompaction?.token === token) pendingLoopCompaction = undefined;
				resolve();
			};
			pendingLoopCompaction = { token, finish };
			const fallbackMs = backend.name === "mock" && !process.env.SHIGMA_MOCK_COMPACT ? 0 : 800;
			fallback = setTimeout(finish, fallbackMs);
			fallback.unref?.();
		});
		try {
			await actions.compact();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (isCompactionNoOpMessage(message)) app.setNotice("Nothing to compact");
			else if (!/compaction cancelled|cancelled/i.test(message)) app.setNotice(`Compact failed: ${message}`);
		}
		await done;
		if (token !== loopCompactionSeq || epoch !== loopEpoch) return false;
		if (loop.status !== "running" || !loop.compacting) return false;
		if (compacting) {
			compacting = false;
			endGeneration();
		}
		setLoop({ ...loop, compacting: false }, { epoch: false });
		return true;
	}

	async function advanceLoopAfterTurn(): Promise<void> {
		if (loopAdvancing) return;
		if (loop.status !== "running" || loop.inFlight || loop.compacting) return;
		loopAdvancing = true;
		const epoch = loopEpoch;
		try {
			const limit = evaluateLoopLimit(loop, Date.now());
			if (limit.reached) {
				disableActiveLoop(
					limit.reason === "count"
						? "Loop limit reached. Loop mode disabled."
						: "Loop time limit reached. Loop mode disabled.",
				);
				return;
			}
			const condition = loop.condition;
			if (condition) {
				const exit = await runLoopCondition(condition);
				if (epoch !== loopEpoch || loop.status !== "running" || loop.inFlight || loop.compacting) return;
				const verdict = evaluateLoopCondition(condition.kind, exit);
				if (verdict.action !== "continue") {
					disableActiveLoop(loopConditionNotice(condition.kind, condition.command, verdict));
					return;
				}
			}
			if (epoch !== loopEpoch || loop.status !== "running" || loop.inFlight || loop.compacting) return;
			if (loop.compactBetween) {
				const completed = await runLoopCompactionBetweenIterations();
				if (!completed) return;
				if (epoch !== loopEpoch || loop.status !== "running" || loop.inFlight || loop.compacting) return;
				const afterLimit = evaluateLoopLimit(loop, Date.now());
				if (afterLimit.reached) {
					disableActiveLoop(
						afterLimit.reason === "count"
							? "Loop limit reached. Loop mode disabled."
							: "Loop time limit reached. Loop mode disabled.",
					);
					return;
				}
				startLoopIteration();
				return;
			}
			startLoopIteration();
		} finally {
			loopAdvancing = false;
		}
	}

	/** Завершённый ход (turn_metrics/session_settled): проверить лимит/условие и повторить prompt. */
	function maybeCompleteLoopTurn(): void {
		if (loop.status !== "running" || !loop.inFlight || loop.compacting) return;
		if (stallRetryPending || generationRetry || compacting || forwardingCommand) return;
		if (streaming || generationActive || shellRunning) return;
		setLoop(finishLoopIteration(loop), { epoch: false });
		void advanceLoopAfterTurn().catch((error: unknown) => {
			watchdogLog.push("error", `loop: ${error instanceof Error ? error.message : String(error)}`);
		});
	}

	async function handleLoopCommand(argument: string): Promise<void> {
		const parsed = parseLoopCommand(argument);
		if (parsed.kind === "error") {
			app.setNotice(parsed.message);
			return;
		}
		if (parsed.kind === "off") {
			if (loop.status === "off") {
				app.setNotice("Loop mode is not active");
				return;
			}
			disableActiveLoop("Loop mode disabled");
			return;
		}
		if (parsed.kind === "compact") {
			const next = toggleLoopCompact(loop);
			setLoop(next, { epoch: false });
			app.setNotice(`Loop compaction between iterations: ${next.compactBetween ? "on" : "off"}`);
			return;
		}
		if (parsed.kind === "reset") {
			if (loop.status === "off") {
				app.setNotice("Loop mode is not active");
				return;
			}
			abortLoopCondition();
			const reset = resetLoopCounter(loop, Date.now());
			setLoop(reset, { epoch: true });
			app.setNotice("Loop counter reset");
			if (reset.status === "running" && reset.prompt && !reset.inFlight && !isBusy()) startLoopIteration();
			return;
		}
		if (parsed.kind === "resume") {
			if (loop.status === "off") {
				app.setNotice("Loop mode is not active");
				return;
			}
			if (loop.status !== "paused") {
				app.setNotice("Loop is not paused");
				return;
			}
			const resumed = resumeLoop(loop);
			setLoop(resumed, { epoch: true });
			app.setNotice("Loop resumed");
			if (!resumed.prompt) return;
			if (isBusy()) {
				setLoop({ ...resumed, inFlight: true }, { epoch: false });
				return;
			}
			startLoopIteration();
			return;
		}
		abortLoopCondition();
		const next = applyLoopSpec(loop, parsed.spec, Date.now());
		if (!parsed.spec.prompt) {
			setLoop(next, { epoch: true });
			app.setNotice("Loop mode enabled; send a prompt to start the loop");
			return;
		}
		if (isBusy()) {
			// Prompt заменён; текущий ход не трогаем, новая итерация пойдёт после него.
			setLoop({ ...next, status: "running", inFlight: true }, { epoch: true });
			app.setNotice("Loop prompt updated; will run after the current turn");
			return;
		}
		setLoop(next, { epoch: true });
		startLoopIteration();
		app.setNotice("Loop mode enabled");
	}

	async function commandFrom(name: string, argument: string): Promise<void> {
		switch (name) {
			case "quit":
			case "exit":
			case "q":
				shutdown(0);
				return;
			case "help":
				app.setNotice(COMMAND_HELP);
				return;
			case "clear": {
				// Чистим ленту и контекст, но сохраняем модель/сессию/инфобар.
				app.cancelTransientAnimations();
				try {
					const previous = state.session;
					const collapseLongTurns = state.collapseLongTurns;
					const toolDisplayVariant = state.toolDisplayVariant ?? configStore.config.toolDisplayVariant;
					const result = await actions.clearContext();
					resetSessionModes();
					state = { ...initialState(), collapseLongTurns, toolDisplayVariant, session: { ...previous } };
					syncSearch();
					app.setState(state);
					try {
						const snapshot = await actions.getState();
						state = { ...state, session: { ...state.session, ...sessionStateFromSnapshot(snapshot, backendCwd) } };
						app.setState(state);
					} catch {
						// состояние недоступно — оставляем прежнюю модель
					}
					app.setNotice(`Context cleared (${result.droppedCount ?? 0} messages)`);
				} catch (error) {
					app.setNotice(`Clear failed: ${error instanceof Error ? error.message : String(error)}`);
				}
				return;
			}
			case "name": {
				const next = argument.trim();
				if (!next) {
					app.setNotice("Usage: /name <session title>");
					return;
				}
				try {
					await actions.setSessionName(next);
					app.setNotice(`Session renamed: ${next}`);
				} catch (error) {
					app.setNotice(`Rename failed: ${error instanceof Error ? error.message : String(error)}`);
				}
				return;
			}
			case "image":
			case "attach": {
				const raw = argument.trim();
				if (!raw) {
					const list = pendingImages.length
						? `Attached: ${pendingImages.map((image, index) => `${index + 1}. ${image.name ?? "image"}`).join(", ")}`
						: "No images attached";
					app.setNotice(`${list} · usage: /image <path...> | /image clear`);
					return;
				}
				const verb = raw.toLowerCase();
				if (verb === "clear" || verb === "none") {
					clearPendingImages();
					return;
				}
				if (verb === "remove" || verb === "rm" || verb === "undo") {
					if (!removePendingImage(pendingImages.length - 1)) app.setNotice("No images attached");
					return;
				}
				const paths = splitPathArgs(raw);
				if (paths.length === 0) {
					app.setNotice("Usage: /image <path...> | /image clear");
					return;
				}
				attachImageFiles(paths);
				return;
			}
			case "theme": {
				const next = argument.trim();
				if (!next) {
					setTimeout(openThemePicker, 0);
					return;
				}
				if (!registry.has(next)) {
					app.setNotice(`Unknown theme ${next}`);
					return;
				}
				applyThemeName(next);
				return;
			}
			case "title": {
				const raw = argument.trim();
				const currentPreset = configStore.config.terminalTitlePreset;
				const currentSpeed = configStore.config.terminalTitleSpeed;
				if (!raw) {
					app.setNotice(
						`Title: ${terminalTitlePresetLabel(currentPreset)} · ${formatTerminalTitleSpeed(currentSpeed)} · usage: /title <1-6|id> [speed]`,
					);
					return;
				}
				const [presetArg, speedArg] = raw.split(/\s+/);
				const preset = findTerminalTitlePreset(presetArg);
				if (!preset) {
					app.setNotice(`Unknown title preset ${presetArg}. Use 1-6 or omp|sparkle|wave|pulse|telemetry|geo`);
					return;
				}
				let speed = currentSpeed;
				if (speedArg !== undefined) {
					const parsed = Number(speedArg.replace(/x$/i, ""));
					if (!Number.isFinite(parsed)) {
						app.setNotice("Usage: /title <1-6|id> [speed]");
						return;
					}
					speed = normalizeTerminalTitleSpeed(parsed);
				}
				settings.set({ terminalTitlePreset: normalizeTerminalTitlePreset(preset.id), terminalTitleSpeed: speed });
				app.setNotice(`Title preset: ${terminalTitlePresetLabel(preset.id)} · ${formatTerminalTitleSpeed(speed)}`);
				return;
			}
			case "copy": {
				const text = [...state.blocks]
					.reverse()
					.find((block) => block.kind === "assistant" && block.text.trim().length > 0);
				if (!text || text.kind !== "assistant") {
					app.setNotice("Nothing to copy");
					return;
				}
				const result = copyText(text.text, { env: process.env });
				app.setNotice(result.status);
				return;
			}
			case "plan":
				await togglePlanMode(argument);
				return;
			case "vibe":
				await toggleVibeMode(argument);
				return;
			case "precise":
				await togglePreciseMode(argument);
				return;
			case "loop":
				await handleLoopCommand(argument);
				return;
			case "guided-goal": {
				if (planMode) {
					app.setNotice("Exit plan mode first.");
					return;
				}
				if (vibeMode) {
					app.setNotice("Exit vibe mode first.");
					return;
				}
				if (preciseMode) {
					app.setNotice("Exit precise mode first.");
					return;
				}
				const goal = state.session.goal;
				const goalStatus = goal?.status ?? goal?.state;
				if (
					goal &&
					(goal.enabled === true ||
						goalStatus === "active" ||
						goalStatus === "budget-limited")
				) {
					app.setNotice(
						"Goal mode is already active. Use /goal to manage it, or /goal drop to start over.",
					);
					return;
				}
				if (goal && goal.enabled !== true && goalStatus === "paused") {
					app.setNotice(
						"Resume the current goal first, or drop it before setting a new objective.",
					);
					return;
				}
				if (isBusy()) {
					app.setNotice(`Wait for the current response or press ${cancelKeyLabel()} to cancel`);
					return;
				}
				const initial = argument.trim();
				streaming = true;
				lastTurnStartedAt = Date.now();
				beginGeneration("Guided goal interview");
				const activityBefore = streamActivitySeq;
				const seq = ++guidedStartSeq;
				try {
					if (!backend.startGuidedGoal) throw new Error("Guided goal is not supported by this backend");
					await backend.startGuidedGoal(initial);
					if (seq !== guidedStartSeq) return;
					app.setNotice("Guided goal interview started.");
					const timer = setTimeout(() => {
						if (seq !== guidedStartSeq) return;
						if (streamActivitySeq !== activityBefore) return;
						if (!generationActive || generationAction !== "Guided goal interview") return;
						streaming = false;
						endGeneration();
					}, 3_000);
					timer.unref?.();
					cleanupTimers.add(timer);
				} catch (error) {
					if (seq === guidedStartSeq) {
						streaming = false;
						endGeneration();
						app.setNotice(error instanceof Error ? error.message : String(error));
					}
				}
				return;
			}
			case "fresh": {
				if (isBusy()) {
					app.setNotice(`Wait for the current response or press ${cancelKeyLabel()} to cancel`);
					return;
				}
				if (backend.name === "mock") {
					app.setNotice("Fresh provider session started (0 provider states pruned)");
					return;
				}
				await forwardSlashCommand(name, "/fresh");
				return;
			}
			case "model":
			case "models":
				// Открываем в следующем тике: внутри обработчика клавиши сцена
				// ещё занята, и новые yoga-узлы порой освобождаются.
				setTimeout(openModelPicker, 0);
				return;
			case "find":
				search.open();
				return;
			case "logs":
				openLogs();
				return;
			case "prompts":
			case "rewind":
				if (isBusy()) {
					app.setNotice(`Wait for the current response or press ${cancelKeyLabel()} to cancel`);
					return;
				}
				app.openPrompts(state.blocks);
				return;
			case "thinking":
			case "effort": {
				const raw = argument.trim();
				if (!raw) {
					setTimeout(() => void openThinkingPicker(), 0);
					return;
				}
				const levels = await loadThinkingLevels(actions);
				const checked = validateThinkingLevel(raw, levels);
				if (!checked.ok) {
					app.setNotice(checked.message);
					return;
				}
				await applyThinkingLevel(checked.level);
				return;
			}
			case "sessions":
			case "resume":
			case "tree":
			case "goal":
			case "btw":
			case "mcp":
			case "agents":
			case "subagents":
			case "skills":
			case "settings":
			case "switch":
			case "fork":
			case "handoff":
			case "export":
				// Модалки и RPC-команды модуля управления (sessions/tree/MCP/settings,
				// fork/handoff/export). Возвращает false, если команда не его.
				if (await management.handleSlashCommand(name, argument)) {
					if (name === "fork") resetSessionModes();
					return;
				}
				app.setNotice(`/${name}: not supported`);
				return;
			case "new": {
				// Смена сессии всегда безопасна: сначала abort и сброс таймеров.
				app.cancelTransientAnimations();
				await abortGeneration();
				if (isBusy()) {
					app.setNotice(`Current turn did not stop; press ${cancelKeyLabel()} and retry`);
					return;
				}
				try {
					const result = await actions.newSession();
					if (result?.cancelled) {
						app.setNotice("New session cancelled");
						return;
					}
					await loadSession(undefined);
				} catch (error) {
					app.setNotice(`New session failed: ${error instanceof Error ? error.message : String(error)}`);
				}
				return;
			}
			case "compact": {
				if (isBusy()) {
					app.setNotice(`Wait for the current response or press ${cancelKeyLabel()} to cancel`);
					return;
				}
				if (backend.name === "mock" && !process.env.SHIGMA_MOCK_COMPACT) {
					app.setNotice(`/${name}: unavailable in mock mode (set SHIGMA_MOCK_COMPACT=1)`);
					return;
				}
				const compactArg = argument.trim();
				const compactMode = compactArg.split(/\s+/, 1)[0]?.toLowerCase() ?? "";
				// `/compact <mode>` — builtin-команда omp (soft/remote/shake/...);
				// RPC `compact` не имеет поля mode и принял бы его за инструкции.
				if (backend.name !== "mock" && backend.runPrompt && COMPACT_MODES[compactMode] === true) {
					await forwardSlashCommand(name, `/compact ${compactArg}`);
					return;
				}
				compacting = true;
				beginGeneration("Compacting context");
				try {
					await actions.compact(compactArg || undefined);
				} catch (error) {
					compacting = false;
					endGeneration();
					const message = error instanceof Error ? error.message : String(error);
					if (isCompactionNoOpMessage(message)) app.setNotice("Nothing to compact");
					else if (!/compaction cancelled|cancelled/i.test(message)) app.setNotice(`Compact failed: ${message}`);
				}
				return;
			}
			default: {
				const known = catalog.some(
					(entry) => entry.name === name || (entry.aliases ?? []).includes(name),
				);
				if (!known) {
					app.setNotice(`Unknown command /${name}`);
					return;
				}
				await forwardSlashCommand(name, `/${name}${argument.trim() ? ` ${argument.trim()}` : ""}`);
				return;
			}
		}
	}

	async function forwardSlashCommand(name: string, raw: string): Promise<void> {
		// Команды omp (skills, MCP-prompts, presets, slow/ultrafast и т.п.)
		// отдаём его RPC: локальный ответ придёт кадром command_output.
		streaming = true;
		beginGeneration(`/${name}`);
		forwardingCommand = true;
		forwardedCommandId = undefined;
		earlyCommandResult = undefined;
		try {
			const result = backend.runPrompt ? await backend.runPrompt(raw) : (backend.sendPrompt(raw), {});
			if (result.agentInvoked === false) {
				const output = localCommandOutput(result);
				if (output) {
					state = applyEvent(state, { type: "notice", level: "info", text: output });
					syncSearch();
					app.setState(state);
				}
				finishForwarded({ agentInvoked: false });
			} else {
				forwardedCommandId = typeof result.id === "string" ? result.id : undefined;
				const early = earlyCommandResult as
					| Extract<BackendEvent, { type: "command_result" }>
					| undefined;
				if (early && (!forwardedCommandId || early.id === forwardedCommandId)) {
					finishForwarded(early);
				}
			}
		} catch (error) {
			forwardingCommand = false;
			earlyCommandResult = undefined;
			forwardedCommandId = undefined;
			streaming = false;
			endGeneration();
			app.setNotice(`/${name}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Текст локального ответа omp на slash-команду. */
	function localCommandOutput(data: Record<string, unknown>): string | undefined {
		for (const key of ["message", "text", "output", "result"]) {
			const value = data[key];
			if (typeof value === "string" && value.trim()) return value;
			if (value && typeof value === "object") {
				const record = value as Record<string, unknown>;
				for (const nested of ["message", "text", "output"]) {
					if (typeof record[nested] === "string" && record[nested].trim()) return record[nested] as string;
				}
			}
		}
		return undefined;
	}

	let shuttingDown = false;
	let fatalInProgress = false;

	/** Crash-путь: сначала dump, потом терминал, потом одна строка в stderr. */
	function fatal(kind: string, error: unknown): void {
		if (fatalInProgress) return;
		fatalInProgress = true;
		const message = error instanceof Error ? error.message : String(error);
		let crashPath = logger.crashPath;
		try {
			logger.log("fatal", `${kind}: ${message}`, {
				stack: error instanceof Error ? error.stack : undefined,
			});
			crashPath = logger.writeCrash(error, {
				kind,
				...crashSnapshot(),
				watchdog: watchdogRef?.stateValue,
				stderr: ringLogRef?.entries().filter((entry) => entry.level === "stderr").slice(-30) ?? [],
				rpc: logger.recent(30),
			});
		} catch {
			// диагностика не должна помешать печати сообщения и выходу
		}
		cleanupTerminal();
		try {
			process.stderr.write(`shigma-code crashed: ${message}. Log: ${crashPath}\n`);
		} catch {
			// stderr мог быть уже закрыт
		}
		process.exit(1);
	}

	function shutdown(code: number): void {
		if (shuttingDown) return;
		shuttingDown = true;
		try {
			logger.log("exit", "shutdown", { code });
		} catch {
			// логгер best-effort
		}
		cleanupTerminal();
		process.exit(code);
	}

	process.on("SIGINT", () => shutdown(0));
	process.on("SIGTERM", () => shutdown(0));
	process.on("SIGHUP", () => shutdown(0));
	process.on("SIGQUIT", () => shutdown(0));
	// V8 при OOM зовёт abort(); ловим SIGABRT хотя бы для сброса терминала.
	process.on("SIGABRT", () => {
		try {
			logger.log("fatal", "SIGABRT (likely V8 OOM/abort)");
		} catch {
			// логгер может быть уже недоступен
		}
		cleanupTerminal();
		try {
			process.stderr.write("shigma-code aborted: SIGABRT (likely out of memory)\n");
		} catch {
			// stderr мог быть уже закрыт
		}
		process.exit(134);
	});
	process.on("uncaughtException", (error) => fatal("uncaughtException", error));
	process.on("unhandledRejection", (reason) => fatal("unhandledRejection", reason));

	if (process.env.SHIGMA_LAYOUT_DUMP) {
		const path = process.env.SHIGMA_LAYOUT_DUMP;
		const timer = setInterval(() => {
			try {
				writeFileSync(path, app.debugLayout());
			} catch {
				// диагностика не должна ронять TUI
			}
		}, 250);
		timer.unref?.();
		cleanupTimers.add(timer);
	}

	renderer.keyInput.prependListener("keypress", (key) => {
		// При русской раскладке kitty присылает кириллическую букву с модификатором.
		// Переводим её в латинскую ДО textarea и остальных обработчиков, чтобы
		// работали Ctrl+W/Ctrl+C/Ctrl+A и модальные Ctrl+P/N; sequence не трогаем,
		// чтобы обычный ввод русского текста остался кириллическим.
		if (key.ctrl || key.meta || key.option || key.super) {
			const mapped = latinKeyName(key.name ?? "");
			if (mapped !== key.name) key.name = mapped;
		}
		const name = shortcutKeyName(key.name);
		// Ctrl+V (включая русскую раскладку): вставить картинку/текст из системного буфера.
		if (app.isComposerFocused() && key.ctrl && !key.shift && !key.meta && !key.option && name === "v") {
			key.preventDefault();
			key.stopPropagation();
			void pasteClipboard();
			return;
		}
		// Backspace в начале ввода (включая пустой prompt) убирает последнюю
		// прикреплённую картинку, не трогая уже набранный текст.
		if (
			app.isComposerFocused() &&
			!key.ctrl &&
			!key.shift &&
			!key.meta &&
			!key.option &&
			name === "backspace" &&
			app.getCursorOffset() === 0 &&
			!app.hasPromptSelection() &&
			pendingImages.length > 0
		) {
			key.preventDefault();
			key.stopPropagation();
			removePendingImage(pendingImages.length - 1);
			return;
		}
		// Shift+Enter / Ctrl+J — перевод строки. Перехватываем до textarea:
		// так одинаково работают Kitty `\x1b[13;2u`, modifyOtherKeys
		// `\x1b[27;2;13~` и обычный shift+return без submit.
		if (
			app.isComposerFocused() &&
			((key.shift && !key.meta && !key.option && !key.ctrl && (name === "return" || name === "enter" || name === "linefeed")) ||
				(key.ctrl && !key.shift && !key.meta && !key.option && name === "j"))
		) {
			key.preventDefault();
			app.insertNewline();
			return;
		}
		if (!((key.meta || key.option || key.ctrl) && (name === "return" || name === "enter"))) return;
		if (app.getInput().trim()) {
			key.preventDefault();
			app.submit("steer");
			return;
		}
		// Textarea уже успела отправить follow-up: атомарно переносим его в steer.
		const text = app.takeRecentSubmit();
		if (text) void convertQueuedToSteer(text);
	});

	renderer.keyInput.prependListener("paste", (event) => {
		// Путь к картинке, вставленный из файлового менеджера или буфера: attach,
		// а не текст в композере. Работает только без модалок.
		if (
			modelPicker ||
			management.activeModal ||
			management.activeExtension ||
			!app.isComposerFocused()
		) {
			return;
		}
		const text = pasteText(event.bytes, { multiline: true });
		if (text.length === 0) {
			// Терминалы вроде WezTerm/Ghostty/Windows Terminal перехватывают Ctrl+V
			// и для картинки в буфере присылают пустой bracketed paste.
			event.preventDefault();
			event.stopPropagation();
			void pasteClipboard();
			return;
		}
		if (!text.trim()) return;
		const paths = resolvePastedImagePaths(text, backendCwd);
		if (paths.length === 0) return;
		event.preventDefault();
		event.stopPropagation();
		attachImageFiles(paths);
	});
	renderer.keyInput.on("paste", (event) => {
		// Bracketed paste: модалки держат собственный ввод, поэтому textarea
		// под ними не должна получать текст. Остальные случаи — штатный paste.
		if (modelPicker) {
			event.preventDefault();
			event.stopPropagation();
			modelPicker.handlePaste(event);
			return;
		}
		if (management.activeModal || management.activeExtension) {
			event.preventDefault();
			event.stopPropagation();
			management.handlePaste(event);
		}
	});

	renderer.keyInput.on("keypress", (key) => {
		// prependListener уже обработал клавишу (Shift+Enter/Ctrl+J, steer).
		if (key.defaultPrevented) return;
		// Для клавиш с модификатором имя уже переведено из русской раскладки;
		// без модификатора кириллица остаётся текстом ввода (например, в
		// offline-режиме `r`/`l` не должны перехватывать русские буквы).
		const pressed = shortcutKeyName(key.name);
		const plainPressed = (key.name ?? "").toLowerCase();
		// Shift+Esc — отмена активной генерации/хода по умолчанию.
		if (pressed === "escape" && key.shift) {
			key.preventDefault();
			key.stopPropagation();
			if (key.repeated) return;
			if (isBusy()) {
				cancelWork();
				app.flashComposerRule();
			}
			lastEsc = 0;
			return;
		}
		// Открытый /prompts перехватывает ввод целиком.
		if (app.handlePromptsKey(pressed, Boolean(key.ctrl))) return;
		// Открытая модалка модуля управления (сессии, дерево, MCP, настройки).
		if ((management.activeModal || management.activeExtension) && management.handleKey(key)) {
			key.preventDefault();
			return;
		}
		// Alt+A / Ctrl+S — Agent Hub (как в omp: roster, transcript, steer, kill).
		if (((key.meta || key.option) && pressed === "a" && !key.shift) || (key.ctrl && !key.shift && pressed === "s")) {
			key.preventDefault();
			management.openAgents();
			return;
		}
		// Alt+Shift+P — переключить plan mode (как в omp).
		if ((key.meta || key.option) && pressed === "p" && (key.shift || latinKeyName(key.name) === "P" || key.sequence === "\x1bP")) {
			void togglePlanMode();
			return;
		}
		// Alt+P — пикер моделей (как /model).
		if ((key.meta || key.option) && pressed === "p") {
			setTimeout(openModelPicker, 0);
			return;
		}
		// Alt+Enter / Ctrl+Enter — steer текущего хода; Enter — follow-up.
		if (((key.meta || key.option) || key.ctrl) && (pressed === "return" || pressed === "enter")) {
			if (app.getInput().trim()) {
				key.preventDefault();
				app.submit("steer");
			}
			return;
		}
		// Alt+↑ — вернуть первый элемент очереди в инпут (как [edit]).
		if ((key.meta || key.option) && pressed === "up") {
			const kind = state.steering.length > 0 ? "steering" : state.followUp.length > 0 ? "followUp" : undefined;
			const text = kind ? state[kind][0] : undefined;
			if (kind && text !== undefined) {
				key.preventDefault();
				void editQueued(kind, text);
			}
			return;
		}
		// Поиск по ленте (Ctrl+F): пока открыт — его клавиши приоритетнее.
		if (modelPicker) {
			key.preventDefault();
			modelPicker.handleKey(key as never);
			return;
		}
		if (thinkingPicker) {
			key.preventDefault();
			thinkingPicker.handleKey(key as never);
			return;
		}
		if (themePicker) {
			key.preventDefault();
			themePicker.handleKey(key as never);
			return;
		}
		if (logs) {
			key.preventDefault();
			logs.handleKey(key as never);
			return;
		}
		// Ctrl+↑ / Ctrl+↓ — прыжок к предыдущему/следующему промпту.
		if (key.ctrl && (pressed === "up" || pressed === "down")) {
			key.preventDefault();
			app.jumpPrompt(pressed === "up" ? -1 : 1);
			return;
		}
		if (app.autocompleteOpen) {
			if (pressed === "up" || pressed === "down") {
				key.preventDefault();
				app.moveAutocomplete(pressed === "up" ? -1 : 1);
				return;
			}
			if (pressed === "tab") {
				// Tab — только автодополнить, без отправки.
				key.preventDefault();
				app.acceptAutocomplete();
				return;
			}
			if (pressed === "return" || pressed === "enter") {
				// Enter — принять выбранную команду и сразу выполнить её.
				// Но если введён точный /команда, не подменяем его более длинным
				// fuzzy-совпадением (например /model -> /modelpreset).
				key.preventDefault();
				const typed = app.getInput().trim();
				const exact = catalog.some(
					(entry) => `/${entry.name}` === typed || (entry.aliases ?? []).some((alias) => `/${alias}` === typed),
				);
				if (exact) {
					app.dismissAutocomplete();
					app.submit();
				} else if (app.acceptAutocomplete()) app.submit();
				return;
			}
			if (pressed === "escape") {
				// Esc скрывает список, не очищая ввод и не выходя.
				key.preventDefault();
				app.dismissAutocomplete();
				return;
			}
		}
		if (pressed === "return" || pressed === "enter") {
			key.preventDefault();
			app.submit(key.meta || key.option || key.ctrl ? "steer" : "followUp");
			return;
		}
		if (search.isOpen && search.handleKey(key as never)) return;
		if (key.ctrl && pressed === "f") {
			if (search.isOpen) search.close();
			else search.open();
			return;
		}
		if (key.ctrl && pressed === "c") {
			handleCtrlC();
			return;
		}
		if (pressed === "escape") {
			// Key repeat не должен съедать/дублировать отмену.
			if (key.repeated) {
				key.preventDefault();
				key.stopPropagation();
				return;
			}
			key.preventDefault();
			key.stopPropagation();
			// Жёсткий приоритет: оверлей → выделение → отмена хода → инпут →
			// только на пустом простое возможен Esc+Esc для /prompts.
			if (app.handlePromptsKey("escape", false)) {
				lastEsc = 0;
				return;
			}
			if (app.closeOverlays()) {
				lastEsc = 0;
				return;
			}
			if (app.hasSelection()) {
				app.clearSelection();
				lastEsc = 0;
				return;
			}
			if (isBusy()) {
				// Обычный Esc отменяет ход только при явной настройке;
				// по умолчанию для этого нужен Shift+Esc (обработан выше).
				if (configStore.config.cancelWithEsc) {
					cancelWork();
					app.flashComposerRule();
					lastEsc = 0;
					return;
				}
				if (state.dockExpanded) {
					state = toggleDock(state);
					syncSearch();
					app.setState(state);
					lastEsc = 0;
					return;
				}
				lastEsc = 0;
				return;
			}
			if (state.dockExpanded) {
				state = toggleDock(state);
				syncSearch();
				app.setState(state);
				lastEsc = 0;
				return;
			}
			if (state.steering.length > 0 || state.followUp.length > 0) {
				void backend
					.restoreQueue?.()
					.catch((error: unknown) => watchdogLog.push("error", `restore queue: ${error instanceof Error ? error.message : String(error)}`));
				lastEsc = 0;
				return;
			}
			if (app.getInput().trim().length > 0) {
				lastEsc = 0;
				return;
			}
			const now = Date.now();
			// Один физический Esc иногда приходит дважды за 0–5 ms: не считаем
			// такой дубль вторым нажатием.
			if (lastEsc !== 0 && now - lastEsc < 60) return;
			if (lastEsc !== 0 && now - lastEsc <= 450) {
				lastEsc = 0;
				app.openPrompts(state.blocks);
				return;
			}
			lastEsc = now;
			return;
		}
		if (pressed === "up" || pressed === "down") {
			const text = app.getInput();
			const atBoundary =
				text.length === 0 ||
				(pressed === "up" ? app.cursorOnFirstLine() : app.cursorOnLastLine());
			if (!atBoundary) return; // обычное движение курсора в многострочном вводе
			key.preventDefault();
			const next = pressed === "up" ? history.prev(text) : history.next();
			if (next !== undefined) app.setInput(next, { cursor: "end" });
			return;
		}
		if (watchdog?.stateValue.status === "disconnected") {
			if (plainPressed === "r") {
				void watchdog.restart();
				return;
			}
			if (plainPressed === "l") {
				openLogs();
				return;
			}
		}
		if (key.ctrl && pressed === "d") {
			state = toggleDock(state);
			syncSearch();
			app.setState(state);
			return;
		}
		if (key.ctrl && pressed === "t") {
			state = toggleThinkingVisibility(state);
			syncSearch();
			app.setState(state);
			return;
		}
		if (key.ctrl && pressed === "o") {
			state = toggleAll(state);
			syncSearch();
			app.setState(state);
			return;
		}
		if (key.ctrl && pressed === "h") {
			// Ctrl+H: свернуть/раскрыть серии шагов, не трогая Thinking/tools по отдельности.
			state = toggleTurnGroups(state);
			app.setState(state);
			return;
		}
		if (pressed === "pageup" || pressed === "page-up") {
			if (!app.scrollInspector("up", { shift: Boolean(key.shift) })) {
				app.pageScroll("up", { shift: Boolean(key.shift) });
			}
			return;
		}
		if (pressed === "pagedown" || pressed === "page-down") {
			if (!app.scrollInspector("down", { shift: Boolean(key.shift) })) {
				app.pageScroll("down", { shift: Boolean(key.shift) });
			}
			return;
		}
		if (pressed === "end") {
			// End в непустом инпуте — конец текущей строки (обрабатывает textarea).
			if (app.getInput().length === 0) app.scrollToEnd();
			return;
		}
		if (pressed === "backspace" || (key.sequence?.length === 1 && key.sequence >= " ")) {
			setTimeout(() => app.updateAutocomplete(), 0);
		}
	});

	/**
	 * `ask`/`form`: bell + строка «Asking user» в ленте. Если omp уже прислал
	 * настоящий tool_call `ask`, используем его; иначе создаём синтетический
	 * блок для extension `ui.askDialog`.
	 */
	function handleAskEvent(event: AskEvent): void {
		const syntheticId = `ask:${event.id}`;
		if (event.phase === "start") {
			process.stdout.write(BELL);
			// Встроенный `ask` тул уже даёт настоящий tool_call/tool_result.
			// Синтетическая строка только для extension `ui.askDialog`.
			if (event.request.method === "form") return;
			const pending = [...state.blocks]
				.reverse()
				.find(
					(block) =>
						block.kind === "tool" &&
						block.status === "pending" &&
						(block.name.toLowerCase() === "ask" || block.name.toLowerCase() === "ask_user_question"),
				);
			if (pending) {
				syncSearch();
				return;
			}
			state = applyEvent(state, {
				type: "tool_call",
				id: syntheticId,
				name: "ask",
				args: { pending: true, questions: event.request.questions, html: event.request.html },
			});
		} else {
			if (event.request.method === "form") return;
			if (!state.blocks.some((block) => block.id === syntheticId)) return;
			const response = event.response;
			const details =
				"answers" in response
					? { answers: response.answers, notes: event.notes }
					: "data" in response
						? { data: response.data, notes: event.notes }
						: { cancelled: true };
			state = applyEvent(state, { type: "tool_result", id: syntheticId, ok: true, output: "", details });
		}
		syncSearch();
		app.setState(state);
	}

	function payloadBytes(value: unknown): number {
		try {
			const text = JSON.stringify(value);
			return text === undefined ? 0 : Buffer.byteLength(text, "utf8");
		} catch {
			return 0;
		}
	}

	function logBackendEvent(event: BackendEvent): void {
		try {
			switch (event.type) {
				case "thinking_start":
					logger.log("turn", "thinking_start", { id: event.id });
					break;
				case "thinking_end":
					logger.log("turn", "thinking_end", { id: event.id });
					break;
				case "assistant_start":
					logger.log("turn", "assistant_start", { id: event.id });
					break;
				case "assistant_end":
					logger.log("turn", "assistant_end", { id: event.id });
					break;
				case "tool_call":
					logger.log("turn", "tool_execution_start", { id: event.id, name: event.name, argsBytes: payloadBytes(event.args) });
					break;
				case "tool_result":
					logger.log("turn", "tool_execution_end", {
						id: event.id,
						ok: event.ok,
						outputBytes: Buffer.byteLength(event.output, "utf8"),
					});
					break;
				case "turn_metrics":
					logger.log("turn", "turn_end", {
						model: event.model,
						durationMs: event.durationMs,
						outputTokens: event.outputTokens,
					});
					break;
				case "shell_result":
					logger.log("turn", "shell_end", { id: event.id, ok: event.ok, exitCode: event.exitCode });
					break;
				case "compaction_start":
					logger.log("turn", "compaction_start", { id: event.id, mode: event.mode });
					break;
				case "compaction_end":
					logger.log("turn", "compaction_end", { id: event.id, aborted: event.aborted, error: event.error });
					break;
				case "retry_start":
					logger.log("warn", "retry_start", {
						attempt: event.attempt,
						maxAttempts: event.maxAttempts,
						delayMs: event.delayMs,
						error: event.errorMessage,
					});
					break;
				case "retry_end":
					logger.log(event.success ? "info" : "error", "retry_end", {
						success: event.success,
						attempt: event.attempt,
						finalError: event.finalError,
					});
					break;
				case "retry_fallback":
					logger.log("warn", "retry_fallback", { from: event.from, to: event.to, role: event.role, reason: event.reason });
					break;
				case "turn_error":
					logger.log("error", "turn_error", {
						stopReason: event.stopReason,
						terminal: event.terminal,
						message: event.message,
					});
					break;
				case "notice":
					logger.log(event.level === "error" ? "error" : "info", "backend notice", { text: event.text });
					break;
				case "session_settled":
					logger.log("turn", "session_settled", { at: event.at });
					break;
				case "extension_error":
					logger.log("error", "extension_error", {
						extensionPath: event.extensionPath,
						event: event.event,
						error: event.error,
					});
					break;
				default:
					break;
			}
		} catch {
			// логирование событий не должно влиять на UI
		}
	}

	function shortLine(text: string, limit = 44): string {
		const one = text.replace(/\s+/g, " ").trim();
		return one.length > limit ? `${one.slice(0, limit - 1)}…` : one;
	}

	/** Компактная длительность activity-строки: `8.4s`, `65s`. */
	function activitySeconds(ms: number): string {
		return ms < 10_000 ? `${Math.max(0, ms / 1000).toFixed(1)}s` : `${Math.round(Math.max(0, ms) / 1000)}s`;
	}

	/** Компактные строки `● Updated todos / Task / Background bash` в ленте. */
	function syncActivity(): void {
		const todos = state.todos.flatMap((phase) => phase.tasks);
		if (todos.length > 0) {
			const done = todos.filter((task) => task.status === "completed").length;
			const current = todos.find((task) => task.status === "in_progress")?.content;
			const phase = state.todos[0]?.name;
			state = applyEvent(state, {
				type: "activity",
				id: "activity-todos",
				label: "Updated todos",
				detail: `(${done}/${todos.length}${current ? ` · ${shortLine(current, 32)}` : phase ? ` · ${shortLine(phase, 32)}` : ""})`,
				tone: done === todos.length ? "success" : "running",
				at: Date.now(),
			});
		}
		if (state.subagents.length > 0) {
			const running = state.subagents.filter((agent) => agent.status === "running");
			const primary = running[0] ?? state.subagents.find((agent) => agent.status === "error") ?? state.subagents[0]!;
			const display = primary.name || primary.id;
			const oldest = Math.min(...state.subagents.map((agent) => agent.startedAt));
			const finished = Math.max(...state.subagents.map((agent) => agent.finishedAt ?? agent.updatedAt ?? Date.now()));
			const label =
				running.length === 1
					? `Task ${display}`
					: running.length > 1
						? `Task ${running.length} agents`
						: state.subagents.length === 1
							? `Task ${display}`
							: `Task ${state.subagents.length} agents`;
			const failed = !running.length && state.subagents.some((agent) => agent.status === "error");
			const detail =
				running.length > 0
					? running.length === 1
						? `(running ${activitySeconds(Date.now() - oldest)})`
						: `(${running.length} running · ${activitySeconds(Date.now() - oldest)})`
					: `(${failed ? "failed" : "done"} · ${activitySeconds(finished - oldest)})`;
			state = applyEvent(state, {
				type: "activity",
				id: "activity-agents",
				label,
				detail,
				tone: running.length > 0 ? "running" : failed ? "warn" : "success",
				at: Date.now(),
			});
		}
		const realJobs = state.jobs.filter(isRealBackgroundJob);
		if (realJobs.length > 0) {
			const running = realJobs.filter((job) => job.status === "running");
			const job = running[0] ?? realJobs[realJobs.length - 1]!;
			const end = job.finishedAt ?? job.updatedAt;
			const age = Math.round(((end ?? Date.now()) - job.startedAt) / 1000);
			state = applyEvent(state, {
				type: "activity",
				id: "activity-jobs",
				label: "Background bash",
				detail: `${shortLine(job.command)} (${age}s)`,
				tone: running.length > 0 ? "running" : job.status === "error" ? "warn" : "success",
				at: Date.now(),
			});
			// Финальная зелёная строка остаётся блоком ленты, но завершённая
			// джоба уходит из jobs: вкладка `● N bg job` не должна висеть.
			state = pruneFinishedJobs(state);
		}
	}

	const bindBackend = (instance: Backend): void => {
		const finishedCompactions = new Set<string>();
		const processEvent = (event: BackendEvent): void => {
			logBackendEvent(event);
			if (isStreamActivityEvent(event)) {
				streamActivitySeq += 1;
				streamStall.activity();
				if (generationStalled) {
					generationStalled = false;
					stallSilenceMs = 0;
					lastStalledSeconds = 0;
				}
			}
			if (event.type === "command_result") {
				if (!forwardingCommand) {
					if (event.status === "error" && event.error) app.setNotice(`Prompt failed: ${event.error}`);
					return;
				}
				if (!forwardedCommandId) {
					earlyCommandResult = event;
					return;
				}
				if (event.id && event.id !== forwardedCommandId) return;
				finishForwarded(event);
				return;
			}
			state = applyEvent(state, event);
			if (event.type === "state_update") {
				state = syncLatestMetricsContext(state, event.state.contextUsed, event.state.contextWindow);
				if (typeof event.state.planModeEnabled === "boolean") syncPlanModeFromBackend(event.state.planModeEnabled);
			}

			// Свежий get_state после agent_end: фоновых джоб больше нет —
			// закрываем строку Background bash зелёной и вкладку bg job.
			if (event.type === "state_update" && event.state.pendingAsyncWork === false) {
				state = settleRunningJobs(state, Date.now());
				syncActivity();
				state = pruneFinishedJobs(state);
			}

			if (event.type === "commands_update") {
				const dynamic = event.commands.map((command) => ({
					name: command.name,
					source: command.source ?? "omp",
					aliases: command.aliases,
					description: command.description,
				}));
				catalog = [...builtinCatalog(), ...dynamic];
				app.setCommandCatalog(catalog);
			}

			// Фаза живой строки: мышление → текст → инструмент.
			switch (event.type) {
				case "turn_started": {
					// Новый turn_start всегда начинает новый отсчёт Gen Bar.
					generationStartedAt = Date.now();
					generationTokens = 0;
					generationChars = 0;
					generationStreamKind = undefined;
					generationStreamId = undefined;
					if (stallRetryPending) {
						stallRetryPending = false;
						streaming = true;
						if (!stallRetryLabel) {
							generationRetry = undefined;
							generationAction = "Thinking";
						}
					} else {
						generationRetry = undefined;
						stallRetryLabel = false;
					}
					if (!generationActive && (streaming || state.followUp.length > 0 || state.steering.length > 0)) {
						streaming = true;
						lastTurnStartedAt = Date.now();
						beginGeneration("Thinking");
					}
					break;
				}
				case "retry_start":
					stallRetryLabel = false;
					generationTokens = 0;
					generationChars = 0;
					generationStreamKind = undefined;
					generationStreamId = undefined;
					generationRetry = {
						attempt: event.attempt,
						maxAttempts: event.maxAttempts,
						errorMessage: event.errorMessage,
						startedAt: event.at,
					};
					if (!generationActive) {
						generationActive = true;
						generationStartedAt = event.at;
						generationTokens = 0;
						shellOnly = false;
					}
					generationAction = "Retrying";
					break;
				case "retry_end":
					generationRetry = undefined;
					if (event.success) {
						generationAction = "Thinking";
						updateGeneration();
					} else {
						// Повторы исчерпаны: не оставляем застывший Thinking.
						streaming = false;
						endGeneration();
					}
					break;
				case "retry_fallback": {
					generationRetry = undefined;
					generationAction = "Thinking";
					const from = event.from ?? "?";
					const to = event.to ?? "?";
					app.setNotice(`Retry fallback: ${from} → ${to}`);
					updateGeneration();
					break;
				}
				case "turn_error":
					if (event.terminal) {
						streaming = false;
						state = finishOpenBlocks(state, Date.now());
						endGeneration();
					}
					break;
				case "thinking_start":
					generationRetry = undefined;
					stallRetryLabel = false;
					generationAction = "Thinking";
					generationStreamKind = "thinking";
					generationStreamId = event.id;
					generationChars = 0;
					generationTokens = 0;
					break;
				case "thinking_delta":
					generationRetry = undefined;
					stallRetryLabel = false;
					generationAction = "Thinking";
					if (generationStreamKind !== "thinking" || generationStreamId !== event.id) {
						generationStreamKind = "thinking";
						generationStreamId = event.id;
						generationChars = 0;
					}
					generationChars += event.delta.length;
					generationTokens = Math.max(0, Math.round(generationChars / 4));
					break;
				case "assistant_start":
					generationRetry = undefined;
					stallRetryLabel = false;
					generationAction = "Generating";
					generationStreamKind = "assistant";
					generationStreamId = event.id;
					generationChars = 0;
					generationTokens = 0;
					break;
				case "assistant_text":
					generationRetry = undefined;
					stallRetryLabel = false;
					generationAction = "Generating";
					if (generationStreamKind !== "assistant" || generationStreamId !== event.id) {
						generationStreamKind = "assistant";
						generationStreamId = event.id;
						generationChars = 0;
					}
					generationChars += event.delta.length;
					generationTokens = Math.max(0, Math.round(generationChars / 4));
					break;
				case "stream_activity":
					generationRetry = undefined;
					stallRetryLabel = false;
					if (generationAction === "Retrying") generationAction = "Generating";
					break;
				case "tool_call_stream":
					generationRetry = undefined;
					stallRetryLabel = false;
					generationAction = composingGenerationAction(event.name, event.rawArgs);
					generationStreamKind = "tool";
					generationStreamId = event.id;
					generationChars = event.rawArgs.length;
					generationTokens = Math.max(0, Math.round(generationChars / 4));
					break;
				case "tool_call":
					generationRetry = undefined;
					stallRetryLabel = false;
					generationAction = `Running ${event.name}`;
					generationStreamKind = undefined;
					generationStreamId = undefined;
					generationChars = 0;
					generationTokens = 0;
					break;
				case "tool_result": {
					const pending = [...state.blocks].reverse().find((block) => block.kind === "tool" && block.status === "pending");
					if (pending && pending.kind === "tool" && pending.streaming) {
						generationAction = composingGenerationAction(pending.name, pending.streaming.rawArgs);
					} else {
						generationAction = pending && pending.kind === "tool" ? `Running ${pending.name}` : "Thinking";
					}
					break;
				}
				case "shell_result":
					shellRunning = false;
					if (shellOnly) endGeneration();
					else generationAction = "Thinking";
					break;
				case "assistant_end":
					// Текст закончился; сам ход ещё может идти (tools/retry).
					// Очередь смотрит на generationActive, а streaming нужен
					// командам вроде /new, чтобы не ждать до самого agent_end.
					// При stall-retry это может быть aborted-сообщение старого
					// потока — не гасим ожидание перегенерации.
					if (!stallRetryPending) streaming = false;
					break;
				case "compaction_start": {
					compacting = true;
					if (!streaming || event.mode === "manual") beginGeneration("Compacting context");
					else generationAction = "Compacting context";
					const id = `compact:${event.id}`;
					if (!state.blocks.some((block) => block.id === id)) {
						state = applyEvent(state, {
							type: "tool_call",
							id,
							name: "compact",
							args: { mode: event.mode, ...(event.method ? { method: event.method } : {}) },
						});
					}
					break;
				}
				case "compaction_end": {
					compacting = false;
					if (event.mode === "manual" || !streaming) endGeneration();
					else generationAction = "Thinking";
					if (event.aborted) app.setNotice("Compaction cancelled");
					else if (event.skipped) app.setNotice("Nothing to compact");
					else if (event.error) app.setNotice(`Compact failed: ${event.error}`);
					if (finishedCompactions.has(event.id)) {
						finishPendingLoopCompaction();
						break;
					}
					finishedCompactions.add(event.id);
					const id = `compact:${event.id}`;
					const before = event.tokensBefore;
					const summary = event.summary ?? "";
					// get_state обновляет инфобар и, если omp не отдал tokensAfter,
					// даёт его из свежего contextUsage.
					void (async () => {
						let after = event.tokensAfter;
						try {
							const snapshot = await actions.getState();
							const mapped = sessionStateFromSnapshot(snapshot, state.session.cwd ?? backendCwd);
							if (after === undefined) after = mapped.contextUsed;
							if (typeof mapped.planModeEnabled === "boolean") syncPlanModeFromBackend(mapped.planModeEnabled);
							state = { ...state, session: { ...state.session, ...mapped } };
							if (typeof state.session.contextUsed === "number") {
								state = syncLatestMetricsContext(state, state.session.contextUsed, state.session.contextWindow);
							}
						} catch {
							// backend уже сам запросил get_state после события
						}
						const details = {
							mode: event.mode,
							before,
							after,
							tokensBefore: before,
							tokensAfter: after,
							summary,
							...(event.method ? { method: event.method } : {}),
							...(event.aborted ? { aborted: true } : {}),
							...(event.skipped ? { skipped: true } : {}),
							...(event.error ? { error: event.error } : {}),
						};
						state = applyEvent(state, {
							type: "tool_call",
							id,
							name: "compact",
							args: { mode: event.mode, ...(event.method ? { method: event.method } : {}), before, after },
						});
						state = applyEvent(state, {
							type: "tool_result",
							id,
							ok: !event.aborted && !event.error,
							output: summary,
							details,
						});
						syncSearch();
						app.setState(state);
					})().finally(() => {
						finishPendingLoopCompaction();
					});
					break;
				}
				case "session_settled":
					// Вся фоновая работа и очередь завершены: если Gen Bar ещё
					// висел после non-terminal agent_end, гасим его.
					if (generationActive && !streaming && !shellRunning && !compacting) {
						streaming = false;
						endGeneration();
					}
					break;
				case "extension_error": {
					const where = event.extensionPath ? ` (${event.extensionPath})` : "";
					app.setNotice(`Extension error${where}: ${event.error}`);
					break;
				}
				case "turn_metrics":
					// Единый источник правды для футера и инфобара: контекст
					// последнего ответа/хода из метрик turn_end.
					state = {
						...state,
						session: {
							...state.session,
							contextUsed: event.contextUsed,
							...(event.contextLimit > 0 ? { contextWindow: event.contextLimit } : {}),
						},
					};
					state = finishOpenBlocks(state, Date.now());
					if (stallRetryPending) break;
					streaming = false;
					endGeneration();
					break;
				default:
					break;
			}

			if (event.type === "turn_metrics" && lastTurnStartedAt !== undefined && !stallRetryPending) {
				const elapsed = Date.now() - lastTurnStartedAt;
				lastTurnStartedAt = undefined;
				// Bell только для долгих ходов (>5s), чтобы не пищать на каждый чих.
				if (elapsed > 5000) process.stdout.write(BELL);
			}
			if (
				event.type === "todos_update" ||
				event.type === "subagent_update" ||
				event.type === "job_update" ||
				event.type === "turn_metrics"
			) {
				syncActivity();
			}
			syncSearch();
			app.setState(state);
			if (generationActive) updateGeneration();
			if (event.type === "turn_metrics" && !stallRetryPending) maybeCompleteLoopTurn();
			if (event.type === "session_settled") maybeCompleteLoopTurn();
		};

		// Плавный Token Smoother: SSE-пачки провайдера отдаём порциями на 16ms
		// (60 FPS). Крупный буфер ускоряется пропорционально, а на
		// thinking_end/assistant_end/turn_metrics/turn_error/abort сбрасывается
		// мгновенно, чтобы не менять порядок событий и не задерживать финал.
		const smoother = new TokenSmoother({
			tickMs: 16,
			baseChars: 3,
			thresholdChars: 150,
			drainTicks: 8,
			onEmit: (event) => processEvent(event),
		});
		flushTokenStream = () => smoother.flush();
		disposeTokenStream?.();
		disposeTokenStream = () => {
			smoother.flush();
			smoother.dispose();
		};
		const LIVE_EVENT_TYPES: Partial<Record<BackendEvent["type"], true>> = {
			state_update: true,
			job_update: true,
			todos_update: true,
			activity: true,
			commands_update: true,
			notice: true,
			queue: true,
			command_result: true,
			session_settled: true,
			extension_error: true,
		};
		const pendingSubagents: BackendEvent[] = [];
		let subagentTimer: ReturnType<typeof setTimeout> | undefined;
		const flushSubagents = (): void => {
			clearTimeout(subagentTimer);
			subagentTimer = undefined;
			if (pendingSubagents.length === 0) return;
			const batch = pendingSubagents.splice(0);
			const merged: BackendEvent[] = [];
			for (const next of batch) {
				const last = merged[merged.length - 1];
				if (last?.type === "subagent_update" && next.type === "subagent_update" && last.agent.id === next.agent.id) {
					merged[merged.length - 1] = next;
					continue;
				}
				merged.push(next);
			}
			for (const event of merged) processEvent(event);
		};
		const enqueue = (event: BackendEvent): void => {
			if (event.type === "thinking_delta" || event.type === "assistant_text") {
				smoother.push(event);
				return;
			}
			if (event.type === "subagent_update") {
				pendingSubagents.push(event);
				if (!subagentTimer) {
					subagentTimer = setTimeout(flushSubagents, 33);
					subagentTimer.unref?.();
				}
				return;
			}
			flushSubagents();
			// Все граничные события (message_end/assistant_end/thinking_end,
			// turn_metrics/turn_error, tool_call и abort) сначала дожидаются
			// сглаженного текста, и лишь фоновые live-обновления идут сразу.
			if (!LIVE_EVENT_TYPES[event.type]) smoother.flush();
			processEvent(event);
		};
		instance.onEvent(enqueue);
	};
	bindBackend(backend);

	// ── watchdog: кольцевой лог, рестарт на той же сессии ──────────────────
	const watchdogLog = new RingLog(200);
	const openLogs = (): void => {
		app.dismissAutocomplete();
		logs?.close();
		logs = new LogsModal(renderer, themeColorsProxy(), {
			entries: [...watchdogLog.entries(), ...logger.tailEntries(60)],
			status: `log: ${logger.path}`,
			rpcStatus: {
				command: backend.name === "mock" ? "mock backend" : "omp --mode rpc-ui",
				protocol: "v2",
				state: watchdog?.stateValue.status ?? (backend.name === "mock" ? "mock" : "starting"),
				pid: process.pid,
				stderrLines: watchdogLog.entries().filter((entry) => entry.level === "stderr").length,
			},
			onCopy: (text) => copyText(text),
			onClose: () => {
				logs = undefined;
				syncAfterSheetClose();
				app.requestRender();
			},
		});
		app.attachOverlay(logs.root);
	};
	let watchdog: RpcWatchdog | undefined;
	const startBackend = (): Backend => {
		if (shuttingDown) throw new Error("shigma-code is shutting down");
		const next = makeBackend();
		backend = next;
		backendRef = next;
		transportProxy.attach(next.transport as never);
		if (next instanceof OmpRpcBackend) next.watchdog = watchdog;
		bindBackend(next);
		next.start();
		void next.setPlanMode?.(planMode).catch((error: unknown) => {
			watchdogLog.push("error", `plan mode after restart: ${error instanceof Error ? error.message : String(error)}`);
		});
		void next.setVibeMode?.(vibeMode).catch((error: unknown) => {
			watchdogLog.push("error", `vibe mode after restart: ${error instanceof Error ? error.message : String(error)}`);
		});
		void next.setPreciseMode?.(preciseMode).catch((error: unknown) => {
			watchdogLog.push("error", `precise mode after restart: ${error instanceof Error ? error.message : String(error)}`);
		});
		return next;
	};
	const restarter = () =>
		restartOnSameSession({
			current: backend as unknown as Parameters<typeof restartOnSameSession>[0]["current"],
			start: startBackend as unknown as Parameters<typeof restartOnSameSession>[0]["start"],
			log: watchdogLog,
		});
	watchdog = new RpcWatchdog({
		log: watchdogLog,
		restarter,
		onState: (value) => app.setRpcState(value as never),
	});
	watchdogRef = watchdog;
	ringLogRef = watchdogLog;
	if (backend instanceof OmpRpcBackend) backend.watchdog = watchdog;

	function syncBackendCwd(cwd: string): void {
		backendCwd = cwd;
		branch = readGitBranch(cwd);
		management.setCwd(cwd);
		app.setCwd(cwd);
		state = { ...state, session: { ...state.session, cwd, branch } };
		app.setState(state);
	}

	async function restartBackendAt(cwd: string, sessionFile: string | undefined, provider?: string, modelId?: string): Promise<{ ok: boolean; error?: string }> {
		backendCwd = cwd;
		try {
			const report = await restartOnSameSession({
				current: backend as unknown as Parameters<typeof restartOnSameSession>[0]["current"],
				sessionFile,
				restoreSession: sessionFile !== undefined,
				provider,
				modelId,
				timeoutMs: 20_000,
				readyTimeoutMs: 20_000,
				start: startBackend as unknown as Parameters<typeof restartOnSameSession>[0]["start"],
				log: watchdogLog,
			});
			return { ok: report.ok, error: report.error };
		} catch (error) {
			return { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
	}

	async function switchSessionAcrossCwd(
		summary: SessionSummary,
		provider?: string,
		modelId?: string,
	): Promise<OpenSessionOutcome> {
		const sessionFile = summary.path;
		const sessionDir = dirname(sessionFile);
		if (!(backend instanceof OmpRpcBackend) || !shouldRestartForCwd(backendCwd, summary.cwd)) {
			return openSessionSafely(
				{ sessionFile, sessionDir, ...(provider && modelId ? { provider, modelId } : {}) },
				{ actions },
			);
		}
		if (!existsSync(summary.cwd)) {
			const error = `Directory does not exist: ${summary.cwd}`;
			watchdogLog.push("error", `cross-cwd switch failed: ${error}`);
			return { status: "failed", sessionDir, sessionFile, error };
		}
		const fromCwd = backendCwd;
		const targetCwd = summary.cwd;
		let oldSessionFile = backend.sessionFile;
		if (!oldSessionFile) {
			try {
				const snapshot = await actions.getState();
				if (typeof snapshot.sessionFile === "string") oldSessionFile = snapshot.sessionFile;
			} catch {
				// восстановим backend без сессии, если её файл неизвестен
			}
		}
		watchdogLog.push("info", `cross-cwd switch: ${fromCwd} -> ${targetCwd} (${sessionFile})`);
		const report = await restartBackendAt(targetCwd, sessionFile, provider, modelId);
		if (report.ok) {
			syncBackendCwd(targetCwd);
			watchdog?.markReady();
			watchdogLog.push("info", `cross-cwd switch ready: cwd=${targetCwd}`);
			return { status: "opened", sessionDir, sessionFile };
		}
		const error = report.error ?? "backend restart failed";
		watchdogLog.push("error", `cross-cwd switch failed (${fromCwd} -> ${targetCwd}): ${error}`);
		watchdog?.markDisconnected(error);
		const rollback = await restartBackendAt(fromCwd, oldSessionFile);
		if (rollback.ok) {
			syncBackendCwd(fromCwd);
			watchdog?.markReady();
			watchdogLog.push("warn", `cross-cwd switch rolled back to ${fromCwd}`);
		} else {
			const rollbackError = rollback.error ?? "unknown error";
			watchdogLog.push("error", `cross-cwd rollback failed: ${rollbackError}`);
			watchdog?.markDisconnected(`rollback failed: ${rollbackError}`);
		}
		const match = /Could not restore model\s+([^\s]+)/i.exec(error);
		if (match?.[1]) {
			return {
				status: "model_unavailable",
				sessionDir,
				sessionFile,
				requestedModel: match[1],
				error,
				chooseFallback: (fallbackProvider, fallbackModelId) =>
					switchSessionAcrossCwd(summary, fallbackProvider, fallbackModelId),
			};
		}
		return { status: "failed", sessionDir, sessionFile, error };
	}

	reconnectMcp = async () => {
		const started = Date.now();
		const report = await watchdog!.restart();
		const snapshot = readMcpSnapshot(resolveMcpPaths({ cwd: backendCwd }));
		return {
			snapshot,
			activeCount: snapshot.activeCount,
			durationMs: Date.now() - started,
			sessionRestored: report.sessionRestored,
		};
	};
	if (configStore.loadWarning) watchdogLog.push("warn", configStore.loadWarning);

	// ── Stream Stall Watchdog: 45s Stalled, 90s авто-abort ──────────────────
	// Тикаем достаточно часто и для настроенных в тестах коротких порогов.
	const stallTickMs = Math.max(20, Math.min(250, Math.floor(streamStall.warnMs / 4)));
	const stallTimer = setInterval(() => {
		if (!generationActive) return;
		const result = streamStall.poll(Date.now(), isPureLlmStream());
		if (result.abort) {
			retryStalledStream(result.silenceMs);
			return;
		}
		if (result.stalled) {
			const seconds = Math.max(1, Math.round(result.silenceMs / 1000));
			const changed = !generationStalled || seconds !== lastStalledSeconds;
			generationStalled = true;
			stallSilenceMs = result.silenceMs;
			lastStalledSeconds = seconds;
			if (changed) updateGeneration();
		} else if (generationStalled) {
			generationStalled = false;
			stallSilenceMs = 0;
			lastStalledSeconds = 0;
			updateGeneration();
		}
	}, stallTickMs);
	stallTimer.unref?.();
	cleanupTimers.add(stallTimer);

	crashSnapshot = () => ({
		generationActive,
		streaming,
		shellRunning,
		compacting,
		blocks: state.blocks.length,
		context: state.session.contextUsed,
		contextWindow: state.session.contextWindow,
		rpc: (backend as OmpRpcBackend).debugStats?.() ?? null,
		resources: process.getActiveResourcesInfo?.() ?? [],
	});
	// Телеметрия раз в 10 секунд: во время долгого хода пишем рост памяти и
	// активные ресурсы, а guard срабатывает всегда — OOM-killer убивает весь
	// контейнер раньше, чем V8 успевает упереться в heapUsed.
	const telemetryTimer = setInterval(() => {
		try {
			const memory = process.memoryUsage();
			const rssLimitMb = Number(process.env.SHIGMA_RSS_LIMIT_MB ?? "2800");
			if (Number.isFinite(rssLimitMb) && rssLimitMb > 0 && memory.rss >= rssLimitMb * 1024 * 1024) {
				fatal(
					"memoryGuard",
					new Error(`rss ${Math.round(memory.rss / 1024 / 1024)} MB exceeded SHIGMA_RSS_LIMIT_MB=${rssLimitMb}`),
				);
				return;
			}
			if (!(generationActive || streaming || shellRunning || compacting)) return;
			logger.log("telemetry", "long generation", {
				...crashSnapshot(),
				rss: memory.rss,
				heapUsed: memory.heapUsed,
				heapTotal: memory.heapTotal,
				external: memory.external,
				stderr: ringLogRef?.size ?? 0,
			});
			// Страховка от V8 OOM: не даём процессу умереть через abort()
			// и оставить терминал сломанным. Успеваем записать crash-dump.
			const heapLimitMb = Number(process.env.SHIGMA_HEAP_LIMIT_MB ?? "1500");
			if (Number.isFinite(heapLimitMb) && heapLimitMb > 0 && memory.heapUsed >= heapLimitMb * 1024 * 1024) {
				fatal(
					"heapGuard",
					new Error(`heapUsed ${Math.round(memory.heapUsed / 1024 / 1024)} MB exceeded SHIGMA_HEAP_LIMIT_MB=${heapLimitMb}`),
				);
				return;
			}
		} catch {
			// телеметрия не должна ронять TUI
		}
	}, 10_000);
	telemetryTimer.unref?.();
	cleanupTimers.add(telemetryTimer);

	state = { ...state, session: { ...state.session, branch, cwd: backendCwd } };
	backend.start();
	void backend.setPlanMode?.(planMode).catch((error: unknown) => {
		watchdogLog.push("error", `plan mode sync: ${error instanceof Error ? error.message : String(error)}`);
	});
	void backend.setVibeMode?.(vibeMode).catch((error: unknown) => {
		watchdogLog.push("error", `vibe mode sync: ${error instanceof Error ? error.message : String(error)}`);
	});
	void backend.setPreciseMode?.(preciseMode).catch((error: unknown) => {
		watchdogLog.push("error", `precise mode sync: ${error instanceof Error ? error.message : String(error)}`);
	});
	app.setState(state);
	void applyStartupOptions();
	if (
		backend.name === "mock" &&
		process.env.SHIGMA_MOCK_TODO_TASK !== "1" &&
		process.env.SHIGMA_MOCK_LONG_TURN !== "1" &&
		process.env.SHIGMA_MOCK_STEPS !== "1" &&
		process.env.SHIGMA_MOCK_TOOL_STREAM !== "1" &&
		process.env.SHIGMA_MOCK_STALL !== "1" &&
		process.env.SHIGMA_MOCK_TOKEN_SYNC !== "1" &&
		process.env.SHIGMA_MOCK_STALL_TOOL !== "1" &&
		process.env.SHIGMA_MOCK_STALL_WAIT !== "1" &&
		!args.continueSession &&
		!args.resume
	) {
		backend.sendPrompt("");
	}
	if (args.print) {
		lastTurnStartedAt = Date.now();
		streaming = true;
		backend.sendPrompt(args.print);
	}
	// Test-hook для PTY-теста crash-пути: ошибка уже после входа в alternate screen.
	if (process.env.SHIGMA_TEST_UNHANDLED === "1") {
		setTimeout(() => {
			throw new Error("shigma-code test unhandled exception");
		}, 350);
	}
}

try {
	await main();
} catch (error) {
	cleanupTerminal();
	throw error;
}
