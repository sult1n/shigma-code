#!/usr/bin/env node
/**
 * Изолированный стенд модуля управления: fake RPC-транспорт, тестовые JSONL,
 * настоящие OpenTUI-модалки. Запускается без omp и без App первого агента.
 *
 *   node --experimental-ffi --experimental-strip-types \
 *     src/features/management/demo-harness.ts --modal model
 *
 * --modal model|sessions|tree|mcp|settings|extension|autocomplete|none
 * --scenario missing-model|restart
 */
import { createCliRenderer, type KeyEvent } from "@opentui/core";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
	ManagementController,
	RpcActions,
	SettingsStore,
	applyMcpAndRestart,
	DEFAULT_THEME_TOKENS,
	sessionDirForCwd,
	writeJsonAtomic,
	type ExtensionUiResponse,
	type ManagedRpcWorker,
	type McpConfigPaths,
	type McpReconnectResult,
	type RpcCommand,
	type RpcFrame,
	type RpcTransport,
	type SessionTreePayload,
	type ThemeTokens,
} from "./index.ts";
import { styled } from "./ui/styled.ts";
import { setSheetHost } from "./ui/sheet.ts";
import { pasteText } from "../../format/paste.ts";
import { BoxRenderable, TextRenderable } from "@opentui/core";

type Args = {
	modal: "model" | "sessions" | "tree" | "mcp" | "settings" | "extension" | "autocomplete" | "none";
	scenario: "none" | "missing-model" | "restart";
	cwd: string;
	keep: boolean;
};

function parseArgs(argv: readonly string[]): Args {
	const args: Args = { modal: "none", scenario: "none", cwd: process.cwd(), keep: false };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index]!;
		if (arg === "--modal") args.modal = (argv[++index] as Args["modal"]) ?? "none";
		else if (arg === "--scenario") args.scenario = (argv[++index] as Args["scenario"]) ?? "none";
		else if (arg === "--cwd") args.cwd = argv[++index] ?? args.cwd;
		else if (arg === "--keep") args.keep = true;
	}
	return args;
}

// ── fake transport ──────────────────────────────────────────────────────────

type FakeState = {
	sessionFile: string;
	sessionId: string;
	model: { provider: string; id: string };
	thinkingLevel: string;
};

class FakeTransport implements RpcTransport {
	readonly commands: RpcCommand[] = [];
	readonly uiResponses: ExtensionUiResponse[] = [];
	private listeners = new Set<(frame: RpcFrame) => void>();
	private stopped = false;
	private readonly onCommand: (command: RpcCommand) => void;
	readonly state: FakeState;
	private readonly scenario: Args["scenario"];
	private modelRestoreFailed = false;
	private readonly sessions: Array<{ path: string; id: string }>;
	readonly tree: SessionTreePayload;

	constructor(
		state: FakeState,
		scenario: Args["scenario"],
		sessions: Array<{ path: string; id: string }>,
		tree: SessionTreePayload,
		onCommand: (command: RpcCommand) => void,
	) {
		this.state = state;
		this.scenario = scenario;
		this.sessions = sessions;
		this.tree = tree;
		this.onCommand = onCommand;
		setTimeout(() => {
			if (this.stopped) return;
			this.emit({ type: "ready", protocolVersion: 1, supportedProtocolVersions: [1, 2], maxFrameBytes: 1_048_576 });
			this.emit({
				type: "available_commands_update",
				commands: [
					{ name: "deploy", source: "skill", description: "Задеплоить проект" },
					{ name: "review", source: "mcp", description: "MCP prompt для ревью" },
				],
			});
		}, 30);
	}

	subscribe(listener: (frame: RpcFrame) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	emit(frame: RpcFrame): void {
		for (const listener of this.listeners) listener(frame);
	}

	stop(): void {
		this.stopped = true;
	}

	send(command: RpcCommand): void {
		if (this.stopped) return;
		this.commands.push(command);
		this.onCommand(command);
		const id = command.id;
		const commandType = command.type;
		if (commandType === "extension_ui_response") {
			this.uiResponses.push(command as unknown as ExtensionUiResponse);
			return;
		}
		const respond = (data?: unknown) => {
			if (id) this.emit({ id, type: "response", command: commandType, success: true, ...(data !== undefined ? { data } : {}) });
		};
		const fail = (message: string, code?: string) => {
			if (id) this.emit({ id, type: "response", command: commandType, success: false, error: message, ...(code ? { code } : {}) });
		};

		switch (commandType) {
			case "negotiate_protocol":
				respond({ protocolVersion: 2 });
				return;
			case "get_state":
				respond({
					model: { provider: this.state.model.provider, id: this.state.model.id, name: "Demo Model" },
					thinkingLevel: this.state.thinkingLevel,
					autoCompactionEnabled: true,
					sessionFile: this.state.sessionFile,
					sessionId: this.state.sessionId,
					messageCount: 4,
					contextUsage: { tokens: 1200, contextWindow: 200000, percent: 0.6 },
				});
				return;
			case "get_model_picker": {
				const query = typeof command.query === "string" ? command.query : "";
				if (query.startsWith("@")) {
					respond({
						rows: [
							{ provider: "demo", id: "demo-model", name: "Demo Model", role: "main", thinkingLevel: "high", current: true },
							{ provider: "other", id: "vision", name: "Vision", role: "vision" },
						],
						recent: 0,
						total: 2,
					});
					return;
				}
				respond({
					rows: [
						{
							provider: "demo",
							id: "demo-model",
							name: "Demo Model",
							current: true,
							roles: [{ role: "main", label: "main" }],
							thinking: ["off", "low", "medium", "high"],
							thinkingLevel: this.state.thinkingLevel,
						},
						{
							provider: "demo",
							id: "alt-model",
							name: "Alt Model",
							thinking: ["off", "low", "high"],
							thinkingLevel: "low",
						},
						{
							provider: "other",
							id: "vision-model",
							name: "Vision Model",
							roles: [{ role: "vision", label: "vision" }],
							thinking: ["off", "high"],
							thinkingLevel: "off",
						},
						{ provider: "other", id: "tiny-model", name: "Tiny Local", overContext: true },
					],
					recent: 1,
					total: 4,
				});
				return;
			}
			case "set_model":
				if (command.provider === "other" && command.modelId === "missing") {
					fail("Model not found: other/missing");
					return;
				}
				this.state.model = { provider: String(command.provider), id: String(command.modelId) };
				if (typeof command.thinkingLevel === "string") this.state.thinkingLevel = command.thinkingLevel;
				respond({ provider: this.state.model.provider, id: this.state.model.id, name: "Chosen Model" });
				return;
			case "set_thinking_level":
				this.state.thinkingLevel = String(command.level);
				respond();
				return;
			case "get_available_commands":
				respond({
					commands: [
						{ name: "deploy", source: "skill", description: "Задеплоить проект" },
						{ name: "review", source: "mcp", description: "MCP prompt для ревью" },
					],
				});
				return;
			case "get_tree":
				respond(this.tree);
				return;
			case "get_entries":
				respond({ entries: entriesFromTree(this.tree.tree), leafId: this.tree.leafId });
				return;
			case "navigate_tree": {
				const entryId = String(command.entryId);
				const found = findEntry(this.tree.tree, entryId);
				if (!found) {
					fail("entry not found", "entry_not_found");
					return;
				}
				if (command.summarize === true) {
					respond({ cancelled: false, editorText: messageText(found.entry) || undefined });
					return;
				}
				respond({ cancelled: false, ...(messageText(found.entry) ? { editorText: messageText(found.entry) } : {}) });
				return;
			}
			case "set_label":
				respond();
				return;
			case "open_session":
			case "switch_session":
				if (this.scenario === "missing-model" && !this.modelRestoreFailed) {
					this.modelRestoreFailed = true;
					fail("Could not restore model ghost/model");
					return;
				}
				if (commandType === "switch_session") this.state.sessionFile = String(command.sessionPath);
				else {
					const newest = this.sessions[0];
					if (newest) {
						this.state.sessionFile = newest.path;
						this.state.sessionId = newest.id;
					}
				}
				respond({ cancelled: false, resumed: true, sessionId: this.state.sessionId, sessionFile: this.state.sessionFile });
				return;
			case "new_session":
				respond({ cancelled: false });
				return;
			case "fork":
				respond({ cancelled: false });
				return;
			case "compact":
				respond({ tokensBefore: 1000, tokensAfter: 200 });
				return;
			case "clear_context":
				respond({ droppedCount: 4 });
				return;
			case "export_html":
				respond({ path: "/tmp/shigma-session.html" });
				return;
			case "handoff":
				respond({ savedPath: "/tmp/handoff.jsonl" });
				return;
			case "set_auto_compaction":
			case "set_auto_retry":
				respond();
				return;
			case "get_available_thinking_levels":
				respond({ levels: ["off", "low", "medium", "high"] });
				return;
			default:
				respond();
		}
	}
}

// ── фикстуры ────────────────────────────────────────────────────────────────

function messageEntry(id: string, parentId: string | null, role: "user" | "assistant", text: string, timestamp: string) {
	return {
		type: "message" as const,
		id,
		parentId,
		timestamp,
		message: { role, content: [{ type: "text", text }], timestamp: Date.parse(timestamp) },
	};
}

function demoTree(): SessionTreePayload {
	const t = "2026-12-01T10:00:00.000Z";
	const user1 = messageEntry("u1", null, "user", "Сделай фичу", t);
	const a1 = messageEntry("a1", "u1", "assistant", "План готов", "2026-12-01T10:01:00.000Z");
	const u2 = messageEntry("u2", "a1", "user", "Подход A", "2026-12-01T10:02:00.000Z");
	const a2 = messageEntry("a2", "u2", "assistant", "A готово", "2026-12-01T10:03:00.000Z");
	const u3 = messageEntry("u3", "a1", "user", "Подход B", "2026-12-01T10:04:00.000Z");
	const tree = [
		{
			entry: user1,
			children: [
				{
					entry: a1,
					children: [
						{ entry: u2, children: [{ entry: a2, children: [] }], label: "milestone" },
						{ entry: u3, children: [] },
					],
				},
			],
		},
	];
	return { tree, leafId: "a2" };
}

function entriesFromTree(tree: SessionTreePayload["tree"]): unknown[] {
	const out: unknown[] = [];
	const walk = (nodes: typeof tree) => {
		for (const node of nodes) {
			out.push(node.entry);
			walk(node.children);
		}
	};
	walk(tree);
	return out;
}

function findEntry(tree: SessionTreePayload["tree"], id: string): { entry: { message?: { content?: unknown } } } | undefined {
	for (const node of tree) {
		if (node.entry.id === id) return node as never;
		const found = findEntry(node.children, id);
		if (found) return found;
	}
	return undefined;
}

function messageText(entry: { message?: { content?: unknown } }): string {
	const content = entry.message?.content;
	if (typeof content === "string") return content;
	if (Array.isArray(content)) return content.map((block) => (block && typeof block === "object" ? String((block as { text?: string }).text ?? "") : "")).join(" ");
	return "";
}

function createDemoSessions(root: string, cwd: string): Array<{ path: string; id: string }> {
	const dir = sessionDirForCwd(cwd, root);
	mkdirSync(dir, { recursive: true });
	const out: Array<{ path: string; id: string }> = [];
	const titles = ["Рефакторинг авторизации", "Починить MCP-сервер", "Дерево веток и summary"];
	titles.forEach((title, index) => {
		const id = `01a2demo-0000-7000-8000-00000000000${index}`;
		const timestamp = `2026-12-01T1${index}:00:00.000Z`;
		const path = join(dir, `${timestamp.replace(/[:.]/g, "-")}_${id}.jsonl`);
		const lines: string[] = [];
		if (index === 0) {
			lines.push(JSON.stringify({ type: "title", v: 1, title, updatedAt: timestamp, pad: " ".repeat(80) }));
		}
		lines.push(JSON.stringify({ type: "session", version: 3, id, timestamp, cwd }));
		lines.push(JSON.stringify({ type: "model_change", id: `m${index}`, parentId: null, timestamp, model: "demo/demo-model" }));
		lines.push(JSON.stringify(messageEntry(`u${index}`, `m${index}`, "user", title, timestamp)));
		lines.push(
			JSON.stringify(
				messageEntry(`a${index}`, `u${index}`, "assistant", "Готово, проверь.", new Date(Date.parse(timestamp) + 60_000).toISOString()),
			),
		);
		writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
		out.push({ path, id });
	});
	out.reverse();
	return out;
}

function createDemoMcp(root: string): McpConfigPaths {
	const paths: McpConfigPaths = {
		user: join(root, "user", "mcp.json"),
		userCompat: join(root, "user", ".mcp.json"),
		project: join(root, "project", ".omp", "mcp.json"),
		projectCompat: join(root, "project", ".omp", ".mcp.json"),
		root: join(root, "project", "mcp.json"),
		rootDot: join(root, "project", ".mcp.json"),
	};
	writeJsonAtomic(paths.project, {
		mcpServers: {
			beta: { type: "stdio", command: "beta-mcp", enabled: false },
			gamma: { type: "stdio", command: "gamma-mcp" },
		},
	});
	writeJsonAtomic(paths.user, {
		mcpServers: { alpha: { type: "stdio", command: "alpha-mcp" } },
		disabledServers: ["gamma"],
	});
	return paths;
}

// ── app ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
	const args = parseArgs(process.argv.slice(2));
	const tempRoot = join(tmpdir(), `shigma-management-demo-${process.pid}`);
	mkdirSync(tempRoot, { recursive: true });
	const sessionsRoot = join(tempRoot, "sessions");
	const sessions = createDemoSessions(sessionsRoot, args.cwd);
	const mcpPaths = createDemoMcp(join(tempRoot, "mcp"));
	const tree = demoTree();
	const state: FakeState = {
		sessionFile: sessions[0]?.path ?? join(sessionsRoot, "demo.jsonl"),
		sessionId: sessions[0]?.id ?? "demo",
		model: { provider: "demo", id: "demo-model" },
		thinkingLevel: "medium",
	};

	const theme: ThemeTokens = DEFAULT_THEME_TOKENS;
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
	const header = new TextRenderable(renderer, { content: "", fg: theme.accent });
	const hint = new TextRenderable(renderer, {
		content: styled([
			{ text: "management demo", fg: theme.accent, bold: true },
			{ text: " · Alt+P модель · /model /sessions /tree /mcp /settings", fg: theme.muted },
		]),
	});
	const spacer = new BoxRenderable(renderer, { flexGrow: 1, flexShrink: 1, minHeight: 0, width: "100%", backgroundColor: theme.bg });
	const sheet = new BoxRenderable(renderer, { flexDirection: "column", width: "100%", flexShrink: 0, backgroundColor: theme.surface });
	const composer = new TextRenderable(renderer, { content: "> ", fg: theme.accent });
	const notice = new TextRenderable(renderer, { content: "", fg: theme.muted });
	root.add(header);
	root.add(hint);
	root.add(spacer);
	root.add(sheet);
	root.add(composer);
	root.add(notice);
	setSheetHost(sheet);
	renderer.root.add(root);

	const setNotice = (message: string) => {
		notice.content = styled([{ text: message, fg: theme.accent }]);
		renderer.requestRender();
	};

	let worker: ManagedRpcWorker;
	let transport: FakeTransport;
	const makeWorker = (): ManagedRpcWorker => {
		const nextTransport = new FakeTransport(state, args.scenario, sessions, tree, (command) => {
			if (command.type === "set_model") setNotice(`model: ${String(command.provider)}/${String(command.modelId)}`);
		});
		transport = nextTransport;
		return {
			transport: nextTransport,
			whenReady: Promise.resolve(),
			sessionFile: state.sessionFile,
			async stop() {
				nextTransport.stop();
			},
		};
	};
	worker = makeWorker();
	let actions = new RpcActions(worker.transport, { name: "demo" });

	const settings = new SettingsStore({ theme: "claude-dark" });
	const onMcpReconnect = async (): Promise<McpReconnectResult> => {
		const result = await applyMcpAndRestart({
			current: worker,
			start: () => {
				worker = makeWorker();
				return worker;
			},
			paths: mcpPaths,
			sessionFile: state.sessionFile,
			timeoutMs: 500,
			readyTimeoutMs: 2000,
			log: (message) => setNotice(message),
		});
		actions = result.actions;
		return { snapshot: result.snapshot, activeCount: result.activeCount, durationMs: result.durationMs, sessionRestored: result.sessionRestored };
	};

	const controller = new ManagementController({
		renderer,
		theme,
		actions,
		settings,
		cwd: args.cwd,
		sessionsRoot,
		mcpPaths,
		themes: ["claude-dark", "tokyo-night", "catppuccin", "gruvbox"],
		onNotice: setNotice,
		onEditorText: (text) => {
			input = text;
			renderInput();
		},
		onTheme: (name) => setNotice(`Theme: ${name}`),
		onSessionChanged: () => setNotice("New session started"),
		onMcpReconnect,
	});

	let input = "";
	const renderInput = () => {
		composer.content = styled([
			{ text: "> ", fg: theme.accent, bold: true },
			{ text: input, fg: theme.fg },
			{ text: "▏", fg: theme.accent },
		]);
		header.content = styled([
			{ text: `shigma management · ${args.modal}`, fg: theme.fg, bold: true },
		]);
		renderer.requestRender();
	};
	renderInput();

	renderer.keyInput.on("paste", (event) => {
		event.preventDefault();
		event.stopPropagation();
		if (controller.handlePaste(event)) {
			controller.setInputText(input);
			return;
		}
		input += pasteText(event.bytes);
		renderInput();
		controller.setInputText(input);
		controller.onInputChanged(input);
	});

	renderer.keyInput.on("keypress", (key: KeyEvent) => {
		if (process.env.SHIGMA_DEMO_DEBUG) {
			process.stderr.write(`KEY name=${key.name} seq=${JSON.stringify(key.sequence)} ctrl=${key.ctrl} input=${JSON.stringify(input)} ac=${Boolean(controller.activeModal)}\n`);
		}
		if (controller.handleKey(key)) {
			controller.setInputText(input);
			return;
		}
		if (key.name === "escape" || (key.ctrl && key.name === "c")) {
			shutdown(0);
			return;
		}
		if (key.name === "return" || key.name === "enter") {
			const text = input.trim();
			input = "";
			renderInput();
			if (text.startsWith("/")) {
				const [name, ...rest] = text.slice(1).split(/\s+/);
				void controller.handleSlashCommand(name ?? "", rest.join(" "));
			} else if (text) setNotice(`prompt: ${text}`);
			controller.onInputChanged("");
			return;
		}
		if (key.name === "backspace") {
			input = input.slice(0, -1);
			renderInput();
			controller.setInputText(input);
			controller.onInputChanged(input);
			return;
		}
		if (key.ctrl || key.meta || key.option) return;
		if (typeof key.sequence === "string" && key.sequence.length === 1 && key.sequence >= " ") {
			if (process.env.SHIGMA_DEMO_DEBUG) process.stderr.write(`BRANCH printable input=${JSON.stringify(input)} seq=${JSON.stringify(key.sequence)}\n`);
			input += key.sequence;
			renderInput();
			controller.setInputText(input);
			controller.onInputChanged(input);
		}
	});

	function shutdown(code: number): void {
		controller.dispose();
		renderer.destroy();
		if (!args.keep) {
			try {
				rmSync(tempRoot, { recursive: true, force: true });
			} catch {
				// временная папка могла остаться
			}
		}
		process.exit(code);
	}

	// Открыть сценарий после первого кадра.
	setTimeout(() => {
		switch (args.modal) {
			case "model":
				controller.openModel();
				break;
			case "sessions":
				controller.openSessions();
				break;
			case "tree":
				controller.openTree();
				break;
			case "mcp":
				controller.openMcp();
				break;
			case "settings":
				controller.openSettings();
				break;
			case "extension":
				transport.emit({
					type: "extension_ui_request",
					id: "ext-1",
					method: "select",
					title: "Выберите окружение",
					message: "Куда деплоить?",
					options: ["staging", "production", "local"],
					optionDetails: [{ description: "безопасно" }, { description: "осторожно" }, { description: "быстро" }],
				});
				break;
			case "autocomplete":
				setNotice("Набери / или @");
				break;
			default:
				setNotice("Открой /model /sessions /tree /mcp /settings или Alt+P");
		}
	}, 250);

	// Для теста extension_ui_response показываем, что реально ушло в omp.
	setTimeout(() => {
		if (args.modal === "extension") {
			const timer = setInterval(() => {
				const last = transport.uiResponses.at(-1);
				if (last) {
					setNotice(`extension: ${JSON.stringify(last)}`);
					clearInterval(timer);
				}
			}, 100);
			timer.unref?.();
		}
	}, 500);
}

await main();
