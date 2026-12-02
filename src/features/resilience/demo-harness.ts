#!/usr/bin/env node
/**
 * Изолированный стенд resilience: выделение+Ctrl+C, поиск Ctrl+F, /logs и
 * симуляция падения RPC с рестартом по R. Без App и без omp.
 *
 *   node --experimental-ffi --experimental-strip-types src/features/resilience/demo-harness.ts --mode selection
 */
import {
	BoxRenderable,
	TextRenderable,
	createCliRenderer,
	type CliRenderer,
	type KeyEvent,
	type MouseEvent,
} from "@opentui/core";
import {
	DEFAULT_THEME,
	type LogEntry,
	type RpcFrame,
	type RpcTransport,
	type RpcWorker,
	type ThemeTokens,
	type TranscriptLine,
} from "./types.ts";
import {
	copyText,
	finishSelection,
	performCtrlC,
	resolveCtrlCAction,
	TextSelection,
} from "./selection.ts";
import { RingLog, RpcWatchdog, restartOnSameSession } from "./rpc-watchdog.ts";
import { SearchBarController } from "./transcript-search.ts";
import { LogsModal } from "./ui/logs-modal.ts";
import { SearchBar } from "./ui/search-bar.ts";
import { highlightSegments, styled } from "./ui/styled.ts";

type Mode = "selection" | "search" | "logs" | "crash";

function parseMode(argv: readonly string[]): Mode {
	const index = argv.indexOf("--mode");
	const value = index >= 0 ? argv[index + 1] : "selection";
	return value === "search" || value === "logs" || value === "crash" ? value : "selection";
}

const SELECTION_LINES: TranscriptLine[] = [
	{ text: "   1 │ function hello(name) {", gutter: 6, kind: "assistant", blockId: "a1" },
	{ text: "   2 │   return `hi ${name}`;", gutter: 6, kind: "assistant", blockId: "a1" },
	{ text: "   3 │ }", gutter: 6, kind: "assistant", blockId: "a1" },
	{ text: "   4 │ console.log(hello('world'));", gutter: 6, kind: "assistant", blockId: "a1" },
	{ text: " ● Ran echo hello  (exit 0)", gutter: 0, kind: "tool", blockId: "t1" },
	{ text: "   error: something failed", gutter: 0, kind: "tool", blockId: "t1" },
];

const SEARCH_BLOCKS = [
	{ kind: "user", id: "u1", text: "Почему падает parser? Error: unexpected token" },
	{ kind: "thinking", id: "th1", text: "Надо проверить error в потоке\nвторая строка без совпадения\nтретья строка: ERROR снова", expanded: false },
	{ kind: "tool", id: "t1", name: "bash", args: { command: "grep -n error log.txt" }, output: "1:error one\n2:ok\n3:error three", expanded: false },
	{ kind: "assistant", id: "a1", text: "Исправил error в парсере." },
];

async function main(): Promise<void> {
	const mode = parseMode(process.argv.slice(2));
	const theme: ThemeTokens = DEFAULT_THEME;
	const renderer = await createCliRenderer({
		screenMode: "alternate-screen",
		useMouse: true,
		autoFocus: false,
		backgroundColor: theme.bg,
		exitOnCtrlC: false,
		targetFps: 30,
	});

	const root = new BoxRenderable(renderer, {
		flexDirection: "column",
		width: "100%",
		height: "100%",
		backgroundColor: theme.bg,
		paddingX: 1,
	});
	const title = new TextRenderable(renderer, { content: styled([{ text: `shigma code · resilience · ${mode}`, fg: theme.fg, bold: true }]) });
	const hint = new TextRenderable(renderer, {
		content: styled([
			{
				text:
					mode === "selection"
						? "потяни мышью текст, затем Ctrl+C — копирование без abort/exit"
						: mode === "search"
							? "Ctrl+F — поиск, Enter/Shift+Enter — вперёд/назад, Esc — закрыть"
							: mode === "logs"
								? "/logs или L — кольцевой лог"
								: "R — рестарт на той же сессии · L — логи",
				fg: theme.muted,
			},
		]),
	});
	const transcript = new BoxRenderable(renderer, {
		flexDirection: "column",
		width: "100%",
		backgroundColor: theme.bg,
	});
	const spacer = new BoxRenderable(renderer, { flexGrow: 1, width: "100%", backgroundColor: theme.bg });
	const composer = new TextRenderable(renderer, { content: styled([{ text: "> ", fg: theme.accent }, { text: "▏", fg: theme.accent }]) });
	const status = new TextRenderable(renderer, { content: "", fg: theme.muted });
	root.add(title);
	root.add(hint);
	root.add(transcript);
	root.add(spacer);
	root.add(composer);
	root.add(status);
	renderer.root.add(root);

	let statusText = "";
	const setStatus = (text: string) => {
		statusText = text;
		status.content = styled([{ text, fg: theme.accent }]);
		renderer.requestRender();
	};

	let input = "";
	const renderComposer = () => {
		composer.content = styled([
			{ text: "> ", fg: theme.accent, bold: true },
			{ text: input, fg: theme.fg },
			{ text: "▏", fg: theme.accent },
		]);
		renderer.requestRender();
	};

	// ── selection ───────────────────────────────────────────────────────────
	const selection = new TextSelection();
	let lineTexts: TextRenderable[] = [];
	let streaming = true;
	let copyOnSelect = false;
	const renderSelectionLines = () => {
		const extracted = selection.extract(SELECTION_LINES);
		lineTexts.forEach((textNode, index) => {
			const line = SELECTION_LINES[index]!;
			const spans = extracted.spans.filter((span) => span.row === index);
			const gutter = line.gutter ?? 0;
			let cursor = 0;
			const parts = highlightSegments(line.text, spans).map((segment) => {
				const start = cursor;
				cursor += segment.text.length;
				if (segment.selected) return { text: segment.text, fg: theme.bg, bg: theme.accent };
				return { text: segment.text, fg: start < gutter ? theme.dim : theme.fg };
			});
			textNode.content = styled(parts);
		});
		renderer.requestRender();
	};

	if (mode === "selection") {
		for (const [index, line] of SELECTION_LINES.entries()) {
			const box = new BoxRenderable(renderer, { width: "100%", height: 1, backgroundColor: theme.bg });
			const textNode = new TextRenderable(renderer, { content: line.text, fg: theme.fg, wrapMode: "none", truncate: true });
			box.add(textNode);
			lineTexts.push(textNode);
			const point = (event: MouseEvent) => ({ row: index, col: Math.round(event.x) });
			box.onMouseDown = (event: MouseEvent) => {
				if (process.env.SHIGMA_RES_DEBUG) process.stderr.write(`DOWN x=${event.x} y=${event.y}\n`);
				selection.begin(point(event));
				renderSelectionLines();
			};
			box.onMouseDrag = (event: MouseEvent) => {
				const row = Math.max(0, Math.min(SELECTION_LINES.length - 1, Math.round(event.y) - 2));
				selection.update({ row, col: Math.round(event.x) });
				renderSelectionLines();
			};
			box.onMouseUp = (event: MouseEvent) => {
				const row = Math.max(0, Math.min(SELECTION_LINES.length - 1, Math.round(event.y) - 2));
				selection.finish({ row, col: Math.round(event.x) });
				const result = finishSelection(selection, SELECTION_LINES, {
					copyOnSelect,
					copy: (text) => copyText(text, { env: {} }),
					clear: () => selection.clear(),
				});
				if (result.copied) setStatus(result.status ?? "");
				else setStatus(`selected ${selection.extract(SELECTION_LINES).chars} chars`);
				renderSelectionLines();
			};
			transcript.add(box);
		}
	}

	// ── search ──────────────────────────────────────────────────────────────
	const searchBar = new SearchBar(renderer, theme);
	const search = new SearchBarController(SEARCH_BLOCKS, {
		onChange: (state) => {
			searchBar.setState(state);
			const current = search.search.current;
			if (state.open) {
				setStatus(
					current
						? `match ${state.index + 1}/${state.total}: ${current.kind}/${current.field}${current.collapsed ? " (collapsed)" : ""}`
						: `search: ${state.query}`,
				);
			} else setStatus("search closed");
		},
	});

	// ── logs / crash ────────────────────────────────────────────────────────
	const ring = new RingLog(200);
	for (let index = 0; index < 60; index += 1) {
		ring.push(index % 10 === 0 ? "error" : index % 3 === 0 ? "warn" : "stderr", `omp stderr line ${index}: ${index % 10 === 0 ? "connection reset" : "warming model"}`);
	}
	let logs: LogsModal | undefined;
	const openLogs = () => {
		if (logs) return;
		logs = new LogsModal(renderer, theme, {
			title: "RPC logs",
			entries: ring.entries(),
			onCopy: (text) => copyText(text, { env: {} }),
			onClose: () => {
				logs = undefined;
				setStatus("logs closed");
			},
		});
		setStatus("logs open — Esc закрыть");
	};

	// ── watchdog ────────────────────────────────────────────────────────────
	let watchdog: RpcWatchdog | undefined;
	let worker: RpcWorker | undefined;
	if (mode === "crash") {
		const makeWorker = (id: string): RpcWorker => {
			const listeners = new Set<(frame: RpcFrame) => void>();
			const transport: RpcTransport = {
				send(command) {
					const respond = (data?: unknown) => {
						if (!command.id) return;
						const frame: RpcFrame = { id: command.id, type: "response", command: command.type, success: true, ...(data !== undefined ? { data } : {}) };
						for (const listener of listeners) listener(frame);
					};
					if (command.type === "negotiate_protocol") respond({ protocolVersion: 2 });
					else if (command.type === "get_state") respond({ sessionFile: "/tmp/shigma-session.jsonl", sessionId: id });
					else if (command.type === "open_session") respond({ cancelled: false, resumed: true, sessionFile: "/tmp/shigma-session.jsonl" });
					else if (command.type === "switch_session") respond({ cancelled: false });
					else respond();
				},
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
			};
			return { transport, sessionFile: "/tmp/shigma-session.jsonl", whenReady: Promise.resolve(), async stop() {} };
		};
		worker = makeWorker("1");
		watchdog = new RpcWatchdog({
			log: ring,
			onState: (state) => {
				if (state.status === "ready") setStatus(`RPC connected · restarts ${state.restarts} · session restored`);
				else if (state.status === "starting") setStatus("RPC starting…");
				else if (state.status === "restarting") setStatus("RPC restarting…");
				else setStatus(watchdog!.statusLine());
			},
			restarter: async () => {
				const report = await restartOnSameSession({
					current: worker!,
					start: () => {
						worker = makeWorker("2");
						return worker;
					},
					log: ring,
					timeoutMs: 500,
				});
				return report;
			},
		});
		watchdog.markReady();
		setTimeout(() => {
			watchdog?.handleExit(7, undefined, false);
		}, 500);
	}

	// ── keys ────────────────────────────────────────────────────────────────
	renderer.keyInput.on("keypress", (key: KeyEvent) => {
		if (process.env.SHIGMA_RES_DEBUG) process.stderr.write(`KEY name=${key.name} seq=${JSON.stringify(key.sequence)} ctrl=${key.ctrl} input=${JSON.stringify(input)}\n`);
		if (logs) {
			logs.handleKey(key);
			return;
		}
		if (search.isOpen && !(key.ctrl && key.name === "f")) {
			if (search.handleKey(key)) return;
		}
		if (key.ctrl && key.name === "f") {
			if (search.isOpen) search.close();
			else search.open();
			return;
		}
		if (key.name === "l" && mode !== "selection" && !input) {
			openLogs();
			return;
		}
		if (mode === "crash" && (key.name === "r" || (key.shift && key.name === "r"))) {
			void watchdog?.restart();
			return;
		}
		if (key.ctrl && key.name === "c") {
			const extracted = selection.extract(SELECTION_LINES);
			const action = performCtrlC(
				{ selectionText: extracted.text, isStreaming: streaming, inputText: input },
				{
					copy: (text) => copyText(text, { env: {} }),
					clearSelection: () => selection.clear(),
					abort: () => {
						streaming = false;
					},
					clearInput: () => {
						input = "";
						renderComposer();
					},
					exit: () => setTimeout(() => shutdown(), 50),
					status: setStatus,
				},
			);
			if (action.kind === "copy") renderSelectionLines();
			return;
		}
		// `/logs` и обычный ввод
		if (key.name === "return" || key.name === "enter") {
			if (input.trim() === "/logs") openLogs();
			else if (input.trim()) setStatus(`prompt: ${input.trim()}`);
			input = "";
			renderComposer();
			return;
		}
		if (key.name === "backspace") {
			input = input.slice(0, -1);
			renderComposer();
			return;
		}
		if (key.ctrl || key.meta || key.option) return;
		if (typeof key.sequence === "string" && key.sequence.length === 1 && key.sequence >= " ") {
			input += key.sequence;
			renderComposer();
		}
	});

	function shutdown(): void {
		logs?.close();
		searchBar.destroy();
		watchdog?.dispose();
		renderer.destroy();
		process.exit(0);
	}

	renderComposer();
	setStatus(mode === "selection" ? "готово" : mode === "search" ? "Ctrl+F" : mode === "logs" ? "введи /logs" : "ждём падения RPC…");
	if (mode === "selection") renderSelectionLines();
}

await main();
