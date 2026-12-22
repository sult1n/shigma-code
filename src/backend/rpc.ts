/**
 * OmpRpcBackend: omp --mode rpc-ui по JSONL (protocol v2).
 * Контракт сверен с docs/rpc.md omp 19.6.1 (pin: package.json#ompVersion).
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { BackendEvent, JobInfo, PromptImage, SessionState, SubagentInfo } from "../state/types.ts";
import { normalizeGoalState } from "../state/goal.ts";
import { ThinkTagParser, truncateToolOutput } from "../features/resilience/index.ts";
import type { RpcWatchdog } from "../features/resilience/index.ts";
import type { Backend } from "./types.ts";
import { RpcChunkDecoder } from "./rpc-chunk.ts";
import { summarizeTool } from "../format/tools.ts";

type Frame = Record<string, unknown>;

/** Вложения в формате RPC omp: только type/data/mimeType/detail. */
function rpcImages(images: readonly PromptImage[] | undefined): Array<Record<string, unknown>> | undefined {
	if (!images || images.length === 0) return undefined;
	return images.map((image) => ({
		type: "image",
		data: image.data,
		mimeType: image.mimeType,
		...(image.detail ? { detail: image.detail } : {}),
	}));
}

export type RpcOptions = {
	cwd?: string;
	command?: string;
	args?: string[];
	onUiRequest?: (request: { id: string; kind: string; title?: string; options?: string[]; resolve: (value: unknown) => void }) => void;
	log?: (line: string) => void;
};

const PROTOCOL_VERSION = 2;
/** Защита от бесконечного partial-кадра без \n: дальше буфер сбрасываем. */
const MAX_RPC_BUFFER_BYTES = 16 * 1024 * 1024;

/** Число из number/строки; undefined, если значения нет или оно не число. */
function firstNumber(...values: unknown[]): number | undefined {
	for (const value of values) {
		const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
		if (Number.isFinite(number)) return number;
	}
	return undefined;
}

/** Непустая строка из первого подходящего значения. */
function firstString(...values: unknown[]): string | undefined {
	for (const value of values) {
		if (typeof value === "string" && value.trim()) return value;
	}
	return undefined;
}

/** No-op сообщения компакции, которые omp возвращает как RPC-ошибку. */
export function isCompactionNoOpMessage(message: string): boolean {
	return /nothing to compact|already compacted|nothing to shake|does not take focus instructions|conversation is changing;.*cannot compact/i.test(
		message,
	);
}

/**
 * `CompactionResult` разных версий omp: `summary` бывает строкой или
 * объектом `{ summary, tokensBefore, tokensAfter, method, shortSummary }`.
 * Токены могут лежать и на верхнем уровне.
 */
export function parseCompactionResult(result: unknown): { summary?: string; tokensBefore?: number; tokensAfter?: number } {
	const record = result && typeof result === "object" ? (result as Frame) : {};
	const nested = record.summary && typeof record.summary === "object" ? (record.summary as Frame) : undefined;
	const summary = firstString(record.summary, nested?.summary, record.shortSummary, nested?.shortSummary);
	const tokensBefore = firstNumber(record.tokensBefore, nested?.tokensBefore, record.before, nested?.before);
	const tokensAfter = firstNumber(record.tokensAfter, nested?.tokensAfter, record.after, nested?.after);
	return {
		...(summary ? { summary } : {}),
		...(tokensBefore !== undefined ? { tokensBefore } : {}),
		...(tokensAfter !== undefined ? { tokensAfter } : {}),
	};
}

/** Команда джобы: из args завершившегося bash-вызова. */
function jobCommand(frame: Frame): string {
	const args = (frame.args ?? {}) as Frame;
	return typeof args.command === "string" ? args.command : "background job";
}

/** Фактический размер контекста из usage сообщения: totalTokens или сумма полей. */
function contextTokensFromUsage(raw: unknown): number | undefined {
	const usage = (raw ?? {}) as Frame;
	const total = firstNumber(usage.totalTokens, usage.total);
	if (total !== undefined && total > 0) return total;
	const sum =
		(firstNumber(usage.input) ?? 0) +
		(firstNumber(usage.cacheRead) ?? 0) +
		(firstNumber(usage.cacheWrite) ?? 0) +
		(firstNumber(usage.output) ?? 0);
	return sum > 0 ? sum : undefined;
}

/** Статус джобы omp → внутренний. */
function jobStatus(raw: unknown): JobInfo["status"] {
	const status = String(raw ?? "running");
	if (status === "failed" || status === "error") return "error";
	if (status === "completed" || status === "done" || status === "cancelled" || status === "canceled" || status === "aborted") {
		return "done";
	}
	return "running";
}

/** Конфигурируемые MCP-серверы: RPC не отдаёт список подключений, читаем mcp.json. */
function countMcpServers(cwd: string | undefined): number {
	const home = process.env.HOME ?? "";
	const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(home, ".omp", "agent");
	const candidates = [
		join(agentDir, "mcp.json"),
		cwd ? join(cwd, ".omp", "mcp.json") : "",
		cwd ? join(cwd, ".mcp.json") : "",
	].filter(Boolean);
	const names = new Set<string>();
	for (const path of candidates) {
		try {
			const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
			const servers = parsed.mcpServers;
			if (servers && typeof servers === "object") {
				for (const [name, value] of Object.entries(servers)) {
					if (value && typeof value === "object" && (value as Record<string, unknown>).enabled === false) continue;
					names.add(name);
				}
			}
		} catch {
			// файла нет или он битый — серверов из него нет
		}
	}
	return names.size;
}

export type StreamStallPoll = {
	/** Тишина достигла warnMs, но ещё не abortMs. */
	stalled: boolean;
	/** Тишина достигла abortMs — пора прервать ход (срабатывает один раз). */
	abort: boolean;
	silenceMs: number;
};

/**
 * Детектор зависшего LLM-стрима: считает тишину от последнего токена/тула/
 * субагента/retry. Срабатывает только когда main подтверждает, что идёт
 * чистая генерация без активных тулзов и retry.
 */
export class StreamStallWatchdog {
	readonly warnMs: number;
	readonly abortMs: number;
	private readonly now: () => number;
	private lastStreamActivityAt: number;
	private aborted = false;

	constructor(options: { warnMs?: number; abortMs?: number; now?: () => number } = {}) {
		this.now = options.now ?? Date.now;
		this.warnMs = Math.max(1, Math.floor(options.warnMs ?? 45_000));
		this.abortMs = Math.max(this.warnMs + 1, Math.floor(options.abortMs ?? 90_000));
		this.lastStreamActivityAt = this.now();
	}

	get lastActivityAt(): number {
		return this.lastStreamActivityAt;
	}

	activity(now = this.now()): void {
		this.lastStreamActivityAt = now;
		this.aborted = false;
	}

	reset(now = this.now()): void {
		this.activity(now);
	}

	poll(now = this.now(), eligible = true): StreamStallPoll {
		if (!eligible) {
			// Во время тула/retry пауза таймера не считается; вернувшийся стрим
			// обязан прислать activity() (tool_result/retry_end/delta).
			this.aborted = false;
			return { stalled: false, abort: false, silenceMs: 0 };
		}
		const silenceMs = Math.max(0, now - this.lastStreamActivityAt);
		if (silenceMs >= this.abortMs) {
			if (this.aborted) return { stalled: true, abort: false, silenceMs };
			this.aborted = true;
			return { stalled: true, abort: true, silenceMs };
		}
		return { stalled: silenceMs >= this.warnMs, abort: false, silenceMs };
	}
}

export class OmpRpcBackend implements Backend {
	readonly name = "omp-rpc";
	private child?: ChildProcessWithoutNullStreams;
	private listeners = new Set<(event: BackendEvent) => void>();
	private buffer = "";
	private counter = 0;
	private readonly options: RpcOptions;
	private thinkingByIndex = new Map<number, string>();
	private assistantByIndex = new Map<number, string>();
	/** Стримящиеся аргументы tool call: ключ `messageId:contentIndex`. */
	private toolStreams = new Map<string, { id: string; name: string; rawArgs: string }>();
	private turnStartedAt?: number;
	private lastAssistantId?: string;
	private contextUsed?: number;
	private contextWindow?: number;
	private cacheReadTotal = 0;
	private inputTotal = 0;
	private costTotal = 0;
	private autoCompaction?: boolean;
	private compactionId?: string;
	private compactionMethod?: string;
	private thinkingLevel?: string;
	private modelId?: string;
	private mcpServers = 0;
	private supportsExclude = false;
	/** Желаемое состояние plan mode: переживает рестарт и применяется на ready. */
	private planModeDesired = false;
	/** Желаемое состояние vibe mode: переживает рестарт и применяется на ready. */
	private vibeModeDesired = false;
	/** Желаемое состояние precise mode: переживает рестарт и применяется на ready. */
	private preciseModeDesired = false;
	/** Кольцевой лог/watchdog: ставится снаружи до start(). */
	watchdog?: RpcWatchdog;
	/** Файл текущей сессии из get_state — для рестарта на той же сессии. */
	sessionFile?: string;
	private readonly thinkParser = new ThinkTagParser();
	private readonly chunkDecoder = new RpcChunkDecoder();
	private readyReceived = false;
	/** Идёт auto-retry: до terminal agent_end не закрываем Gen Bar. */
	private retrying = false;
	private retryAttempt = 0;
	/** Пользователь нажал Esc: stopReason:"aborted" не считается ошибкой. */
	private abortRequested = false;
	/** Последняя показанная ошибка хода — для дедупликации message_end/turn_end/agent_end. */
	private lastErrorKey?: string;
	/** Начало пользовательского хода: prompt/agent_start → терминальный agent_end. */
	private runStartedAt?: number;
	/** Сумма output-токенов всех ответов хода. */
	private runOutputTokens = 0;
	/** Активное время стриминга LLM за ход (message_start → message_end). */
	private runStreamMs = 0;
	private streamStartedAt?: number;
	/** `hasPendingAsyncWork` из последнего get_state. */
	private pendingAsyncWork?: boolean;
	private sessionName?: string;
	private sessionId?: string;
	private isSettled?: boolean;
	private isCompacting?: boolean;
	private planModeEnabled?: boolean;
	private goalState?: SessionState["goal"];
	private guidedGoalPending = false;
	private guidedGoalError?: string;
	/** id локального prompt `/guided-goal`: его prompt_result не должен сбрасывать стартовавший ход. */
	private readonly guidedPromptIds = new Set<string>();
	/** Последний итог компакции: подавляет дублирующий notice от error-ответа RPC. */
	private lastCompactionOutcome?: { skipped?: boolean; aborted?: boolean; at: number };
	private fastModeEnabled?: boolean;
	private fastModeActive?: boolean;
	private slowModeSupported?: boolean;
	private slowModeEnabled?: boolean;
	private usageLimit?: SessionState["usageLimit"];
	private continueShortcuts?: boolean;
	private tokensPerSecond?: number;
	/** get_state запрошен после терминального agent_end: можно закрывать джобы. */
	private settleOnState = false;
	private settleStateId?: string;
	/** Известные фоновые джобы: нужны, чтобы закрыть их по get_state.hasPendingAsyncWork=false. */
	private readonly jobs = new Map<
		string,
		{ status: JobInfo["status"]; command: string; startedAt: number; output?: string; type?: string; agentId?: string }
	>();
	private readonly promptPending = new Map<string, { resolve: (data: Frame) => void; reject: (error: Error) => void; timer?: NodeJS.Timeout }>();
	/** id локальных `/plan`, `/vibe` и `/precise`: их prompt_result не должен сбрасывать текущий ход. */
	private readonly modePromptIds = new Set<string>();
	/** Команда `resume` (авто-перегенерация после stall): ждём ответа по id. */
	private readonly resumePending = new Map<string, { resolve: () => void; reject: (error: Error) => void; timer?: NodeJS.Timeout }>();
	/** Подавляем stopReason:"aborted" от внутреннего abort внутри omp resume. */
	private stallResume = false;
	private disposed = false;
	/** Последняя активность LLM/тула/субагента/retry для диагностики stall. */
	private lastStreamActivityAt = Date.now();

	noteStreamActivity(): void {
		this.lastStreamActivityAt = Date.now();
	}

	constructor(options: RpcOptions = {}) {
		this.options = options;
	}

	start(): void {
		this.chunkDecoder.reset();
		this.readyReceived = false;
		this.retrying = false;
		this.retryAttempt = 0;
		this.abortRequested = false;
		this.lastErrorKey = undefined;
		this.resetRun();
		const command =
			this.options.command ??
			process.env.OMP_BIN ??
			(existsSync(join(homedir(), ".local", "bin", "omp")) ? join(homedir(), ".local", "bin", "omp") : "omp");
		const args = this.options.args ?? ["--mode", "rpc-ui"];
		if (this.options.cwd) args.push("--cwd", this.options.cwd);
		const child = spawn(command, args, {
			cwd: this.options.cwd,
			env: { ...process.env, PI_NO_TITLE: "1" },
			stdio: ["pipe", "pipe", "pipe"],
		});
		this.child = child;
		this.options.log?.(`omp spawn: pid=${child.pid ?? "?"} command=${command} args=${args.join(" ")}`);
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => this.onData(chunk));
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk: string) => {
			this.watchdog?.noteStderr(String(chunk));
			this.options.log?.(String(chunk).trimEnd());
		});
		child.on("error", (error) => {
			this.watchdog?.log.push("error", `omp spawn/stream error: ${error.message}`);
			if (!this.disposed) this.emit({ type: "notice", level: "error", text: `omp error: ${error.message}` });
		});
		child.stdin.on("error", (error) => this.watchdog?.log.push("warn", `omp stdin: ${error.message}`));
		child.stdout.on("error", (error) => this.watchdog?.log.push("warn", `omp stdout: ${error.message}`));
		child.stderr.on("error", (error) => this.watchdog?.log.push("warn", `omp stderr: ${error.message}`));
		child.on("exit", (code, signal) => {
			if (this.disposed) return;
			this.options.log?.(`omp exit: code=${code ?? "null"} signal=${signal ?? "none"}`);
			this.watchdog?.handleExit(code, signal ?? undefined, false);
			this.emit({ type: "notice", level: code === 0 ? "info" : "error", text: `omp exited (code ${code})` });
		});
		this.watchdog?.markSpawned();
		this.options.log?.(`send negotiate_protocol v${PROTOCOL_VERSION}`);
		this.send({ type: "negotiate_protocol", protocolVersion: PROTOCOL_VERSION });
	}

	onEvent(listener: (event: BackendEvent) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	sendPrompt(text: string, images?: readonly PromptImage[]): void {
		this.turnStartedAt = Date.now();
		this.resetRun();
		this.beginRun(this.turnStartedAt);
		this.retrying = false;
		this.retryAttempt = 0;
		this.abortRequested = false;
		this.stallResume = false;
		this.lastErrorKey = undefined;
		const payload = rpcImages(images);
		this.send({ type: "prompt", message: text, ...(payload ? { images: payload } : {}), id: this.nextId("prompt") });
	}

	/**
	 * `follow_up`: omp копит промпт и отдаёт модели сразу после текущего хода.
	 * Показывается чипом из `queue_update`, отправка — без ожидания ответа.
	 */
	queuePrompt(text: string, images?: readonly PromptImage[]): void {
		const payload = rpcImages(images);
		this.send({ type: "follow_up", message: text, ...(payload ? { images: payload } : {}), id: this.nextId("follow_up") });
	}

	/** `steer`: вклинить сообщение в текущий ход после ближайшего tool call. */
	steerPrompt(text: string, images?: readonly PromptImage[]): void {
		const payload = rpcImages(images);
		this.send({ type: "steer", message: text, ...(payload ? { images: payload } : {}), id: this.nextId("steer") });
	}

	/** Slash-команда: omp сам решает, локальная она или запускает агента. */
	runPrompt(text: string, onId?: (id: string) => void): Promise<Record<string, unknown>> {
		const id = this.nextId("prompt");
		onId?.(id);
		this.turnStartedAt = Date.now();
		this.resetRun();
		this.beginRun(this.turnStartedAt);
		this.retrying = false;
		this.retryAttempt = 0;
		this.abortRequested = false;
		this.lastErrorKey = undefined;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				if (!this.promptPending.delete(id)) return;
				reject(new Error("prompt timeout"));
			}, 30_000);
			timer.unref?.();
			this.promptPending.set(id, { resolve: (data) => resolve({ ...(data as Record<string, unknown>), id }), reject, timer });
			this.send({ type: "prompt", message: text, id });
		});
	}

	/** Включить/выключить plan mode через локальную команду расширения `/plan`. */
	setPlanMode(enabled: boolean): Promise<void> {
		this.planModeDesired = enabled;
		if (!this.readyReceived) return Promise.resolve();
		return this.syncModeCommand("plan", enabled);
	}

	/** Включить/выключить vibe mode через локальную команду расширения `/vibe`. */
	setVibeMode(enabled: boolean): Promise<void> {
		this.vibeModeDesired = enabled;
		if (!this.readyReceived) return Promise.resolve();
		return this.syncModeCommand("vibe", enabled);
	}

	/** Включить/выключить precise mode через локальную команду расширения `/precise`. */
	setPreciseMode(enabled: boolean): Promise<void> {
		this.preciseModeDesired = enabled;
		if (!this.readyReceived) return Promise.resolve();
		return this.syncModeCommand("precise", enabled);
	}

	/** `/guided-goal [objective]`: локальная команда расширения запускает hidden interview. */
	async startGuidedGoal(initial: string): Promise<void> {
		const trimmed = initial.trim();
		const message = trimmed ? `/guided-goal ${trimmed}` : "/guided-goal";
		this.guidedGoalPending = true;
		this.guidedGoalError = undefined;
		try {
			const result = await this.runPrompt(message, (id) => this.guidedPromptIds.add(id));
			const errorRecord = result.error && typeof result.error === "object" ? (result.error as Frame) : undefined;
			const errorText =
				this.guidedGoalError ??
				firstString(
					typeof result.error === "string" ? result.error : undefined,
					errorRecord?.message as string | undefined,
					typeof result.errorMessage === "string" ? result.errorMessage : undefined,
				);
			if (errorText) throw new Error(errorText);
			if (result.status === "error") throw new Error("Guided goal failed");
		} catch (error) {
			this.turnStartedAt = undefined;
			this.resetRun();
			throw error;
		} finally {
			this.guidedGoalPending = false;
			this.guidedGoalError = undefined;
		}
	}

	private syncModeCommand(mode: "plan" | "vibe" | "precise", enabled: boolean): Promise<void> {
		const id = this.nextId(mode);
		this.modePromptIds.add(id);
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				if (!this.promptPending.delete(id)) return;
				this.modePromptIds.delete(id);
				reject(new Error(`${mode} mode timeout`));
			}, 10_000);
			timer.unref?.();
			this.promptPending.set(id, {
				resolve: () => {
					// Нативный plan mode меняет состояние уже после ответа `/plan`;
					// просим get_state, чтобы UI получил настоящий planModeEnabled.
					this.send({ type: "get_state", id: this.nextId("state") });
					resolve();
				},
				reject: (error) => {
					this.modePromptIds.delete(id);
					reject(error);
				},
				timer,
			});
			this.send({ type: "prompt", message: `/${mode} ${enabled ? "on" : "off"}`, id });
		});
	}

	/** `resume`: прервать зависший ход и попросить модель продолжить/перегенерировать ответ. */
	resume(): Promise<void> {
		const id = this.nextId("resume");
		this.stallResume = true;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				if (!this.resumePending.delete(id)) return;
				this.stallResume = false;
				reject(new Error("resume timeout"));
			}, 10_000);
			timer.unref?.();
			this.resumePending.set(id, {
				resolve: () => resolve(),
				reject: (error) => {
					this.stallResume = false;
					reject(error);
				},
				timer,
			});
			this.send({ type: "resume", id });
		});
	}

	abort(): void {
		this.abortRequested = true;
		this.stallResume = false;
		this.turnStartedAt = undefined;
		// runStartedAt не сбрасываем: терминальный agent_end после Esc должен
		// показать реальное время хода, а не 0ms.
		this.send({ type: "abort", id: this.nextId("abort") });
	}

	/** `!cmd` → bash (excludeFromContext:false), `!!cmd` → true, если хост поддерживает. */
	shell(command: string, options: { excludeFromContext: boolean }): void {
		const id = this.nextId("shell");
		if (options.excludeFromContext && !this.supportsExclude) {
			const text = "omp does not support bash excludeFromContext";
			this.emit({ type: "notice", level: "warn", text });
			this.emit({ type: "shell_result", id, ok: false, output: text });
			return;
		}
		this.shellIds.set(id, command);
		this.emit({
			type: "tool_call",
			id,
			name: "bash",
			args: { command, shell: true, excludeFromContext: options.excludeFromContext },
		});
		this.send({ type: "bash", command, excludeFromContext: options.excludeFromContext, id });
	}

	abortShell(): void {
		this.send({ type: "abort_bash", id: this.nextId("abort_bash") });
	}

	/** `abort_and_restore_queue`: отменяет ход и возвращает очередь для инпута. */
	async restoreQueue(): Promise<{ steering: string[]; followUp: string[] } | undefined> {
		const id = this.nextId("restore");
		return new Promise((resolve) => {
			this.queuePending.set(id, resolve);
			this.send({ type: "abort_and_restore_queue", id });
		});
	}

	/** Откат: navigate_tree двигает лист на родителя промпта и отдаёт editorText. */
	async rewind(entryId: string): Promise<string | undefined> {
		const id = this.nextId("rewind");
		return new Promise((resolve) => {
			this.rewindPending.set(id, resolve);
			this.send({ type: "navigate_tree", entryId, id });
		});
	}

	/** Слэш-команды, которые есть в протоколе omp. */
	async slash(name: string, argument: string): Promise<void> {
		switch (name) {
			case "compact":
				this.send({
					type: "compact",
					...(argument.trim() ? { customInstructions: argument } : {}),
					id: this.nextId("compact"),
				});
				return;
			case "new":
				this.send({ type: "new_session", id: this.nextId("new") });
				return;
			case "clear":
				this.send({ type: "clear_context", id: this.nextId("clear") });
				return;
			case "model":
			case "models": {
				this.send({ type: "get_model_picker", query: argument || undefined, id: this.nextId("picker") });
				return;
			}
			case "thinking":
				if (argument.trim()) this.send({ type: "set_thinking_level", level: argument.trim(), id: this.nextId("thinking") });
				else this.send({ type: "cycle_thinking_level", id: this.nextId("thinking") });
				return;
			case "fork":
				this.send({ type: "fork", id: this.nextId("fork") });
				return;
			case "handoff":
				this.send({ type: "handoff", customInstructions: argument || undefined, id: this.nextId("handoff") });
				return;
			case "export":
				this.send({ type: "export_html", outputPath: argument || undefined, id: this.nextId("export") });
				return;
			case "sessions":
				this.send({ type: "get_entries", id: this.nextId("entries") });
				return;
			default:
				this.emit({ type: "notice", level: "warn", text: `/${name} is not supported` });
		}
	}

	debugStats(): Record<string, unknown> {
		return {
			backend: "omp-rpc",
			pid: this.child?.pid,
			bufferBytes: Buffer.byteLength(this.buffer, "utf8"),
			pendingPrompts: this.promptPending.size,
			disposed: this.disposed,
			lastStreamActivityAt: this.lastStreamActivityAt,
		};
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.chunkDecoder.reset();
		this.options.log?.("omp dispose");
		for (const pending of this.promptPending.values()) {
			if (pending.timer) clearTimeout(pending.timer);
			pending.reject(new Error("backend disposed"));
		}
		this.promptPending.clear();
		this.listeners.clear();
		const child = this.child;
		if (!child) return;
		try {
			child.stdin.end();
		} catch {
			// поток мог уже закрыться
		}
		child.kill("SIGTERM");
		setTimeout(() => {
			if (!child.killed) child.kill("SIGKILL");
		}, 500).unref?.();
	}

	// ── транспорт ─────────────────────────────────────────────────────────────

	private nextId(prefix: string): string {
		this.counter += 1;
		return `${prefix}-${this.counter}`;
	}

	private send(frame: Frame): void {
		const stdin = this.child?.stdin;
		if (!stdin || !stdin.writable || stdin.destroyed) return;
		try {
			stdin.write(`${JSON.stringify(frame)}\n`);
		} catch (error) {
			// omp мог умереть между проверкой writable и write: EPIPE не должен
			// вылетать из обработчика stdout и ронять TUI.
			this.options.log?.(`omp stdin write failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private emit(event: BackendEvent): void {
		for (const listener of this.listeners) listener(event);
	}

	/** JSONL без потерь: буфер режем по \n, хвост оставляем. */
	private onData(chunk: string): void {
		this.buffer += chunk;
		if (Buffer.byteLength(this.buffer, "utf8") > MAX_RPC_BUFFER_BYTES) {
			this.options.log?.(`rpc buffer overflow: dropped ${Buffer.byteLength(this.buffer, "utf8")} bytes`);
			this.buffer = "";
			return;
		}
		let index = this.buffer.indexOf("\n");
		while (index >= 0) {
			const line = this.buffer.slice(0, index).trim();
			this.buffer = this.buffer.slice(index + 1);
			if (line) this.onFrame(line);
			index = this.buffer.indexOf("\n");
		}
	}

	/** Транспорт для resilience-рестартера: сырые кадры + отправка. */
	get transport(): { send: (frame: Record<string, unknown>) => void; subscribe: (listener: (frame: Frame) => void) => () => void } {
		return {
			send: (frame) => this.send(frame),
			subscribe: (listener) => {
				this.rawListeners.add(listener);
				return () => this.rawListeners.delete(listener);
			},
		};
	}

	/** Остановка для рестартера. */
	async stop(): Promise<void> {
		this.dispose();
	}

	private onFrame(line: string): void {
		let frame: Frame;
		try {
			frame = JSON.parse(line) as Frame;
		} catch {
			this.options.log?.(`bad frame: ${line.slice(0, 120)}`);
			return;
		}
		if (frame.type === "rpc_chunk" && !this.readyReceived) {
			this.handleFrame({ type: "error", code: "rpc_chunk", message: "rpc chunk received before ready" });
			return;
		}
		let complete: Frame | undefined;
		try {
			complete = this.chunkDecoder.push(frame);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.options.log?.(`rpc chunk decode failed: ${message}`);
			this.watchdog?.log.push("error", `rpc chunk decode failed: ${message}`);
			// Даём RpcActions шанс сразу отклонить pending-запросы, не ждать 60s.
			this.handleFrame({ type: "error", code: "rpc_chunk", message });
			return;
		}
		if (!complete) return;
		this.handleFrame(complete);
	}

	private handleFrame(frame: Frame): void {
		this.watchdog?.noteFrame(frame as never);
		for (const listener of this.rawListeners) listener(frame);
		const type = String(frame.type ?? "");
		if (
			type === "message_start" ||
			type === "message_end" ||
			type === "message_update" ||
			type === "tool_execution_start" ||
			type === "tool_execution_update" ||
			type === "tool_execution_end" ||
			type.startsWith("subagent_") ||
			type === "auto_retry_start" ||
			type === "auto_retry_end" ||
			type === "retry_fallback_applied" ||
			type === "retry_fallback_succeeded"
		) {
			this.noteStreamActivity();
		}
		switch (type) {
			case "ready":
				this.options.log?.("omp: ready");
				this.readyReceived = true;
				this.chunkDecoder.setLimits(
					typeof frame.maxFrameBytes === "number" ? frame.maxFrameBytes : undefined,
					typeof frame.maxReassembledFrameBytes === "number" ? frame.maxReassembledFrameBytes : undefined,
				);
				this.supportsExclude = frame.supportsBashExcludeFromContext === true;
				this.mcpServers = countMcpServers(this.options.cwd);
				// Живые кадры субагентов: без подписки omp их не шлёт.
				this.send({ type: "set_subagent_subscription", level: "events", id: this.nextId("subagents") });
				// Просим дельты без полного partial в message_update: старые omp
				// просто вернут ошибку, которую handleResponse игнорирует.
				this.send({ type: "set_event_filter", events: null, messageUpdates: "delta", id: this.nextId("filter") });
				// Каталог слэш-команд/скиллов/MCP-промптов: некоторые версии omp
				// не пушат его сами, поэтому просим явно.
				this.send({ type: "get_available_commands", id: this.nextId("commands") });
				this.send({ type: "get_state", id: this.nextId("state") });
				if (this.planModeDesired) {
					void this.syncModeCommand("plan", true).catch((error: unknown) => {
						this.options.log?.(`plan mode sync failed: ${error instanceof Error ? error.message : String(error)}`);
					});
				}
				if (this.vibeModeDesired) {
					void this.syncModeCommand("vibe", true).catch((error: unknown) => {
						this.options.log?.(`vibe mode sync failed: ${error instanceof Error ? error.message : String(error)}`);
					});
				}
				if (this.preciseModeDesired) {
					void this.syncModeCommand("precise", true).catch((error: unknown) => {
						this.options.log?.(`precise mode sync failed: ${error instanceof Error ? error.message : String(error)}`);
					});
				}
				return;
			case "message_start": {
				const message = (frame.message ?? {}) as Frame;
				if (message.role !== "assistant") return;
				this.beginRun();
				if (this.streamStartedAt === undefined) this.streamStartedAt = Date.now();
				this.emit({ type: "stream_activity", at: Date.now() });
				return;
			}
			case "message_end":
				this.handleMessageEnd(frame);
				return;
			case "message_update":
				this.handleMessageUpdate(frame);
				return;
			case "tool_execution_start": {
				const toolId = String(frame.toolCallId ?? this.nextId("tool"));
				if (this.seenTools.has(toolId)) return;
				this.seenTools.add(toolId);
				this.emit({
					type: "tool_call",
					id: String(frame.toolCallId ?? this.nextId("tool")),
					name: String(frame.toolName ?? "tool"),
					args: frame.args ?? {},
				});
				return;
			}
			case "tool_execution_update": {
				const partial = (frame.partialResult ?? {}) as Record<string, unknown>;
				const partialDetails = (partial.details ?? {}) as Frame;
				const asyncJob = partialDetails.async as Frame | undefined;
				// `wait` шлёт live-snapshot всех ожидаемых джоб в details.jobs.
				this.emitJobList(partialDetails, jobCommand(frame));
				if (asyncJob && typeof asyncJob.jobId === "string") {
					const content = Array.isArray(partial.content) ? partial.content : [];
					const text = content
						.map((part) => (part && typeof part === "object" ? String((part as Record<string, unknown>).text ?? "") : ""))
						.join("");
					const last = text.split("\n").filter((line) => line.trim()).at(-1);
					this.emitJobUpdate(
						{
							...asyncJob,
							status: asyncJob.state ?? "running",
							...(last ? { lastOutput: last } : {}),
						},
						jobCommand(frame),
					);
				}
				return;
			}
			case "tool_execution_end": {
				const result = (frame.result ?? {}) as Record<string, unknown>;
				const content = Array.isArray(result.content) ? result.content : [];
				const rawText = content
					.map((part) => (part && typeof part === "object" ? String((part as Record<string, unknown>).text ?? "") : ""))
					.join("");
				// Лимит длинного вывода тулзов: 500 строк / 64 KB + маркер обрезки.
				const text = truncateToolOutput(rawText, { maxLines: 500, maxBytes: 64 * 1024 }).text;
				const details = (result.details ?? {}) as Frame;
				const asyncJob = details.async as Frame | undefined;
				this.emit({
					type: "tool_result",
					id: String(frame.toolCallId ?? ""),
					ok: frame.isError !== true,
					output: text,
					details: result.details,
					durationMs: typeof frame.durationMs === "number" ? frame.durationMs : undefined,
				});
				// `todo` в omp 19.5: result.details.phases — сразу обновляем вкладку.
				const toolName = String(frame.toolName ?? "").toLowerCase();
				if ((toolName === "todo" || toolName === "todo_write") && frame.isError !== true) {
					const phases = details.op === "view" ? undefined : details.phases;
					if (Array.isArray(phases)) this.emit({ type: "todos_update", phases: phases as never });
				}
				// Финальный `wait` отдаёт details.jobs с итоговыми статусами.
				this.emitJobList(details, jobCommand(frame));
				if (asyncJob && typeof asyncJob.jobId === "string") {
					const lastLine = text.split("\n").filter((line) => line.trim()).at(-1);
					this.emitJobUpdate(
						{
							...asyncJob,
							status: asyncJob.state ?? "running",
							...(lastLine ? { lastOutput: lastLine } : {}),
						},
						jobCommand(frame),
					);
				}
				return;
			}
			case "agent_start":
				this.beginRun();
				return;
			case "turn_start":
				// turn_start внутри одного пользовательского хода не должен
				// обнулять полное wall-clock время: старт фиксируем один раз.
				this.turnStartedAt = this.turnStartedAt ?? Date.now();
				this.beginRun();
				this.emit({ type: "turn_started", at: Date.now() });
				return;
			case "auto_retry_start": {
				const attempt = firstNumber(frame.attempt) ?? 1;
				const maxAttempts = firstNumber(frame.maxAttempts) ?? attempt;
				this.retrying = true;
				this.retryAttempt = attempt;
				this.emit({
					type: "retry_start",
					attempt,
					maxAttempts,
					delayMs: firstNumber(frame.delayMs) ?? 0,
					errorMessage: firstString(frame.errorMessage, frame.finalError) ?? "Unknown error",
					at: Date.now(),
				});
				return;
			}
			case "auto_retry_end": {
				const success = frame.success !== false;
				const attempt = firstNumber(frame.attempt);
				const finalError = firstString(frame.finalError);
				this.retrying = false;
				if (!success) this.retryAttempt = 0;
				this.emit({ type: "retry_end", success, attempt, finalError, at: Date.now() });
				// Если message_end ошибки почему-то не пришёл — не теряем текст.
				if (!success && finalError) this.reportTurnError({ errorMessage: finalError, stopReason: "error" }, false);
				return;
			}
			case "retry_fallback_applied": {
				this.emit({
					type: "retry_fallback",
					from: firstString(frame.from),
					to: firstString(frame.to),
					role: firstString(frame.role),
					reason: firstString(frame.reason),
					at: Date.now(),
				});
				return;
			}
			case "retry_fallback_succeeded": {
				this.retrying = false;
				this.emit({ type: "retry_end", success: true, attempt: this.retryAttempt || undefined, at: Date.now() });
				return;
			}
			case "turn_end":
			case "agent_end":
				this.finishTurn(frame);
				return;
			case "subagent_lifecycle":
			case "subagent_progress":
			case "subagent_event":
				this.handleSubagentFrame(type, (frame.payload ?? {}) as Frame);
				return;
			case "available_commands_update": {
				this.emitCommands(frame.commands);
				return;
			}
			case "queue_update": {
				// liveSteered — ведущие steering-записи, которые агент уже забрал:
				// их нельзя отозвать через remove_queued_message, поэтому не показываем.
				const steering = Array.isArray(frame.steering) ? frame.steering.map(String) : [];
				const liveSteered = Math.max(0, Number(frame.liveSteered ?? 0) || 0);
				this.emit({
					type: "queue",
					steering: steering.slice(liveSteered),
					followUp: Array.isArray(frame.followUp) ? frame.followUp.map(String) : [],
				});
				return;
			}
			case "manual_compaction_start":
				this.beginCompaction("manual", frame);
				return;
			case "auto_compaction_start":
				this.beginCompaction("auto", frame);
				return;
			case "manual_compaction_end":
				this.endCompaction("manual", frame);
				return;
			case "auto_compaction_end":
				this.endCompaction("auto", frame);
				return;
			case "todo_reminder": {
				// TodoReminderEvent.todos — плоский TodoItem[]; оборачиваем в фазу.
				if (Array.isArray(frame.todos)) {
					this.emit({ type: "todos_update", phases: [{ name: "Todos", tasks: frame.todos as never }] });
				} else if (Array.isArray(frame.todoPhases)) {
					this.emit({ type: "todos_update", phases: frame.todoPhases as never });
				} else {
					this.send({ type: "get_state", id: this.nextId("state") });
				}
				return;
			}
			case "todo_auto_clear":
				this.emit({ type: "todos_update", phases: [] });
				return;
			case "todos_update":
				if (Array.isArray(frame.todoPhases)) {
					this.emit({ type: "todos_update", phases: frame.todoPhases as never });
				} else {
					this.send({ type: "get_state", id: this.nextId("state") });
				}
				return;
			case "extension_ui_request":
				this.handleUiRequest(frame);
				return;
			case "command_output": {
				const text = String(frame.text ?? "");
				for (const line of text.split(/\r?\n/)) {
					if (line.trim()) this.emit({ type: "notice", level: "info", text: line });
				}
				return;
			}
			case "prompt_result": {
				const id = typeof frame.id === "string" ? frame.id : undefined;
				if (id && this.modePromptIds.delete(id)) {
					// Локальная `/plan`/`/vibe`/`/precise` обработана: дожидаемся prompt_result,
					// чтобы extension успел применить toolset до следующего prompt.
					const pending = this.promptPending.get(id);
					if (pending) {
						this.promptPending.delete(id);
						if (pending.timer) clearTimeout(pending.timer);
						pending.resolve({ type: "response", id, command: "prompt", success: true, data: {} });
					}
					return;
				}
				const agentInvoked = frame.agentInvoked === true;
				// Локальная команда не запускает агента: не оставляем ложный
				// старт хода до следующего prompt. `/guided-goal` — исключение:
				// extension запускает hidden interview отдельным ходом, поэтому
				// ранний prompt_result не должен стирать старт этого хода.
				if (!agentInvoked) {
					const guided = id !== undefined && this.guidedPromptIds.delete(id);
					if (!guided || this.runStartedAt === undefined) {
						this.turnStartedAt = undefined;
						this.resetRun();
					}
				}
				const errorRecord = frame.error && typeof frame.error === "object" ? (frame.error as Frame) : undefined;
				const errorText = firstString(
					typeof frame.error === "string" ? frame.error : undefined,
					errorRecord?.message,
					frame.errorMessage,
				);
				this.emit({
					type: "command_result",
					id: typeof frame.id === "string" ? frame.id : undefined,
					agentInvoked,
					status: typeof frame.status === "string" ? frame.status : undefined,
					...(errorText ? { error: errorText } : {}),
					...(typeof frame.sessionSettled === "boolean" ? { sessionSettled: frame.sessionSettled } : {}),
				});
				return;
			}
			case "session_settled": {
				this.isSettled = true;
				this.pendingAsyncWork = false;
				this.settleKnownJobs();
				const at = Date.now();
				this.emit({ type: "session_settled", at });
				this.publishState(true);
				return;
			}
			case "extension_error": {
				const error = firstString(
					frame.error,
					typeof frame.error === "object" && frame.error ? (frame.error as Frame).message : undefined,
					frame.message,
				) ?? "extension error";
				if (this.guidedGoalPending) this.guidedGoalError = error;
				this.emit({
					type: "extension_error",
					...(typeof frame.extensionPath === "string" ? { extensionPath: frame.extensionPath } : {}),
					...(typeof frame.event === "string" ? { event: frame.event } : {}),
					error,
				});
				return;
			}
			case "rpc_frame_error": {
				const text = firstString(frame.message, frame.error, frame.code) ?? "RPC frame error";
				this.emit({ type: "notice", level: "error", text: `rpc: ${text}` });
				return;
			}
			case "model_changed":
			case "thinking_level_changed":
			case "config_warnings_changed":
				if (type === "config_warnings_changed" && Array.isArray(frame.warnings) && frame.warnings.length > 0) {
					this.emit({ type: "notice", level: "warn", text: `Config: ${firstString(...frame.warnings) ?? "warning"}` });
				}
				this.send({ type: "get_state", id: this.nextId("state") });
				return;
			case "ttsr_triggered": {
				const rules = Array.isArray(frame.rules) ? frame.rules : [];
				const names = rules
					.map((rule) => (rule && typeof rule === "object" ? firstString((rule as Frame).name) : undefined))
					.filter((name): name is string => Boolean(name));
				if (names.length > 0) this.emit({ type: "notice", level: "warn", text: `Rule injected: ${names.join(", ")}` });
				return;
			}
			case "goal_updated": {
				this.goalState = normalizeGoalState(frame.goal, frame.state);
				this.publishState();
				return;
			}
			case "cache_warming_end": {
				if (frame.usage) this.accountUsage(frame.usage);
				if (frame.outcome === "error") {
					this.emit({ type: "notice", level: "warn", text: `Cache warming failed${firstString(frame.provider, frame.model) ? ` (${firstString(frame.provider, frame.model)})` : ""}` });
				}
				return;
			}
			case "config_update":
			case "session_info_update":
				this.send({ type: "get_state", id: this.nextId("state") });
				return;
			case "notice":
				this.emit({
					type: "notice",
					level:
						frame.level === "error"
							? "error"
							: frame.level === "warn" || frame.level === "warning"
								? "warn"
								: "info",
					text: String(frame.message ?? ""),
				});
				return;
			case "rpc_chunk":
				// v2: крупные кадры; содержимое собирает RpcClient, здесь пропускаем.
				return;
			case "response":
				this.handleResponse(frame);
				return;
			default:
				return;
		}
	}

	private readonly seenUsers = new Set<string>();
	private readonly seenTools = new Set<string>();
	private readonly shellIds = new Map<string, string>();
	private readonly rewindPending = new Map<string, (text: string | undefined) => void>();
	private readonly queuePending = new Map<string, (value: { steering: string[]; followUp: string[] } | undefined) => void>();
	private readonly subagents = new Map<string, Frame>();
	private readonly jobStarts = new Map<string, number>();

	/** Имя для футера: активный субагент, иначе основной агент. */
	private activeAgentName(): string {
		for (const agent of this.subagents.values()) {
			const status = String(agent.status ?? agent.state ?? "running");
			if ((status === "running" || status === "started") && typeof agent.name === "string") return agent.name;
		}
		return "shigma code";
	}
	private readonly rawListeners = new Set<(frame: Frame) => void>();

	/** `message_end` с ролью user → плашка пользователя в ленте. */
	private handleMessageEnd(frame: Frame): void {
		const message = (frame.message ?? {}) as Record<string, unknown>;
		if (message.role === "assistant") {
			const usage = message.usage as Record<string, unknown> | undefined;
			this.accountUsage(usage);
			// Активное время генерации — только message_start → message_end:
			// bash/wait между сообщениями в tok/s не входят.
			this.finishStream();
			const output = firstNumber(usage?.output, usage?.outputTokens);
			if (output !== undefined && output > 0) this.runOutputTokens += output;
			const context = contextTokensFromUsage(usage);
			if (context !== undefined) this.contextUsed = context;
			// Ошибка/abort провайдера: content может быть пустым (0 токенов),
			// но stopReason/errorMessage обязаны попасть в ленту.
			this.reportTurnError(message, false);
			return;
		}
		if (message.role === "custom") {
			// Автодоставка результата фоновой джобы: details.jobs со статусами.
			if (String(message.customType ?? "") === "async-result") this.emitJobList(message.details, "background job");
			return;
		}
		if (message.role !== "user") return;
		// Новый пользовательский ход сбрасывает состояние abort/дедупликации
		// (важно для queued follow-up, который стартует без sendPrompt()).
		this.abortRequested = false;
		this.lastErrorKey = undefined;
		this.beginRun();
		const id = String(frame.messageId ?? `user-${this.seenUsers.size}`);
		if (this.seenUsers.has(id)) return;
		this.seenUsers.add(id);
		const content = Array.isArray(message.content) ? message.content : [];
		const text = content
			.map((part) => (part && typeof part === "object" && (part as Record<string, unknown>).type !== "image" ? String((part as Record<string, unknown>).text ?? "") : ""))
			.join("")
			.trim();
		const images = content
			.map((part) => {
				if (!part || typeof part !== "object") return undefined;
				const record = part as Record<string, unknown>;
				if (record.type !== "image") return undefined;
				return typeof record.mimeType === "string" ? record.mimeType : "image";
			})
			.filter((mime): mime is string => Boolean(mime));
		if (text || images.length > 0) this.emit({ type: "user_message", id, text, ...(images.length > 0 ? { images } : {}) });
	}

	private handleMessageUpdate(frame: Frame): void {
		const rawEvent = frame.assistantMessageEvent;
		const event = (rawEvent && typeof rawEvent === "object" ? rawEvent : {}) as Record<string, unknown>;
		const kind = String(event.type ?? "");
		const index = Number(event.contentIndex ?? 0);
		const messageId = String(frame.messageId ?? "msg");
		const at = Date.now();
		if (!kind) {
			// Старые/упрощённые partial-обновления без assistantMessageEvent.
			const message = (frame.message ?? {}) as Frame;
			if (message.role === "assistant") this.emit({ type: "stream_activity", at });
			return;
		}
		switch (kind) {
			case "thinking_start": {
				const id = `${messageId}:th:${index}`;
				this.thinkingByIndex.set(index, id);
				this.emit({ type: "thinking_start", id, at });
				return;
			}
			case "thinking_delta": {
				let id = this.thinkingByIndex.get(index);
				if (!id) {
					id = `${messageId}:th:${index}`;
					this.thinkingByIndex.set(index, id);
					this.emit({ type: "thinking_start", id, at });
				}
				this.emit({ type: "thinking_delta", id, delta: String(event.delta ?? ""), at });
				return;
			}
			case "thinking_end": {
				const id = this.thinkingByIndex.get(index);
				if (!id) {
					this.emit({ type: "stream_activity", at });
					return;
				}
				this.emit({ type: "thinking_end", id, at });
				return;
			}
			case "text_start": {
				const id = `${messageId}:tx:${index}`;
				this.assistantByIndex.set(index, id);
				this.lastAssistantId = id;
				this.emit({ type: "assistant_start", id, at });
				return;
			}
			case "text_delta": {
				const id = this.assistantByIndex.get(index);
				if (!id) {
					this.emit({ type: "stream_activity", at });
					return;
				}
				// Провайдеры без reasoning-content могут слать thinking в text_delta.
				const routed = this.thinkParser.push(String(event.delta ?? ""));
				if (routed.thinking) {
					const thinkingId = `${messageId}:th:${index}`;
					if (!this.thinkingByIndex.has(index)) {
						this.thinkingByIndex.set(index, thinkingId);
						this.emit({ type: "thinking_start", id: thinkingId, at });
					}
					this.emit({ type: "thinking_delta", id: thinkingId, delta: routed.thinking, at });
				}
				if (routed.text) this.emit({ type: "assistant_text", id, delta: routed.text });
				if (!routed.thinking && !routed.text) this.emit({ type: "stream_activity", at });
				return;
			}
			case "text_end": {
				const id = this.assistantByIndex.get(index);
				const flushed = this.thinkParser.flush();
				this.thinkParser.reset?.();
				if (id && flushed.text) this.emit({ type: "assistant_text", id, delta: flushed.text });
				if (!id) {
					this.emit({ type: "stream_activity", at });
					return;
				}
				this.emit({ type: "assistant_end", id, at });
				return;
			}
			case "toolcall_start":
			case "toolcall_delta":
			case "toolcall_end":
				this.handleToolCallStream(event, messageId, index, at);
				return;
			default:
				// Прочие message_update от провайдера — тоже валидная активность
				// стрима (partial tool call и т.п.).
				this.emit({ type: "stream_activity", at });
				return;
		}
	}

	/**
	 * `assistantMessageEvent` toolcall_start/delta/end → снимок partial JSON.
	 * Блок в UI создаётся сразу, чтобы варианты 1–4 могли рисовать live-preview;
	 * канонический `tool_call` из `tool_execution_start` затем закрывает composing.
	 */
	private handleToolCallStream(event: Record<string, unknown>, messageId: string, index: number, at: number): void {
		const kind = String(event.type ?? "");
		const partial = (event.partial && typeof event.partial === "object" ? event.partial : {}) as Frame;
		const content = Array.isArray(partial.content) ? partial.content : [];
		const rawBlock = content[index] ?? event.block ?? event.toolCall ?? {};
		const block = (rawBlock && typeof rawBlock === "object" ? rawBlock : {}) as Frame;
		const key = `${messageId}:${index}`;
		let state = this.toolStreams.get(key);
		const blockId = typeof block.id === "string" && block.id ? block.id : undefined;
		const blockName = typeof block.name === "string" ? block.name : undefined;
		const delta = typeof event.delta === "string" ? event.delta : undefined;

		if (kind === "toolcall_start") {
			const id = blockId ?? `${messageId}:tc:${index}`;
			const name = blockName ?? "";
			state = { id, name, rawArgs: delta ?? "" };
			this.toolStreams.set(key, state);
			this.emit({ type: "tool_call_stream", id, name, rawArgs: state.rawArgs, at });
			this.emit({ type: "stream_activity", at });
			return;
		}

		if (kind === "toolcall_delta") {
			if (!state) {
				const id = blockId ?? `${messageId}:tc:${index}`;
				state = { id, name: blockName ?? "", rawArgs: "" };
				this.toolStreams.set(key, state);
			}
			const previousId = state.id !== (blockId ?? state.id) ? state.id : undefined;
			if (blockId) state.id = blockId;
			if (blockName) state.name = blockName;
			if (delta !== undefined) {
				state.rawArgs += delta;
			} else if (block.arguments !== undefined) {
				state.rawArgs = JSON.stringify(block.arguments) ?? "";
			}
			this.emit({
				type: "tool_call_stream",
				id: state.id,
				...(previousId ? { previousId } : {}),
				name: state.name,
				rawArgs: state.rawArgs,
				at,
			});
			this.emit({ type: "stream_activity", at });
			return;
		}

		if (kind !== "toolcall_end") return;
		const toolCall = event.toolCall && typeof event.toolCall === "object" ? (event.toolCall as Frame) : block;
		const finalId = (typeof toolCall.id === "string" && toolCall.id ? toolCall.id : undefined) ?? state?.id ?? `${messageId}:tc:${index}`;
		const finalName = (typeof toolCall.name === "string" ? toolCall.name : undefined) ?? state?.name ?? "";
		let rawArgs = state?.rawArgs ?? "";
		if (rawArgs.length === 0 && toolCall.arguments !== undefined) {
			rawArgs = typeof toolCall.arguments === "string" ? toolCall.arguments : (JSON.stringify(toolCall.arguments) ?? "");
		}
		const previousId = state && state.id !== finalId ? state.id : undefined;
		this.toolStreams.delete(key);
		this.emit({
			type: "tool_call_stream",
			id: finalId,
			...(previousId ? { previousId } : {}),
			name: finalName,
			rawArgs,
			at,
		});
		this.emit({ type: "stream_activity", at });
	}

	/** Начало ручной/авто-компакции: один стабильный id на весь прогон. */
	private beginCompaction(mode: "manual" | "auto", frame: Frame): void {
		const id = this.compactionId ?? this.nextId("compact");
		this.compactionId = id;
		const method = typeof frame.mode === "string" && frame.mode ? frame.mode : undefined;
		if (method) this.compactionMethod = method;
		this.emit({
			type: "compaction_start",
			id,
			mode,
			...(method ? { method } : {}),
			...(typeof frame.reason === "string" ? { reason: frame.reason } : {}),
			...(typeof frame.action === "string" ? { action: frame.action } : {}),
			at: Date.now(),
		});
	}

	/** Конец компакции: результат + перезапрос состояния для инфобара. */
	private endCompaction(mode: "manual" | "auto", frame: Frame): void {
		const id = this.compactionId ?? this.nextId("compact");
		this.compactionId = undefined;
		const method = this.compactionMethod;
		this.compactionMethod = undefined;
		const parsed = parseCompactionResult(frame.result);
		const aborted = frame.aborted === true;
		const errorMessage = typeof frame.errorMessage === "string" ? frame.errorMessage : "";
		const skipped = frame.skipped === true || (!aborted && isCompactionNoOpMessage(errorMessage));
		this.lastCompactionOutcome = { skipped, aborted, at: Date.now() };
		this.emit({
			type: "compaction_end",
			id,
			mode,
			...parsed,
			...(aborted ? { aborted: true } : {}),
			...(skipped ? { skipped: true } : {}),
			// При отмене omp тоже присылает errorMessage ("Compaction cancelled"):
			// это не ошибка, а aborted-исход.
			...(!aborted && !skipped && errorMessage ? { error: errorMessage } : {}),
			...(method ? { method } : {}),
			at: Date.now(),
		});
		this.send({ type: "get_state", id: this.nextId("state") });
	}

	/** `available_commands_update` / ответ `get_available_commands` → каталог для `/`. */
	private emitCommands(raw: unknown): void {
		const commands = Array.isArray(raw) ? raw : [];
		this.emit({
			type: "commands_update",
			commands: commands
				.map((entry) => entry as Frame)
				.filter((entry) => typeof entry?.name === "string")
				.map((entry) => ({
					name: String(entry.name),
					source: typeof entry.source === "string" ? entry.source : undefined,
					aliases: Array.isArray(entry.aliases) ? entry.aliases.map(String) : undefined,
					description: typeof entry.description === "string" ? entry.description : undefined,
				})),
		});
	}

	private accountUsage(raw: unknown): void {
		const usage = (raw ?? {}) as Record<string, unknown>;
		const cacheRead = Number(usage.cacheRead ?? 0);
		const input = Number(usage.input ?? 0);
		const cost = (usage.cost ?? {}) as Record<string, unknown>;
		this.cacheReadTotal += Number.isFinite(cacheRead) ? cacheRead : 0;
		this.inputTotal += Number.isFinite(input) ? input : 0;
		this.costTotal += Number(cost.total ?? 0) || 0;
	}

	/** Публикует состояние сессии из `get_state` (реальные model/thinking/context/auto). */
	private applyState(data: Frame, requestId?: string): void {
		if (typeof data.sessionFile === "string") this.sessionFile = data.sessionFile;
		const model = (data.model ?? {}) as Frame;
		const modelId = typeof model.id === "string" ? model.id : undefined;
		const provider = typeof model.provider === "string" ? model.provider : undefined;
		if (modelId) this.modelId = provider && !modelId.includes("/") ? `${provider}/${modelId}` : modelId;
		this.thinkingLevel = typeof data.thinkingLevel === "string" ? data.thinkingLevel : this.thinkingLevel;
		const context = (data.contextUsage ?? {}) as Frame;
		if (typeof context.tokens === "number") this.contextUsed = context.tokens;
		if (typeof context.contextWindow === "number") this.contextWindow = context.contextWindow;
		else if (typeof model.contextWindow === "number") this.contextWindow = model.contextWindow;
		this.autoCompaction = data.autoCompactionEnabled === true;
		if (typeof data.sessionName === "string") this.sessionName = data.sessionName;
		else if (data.sessionName === null) this.sessionName = undefined;
		if (typeof data.sessionId === "string") this.sessionId = data.sessionId;
		if (typeof data.isSettled === "boolean") this.isSettled = data.isSettled;
		if (typeof data.isCompacting === "boolean") this.isCompacting = data.isCompacting;
		if (typeof data.planModeEnabled === "boolean") this.planModeEnabled = data.planModeEnabled;
		if (data.goal === null) this.goalState = null;
		else {
			const goal = normalizeGoalState(data.goal);
			if (goal !== undefined) this.goalState = goal;
		}
		if (typeof data.fastModeEnabled === "boolean") this.fastModeEnabled = data.fastModeEnabled;
		if (typeof data.fastModeActive === "boolean") this.fastModeActive = data.fastModeActive;
		if (typeof data.slowModeSupported === "boolean") this.slowModeSupported = data.slowModeSupported;
		if (typeof data.slowModeEnabled === "boolean") this.slowModeEnabled = data.slowModeEnabled;
		if (data.usageLimit && typeof data.usageLimit === "object") {
			const limit = data.usageLimit as Frame;
			this.usageLimit = {
				stage: firstString(limit.stage),
				resetsAtSec: firstNumber(limit.resetsAtSec),
				allowanceLeftPercent: firstNumber(limit.allowanceLeftPercent),
				...(typeof limit.extraUsage === "boolean" ? { extraUsage: limit.extraUsage } : {}),
			};
		} else if (data.usageLimit === null) {
			this.usageLimit = null;
		}
		if (typeof data.continueShortcuts === "boolean") this.continueShortcuts = data.continueShortcuts;
		if (typeof data.tokensPerSecond === "number") this.tokensPerSecond = data.tokensPerSecond;
		// settling — только ответ на get_state, запрошенный после agent_end:
		// чужие/устаревшие get_state не должны закрывать живые джобы.
		const settling = this.settleOnState && requestId !== undefined && requestId === this.settleStateId;
		if (settling) {
			this.settleOnState = false;
			this.settleStateId = undefined;
		}
		if (typeof data.hasPendingAsyncWork === "boolean") {
			this.pendingAsyncWork = data.hasPendingAsyncWork;
			// false после терминального agent_end: ни одна фоновая джоба не
			// может продолжать ход — закрываем оставшиеся running-джобы.
			if (settling && !data.hasPendingAsyncWork) this.settleKnownJobs();
		}
		if (Array.isArray(data.todoPhases)) {
			this.emit({ type: "todos_update", phases: data.todoPhases as never });
		}
		const dumpTools = Array.isArray(data.dumpTools) ? data.dumpTools : [];
		this.mcpServers = Math.max(this.mcpServers, dumpTools.filter((tool) => String((tool as Frame)?.name ?? "").startsWith("mcp__")).length > 0 ? this.mcpServers : this.mcpServers);
		// pendingAsyncWork публикуем только когда ответ получен после
		// терминального agent_end: иначе устаревший false закрыл бы живую джобу.
		this.publishState(settling);
	}

	/** `includeAsync` — только для свежего get_state: stale false не должен закрывать джобы. */
	private publishState(includeAsync = false): void {
		const cachePercent =
			this.cacheReadTotal + this.inputTotal > 0
				? Math.round((this.cacheReadTotal / (this.cacheReadTotal + this.inputTotal)) * 100)
				: undefined;
		this.emit({
			type: "state_update",
			state: {
				model: this.modelId,
				thinkingLevel: this.thinkingLevel,
				contextUsed: this.contextUsed,
				contextWindow: this.contextWindow,
				autoCompaction: this.autoCompaction,
				cachePercent,
				cost: this.costTotal,
				mcpServers: this.mcpServers,
				sessionName: this.sessionName,
				sessionId: this.sessionId,
				isSettled: this.isSettled,
				isCompacting: this.isCompacting,
				planModeEnabled: this.planModeEnabled,
				goal: this.goalState,
				fastModeEnabled: this.fastModeEnabled,
				fastModeActive: this.fastModeActive,
				slowModeSupported: this.slowModeSupported,
				slowModeEnabled: this.slowModeEnabled,
				usageLimit: this.usageLimit,
				continueShortcuts: this.continueShortcuts,
				tokensPerSecond: this.tokensPerSecond,
				// cwd не перетираем: /sessions может открыть сессию из другой папки.
				...(includeAsync && this.pendingAsyncWork !== undefined ? { pendingAsyncWork: this.pendingAsyncWork } : {}),
			},
		});
	}

	/** Показывать ошибку провайдера даже при пустом content; дедуплицировать повторы. */
	private reportTurnError(message: Frame, terminal: boolean): void {
		const stopReason = typeof message.stopReason === "string" ? message.stopReason : undefined;
		const raw = typeof message.errorMessage === "string" ? message.errorMessage.trim() : "";
		// Esc пользователя — это не ошибка сети/модели, не засоряем ленту.
		if (stopReason === "aborted" && (this.abortRequested || this.stallResume)) return;
		if (stopReason !== "error" && stopReason !== "aborted" && !raw) return;
		const text = raw || (stopReason === "aborted" ? "Request aborted" : "Model stopped with error");
		const key = `${stopReason ?? ""}\u0000${text}`;
		const duplicate = this.lastErrorKey === key;
		if (!duplicate) this.lastErrorKey = key;
		this.emit({ type: "turn_error", message: text, stopReason, terminal, duplicate, at: Date.now() });
	}

	/** agent_end может быть не терминальным (retry/compaction/queued work). */
	private isContinuingRun(frame: Frame): boolean {
		return frame.willRetry === true || frame.isTerminal === false || frame.yielded === false;
	}

	private finishTurn(frame: Frame): void {
		// omp может прислать turn_end без thinking_end/agent_end (abort, ошибка):
		// закрываем все открытые стримы, чтобы UI не жил вечно в Thinking.
		const at = Date.now();
		for (const id of this.thinkingByIndex.values()) this.emit({ type: "thinking_end", id, at });
		this.thinkingByIndex.clear();
		for (const id of this.assistantByIndex.values()) this.emit({ type: "assistant_end", id, at });
		this.assistantByIndex.clear();
		this.toolStreams.clear();
		this.finishStream(at);
		if (frame.type === "turn_end") {
			const message = (frame.message ?? {}) as Frame;
			// Если retry уже запланирован (auto_retry_start пришёл раньше),
			// ход не терминальный: Gen Bar должен остаться на Retrying.
			this.reportTurnError(message, !this.retrying);
			return;
		}
		const messages = Array.isArray(frame.messages) ? frame.messages : [];
		const last = [...messages].reverse().find((m) => (m as Frame)?.role === "assistant") as Frame | undefined;
		const continuing = this.isContinuingRun(frame);
		if (last) this.reportTurnError(last, !continuing);
		if (continuing) return;
		// Дубликат terminal agent_end после уже закрытого хода не должен
		// перезаписывать футер нулевой длительностью.
		if (this.runStartedAt === undefined) return;
		// Футер: полный wall-clock хода (prompt/agent_start → agent_end),
		// включая Thinking, bash, wait и все шаги. tok/s считается отдельно
		// по runStreamMs — активному времени генерации.
		const durationMs =
			this.runStartedAt !== undefined ? Math.max(0, at - this.runStartedAt) : this.turnStartedAt !== undefined ? Math.max(0, at - this.turnStartedAt) : 0;
		const usage = (last?.usage ?? {}) as Frame;
		const lastOutput = firstNumber(usage.output, usage.outputTokens);
		const outputTokens = this.runOutputTokens > 0 ? this.runOutputTokens : (lastOutput ?? 0);
		const messageDuration = Number(last?.duration ?? 0);
		const streamMs = this.runStreamMs > 0 ? this.runStreamMs : messageDuration > 0 ? messageDuration : undefined;
		const contextUsed = contextTokensFromUsage(usage) ?? this.contextUsed;
		if (contextUsed !== undefined) this.contextUsed = contextUsed;
		const model = String(last?.model ?? this.modelId ?? "omp");
		this.turnStartedAt = undefined;
		this.resetRun();
		this.emit({
			type: "turn_metrics",
			assistantId: this.lastAssistantId,
			agent: this.activeAgentName(),
			mode: "build",
			model,
			durationMs,
			streamMs,
			outputTokens,
			contextUsed: contextUsed ?? 0,
			contextLimit: this.contextWindow ?? 0,
		});
		this.publishState();
		this.settleOnState = true;
		this.settleStateId = this.nextId("state");
		this.send({ type: "get_state", id: this.settleStateId });
	}

	private beginRun(at: number = Date.now()): void {
		if (this.runStartedAt !== undefined) return;
		this.runStartedAt = at;
		this.runOutputTokens = 0;
		this.runStreamMs = 0;
		this.streamStartedAt = undefined;
		// Футер относится к ответу этого хода, а не к предыдущему.
		this.lastAssistantId = undefined;
	}

	private resetRun(): void {
		this.runStartedAt = undefined;
		this.runOutputTokens = 0;
		this.runStreamMs = 0;
		this.streamStartedAt = undefined;
	}

	/** Закрыть активный стрим ответа и накопить его время (message_start → message_end). */
	private finishStream(at: number = Date.now()): void {
		if (this.streamStartedAt === undefined) return;
		this.runStreamMs += Math.max(0, at - this.streamStartedAt);
		this.streamStartedAt = undefined;
	}

	/** Один snapshot джобы из `details.jobs` / `isTerminal`/wait/async-result. */
	private emitJobUpdate(raw: Frame, fallbackCommand: string): void {
		const id = firstString(raw.id, raw.jobId, raw.agentId);
		if (!id) return;
		const known = this.jobs.get(id);
		const status = jobStatus(raw.status ?? known?.status);
		const duration = firstNumber(raw.durationMs, raw.duration);
		const startedAt =
			known?.startedAt ?? firstNumber(raw.startedAtMs) ?? (duration !== undefined ? Date.now() - Math.max(0, duration) : this.jobStartedAt(id));
		// Snapshots субагентов несут agentId и не являются bg bash: без этого
		// `wait` создавал бы фантомную вкладку `1 bg job` для Task.
		const type = firstString(raw.type) ?? known?.type ?? (firstString(raw.agentId) ? "task" : undefined);
		const agentId = firstString(raw.agentId);
		const process = (raw.process ?? {}) as Frame;
		const command = firstString(raw.label, raw.command, process.command, known?.command, fallbackCommand) ?? fallbackCommand;
		const output = firstString(raw.resultText, raw.errorText, raw.lastOutput, raw.output, raw.log) ?? known?.output;
		const settledAt =
			status === "running"
				? undefined
				: firstNumber(raw.settledAtMs) ?? (duration !== undefined ? startedAt + Math.max(0, duration) : Date.now());
		this.jobs.set(id, {
			status,
			command,
			startedAt,
			...(output ? { output } : {}),
			...(type ? { type } : {}),
			...(agentId ? { agentId } : {}),
		});
		this.emit({
			type: "job_update",
			job: {
				id,
				command,
				status,
				startedAt,
				...(type ? { type } : {}),
				...(agentId ?? known?.agentId ? { agentId: agentId ?? known?.agentId } : {}),
				cancellable: status === "running" && type === "bash",
				...(output ? { output } : {}),
				...(settledAt !== undefined ? { finishedAt: settledAt } : {}),
			},
		});
		// Завершённые джобы уже ушли в UiState; держать их snapshot в воркере
		// незачем — на длинной сессии это копило команды и output.
		if (status !== "running") {
			this.jobs.delete(id);
			this.jobStarts.delete(id);
		}
	}

	/** `wait` и `async-result` присылают `details.jobs[]` — обновляем статус каждой. */
	private emitJobList(details: unknown, fallbackCommand: string): void {
		const record = (details ?? {}) as Frame;
		if (!Array.isArray(record.jobs)) return;
		for (const entry of record.jobs) {
			if (entry && typeof entry === "object") this.emitJobUpdate(entry as Frame, fallbackCommand);
		}
	}

	/** `hasPendingAsyncWork === false`: ни одна фоновая джоба не осталась running. */
	private settleKnownJobs(): void {
		const at = Date.now();
		for (const [id, job] of [...this.jobs]) {
			if (job.status !== "running") continue;
			this.emitJobUpdate(
				{
					id,
					status: "completed",
					label: job.command,
					durationMs: Math.max(0, at - job.startedAt),
					...(job.type ? { type: job.type } : {}),
					...(job.output ? { resultText: job.output } : {}),
				},
				job.command,
			);
		}
	}

	/** Стабильный startedAt для job: omp присылает обновления без стартового времени. */
	private jobStartedAt(id: string): number {
		const existing = this.jobStarts.get(id);
		if (existing !== undefined) return existing;
		const now = Date.now();
		this.jobStarts.set(id, now);
		return now;
	}

	/**
	 * `recentTools[].args` в omp — уже сжатая строка, а `argsKey` говорит,
	 * какой это аргумент (`path`, `command`, `pattern`, ...). Собираем объект,
	 * чтобы прогнать шаг через общий formatToolSummary.
	 */
	private static compactToolArgs(tool: string, raw: unknown, argsKey?: string): unknown {
		if (raw && typeof raw === "object") return raw;
		if (typeof raw !== "string" || !raw.trim()) return undefined;
		const key =
			argsKey ||
			(["read", "edit", "write", "multiedit"].includes(tool.toLowerCase())
				? "path"
				: ["bash", "shell", "exec"].includes(tool.toLowerCase())
					? "command"
					: ["grep", "rg", "glob", "find"].includes(tool.toLowerCase())
						? "pattern"
						: "path");
		return { [key]: raw };
	}

	/** `● Read src/backend/rpc.ts` вместо голого `● read`. */
	private static subagentStepLine(tool: string, rawArgs: unknown, argsKey: string | undefined, failed = false): string {
		const args = OmpRpcBackend.compactToolArgs(tool, rawArgs, argsKey);
		const summary = summarizeTool(tool, args, undefined, failed ? "error" : "ok");
		return `● ${summary.label}${summary.detail ? ` ${summary.detail}` : ""}${failed ? " · failed" : ""}`;
	}

	/** Одна строка лога из subagent_event. */
	private static subagentEventLine(event: Frame): string | undefined {
		const type = String(event.type ?? "");
		if (type === "tool_execution_start") {
			const name = String(event.toolName ?? "tool");
			return OmpRpcBackend.subagentStepLine(name, event.args, undefined);
		}
		if (type === "tool_execution_end") {
			if (event.isError !== true) return undefined;
			const name = String(event.toolName ?? "tool");
			return OmpRpcBackend.subagentStepLine(name, event.args, undefined, true);
		}
		if (type === "message_update") {
			const update = (event.assistantMessageEvent ?? {}) as Frame;
			const kind = String(update.type ?? "");
			if (kind === "toolcall_end") {
				const call = (update.toolCall ?? {}) as Frame;
				return OmpRpcBackend.subagentStepLine(String(call.name ?? "tool"), call.arguments, undefined).trimEnd();
			}
			return undefined;
		}
		if (type === "message_end") {
			const message = (event.message ?? {}) as Frame;
			if (message.role !== "assistant") return undefined;
			const content = Array.isArray(message.content) ? message.content : [];
			const text = content.map((part) => (part && typeof part === "object" ? String((part as Frame).text ?? "") : "")).join("\n").trim();
			const last = text.split("\n").filter((line) => line.trim()).at(-1);
			return last ? last.slice(0, 100) : undefined;
		}
		return undefined;
	}

	/** Кадры субагентов omp: lifecycle/progress/event → инспектор. */
	private handleSubagentFrame(kind: string, payload: Frame): void {
		const progress = (payload.progress ?? {}) as Frame;
		const event = (payload.event ?? {}) as Frame;
		const id = String(payload.id ?? progress.id ?? payload.agentId ?? payload.subagentId ?? event.id ?? "agent");
		const previous = this.subagents.get(id) ?? {};
		const previousLogs = Array.isArray(previous.logs) ? (previous.logs as string[]) : [];
		let statusRaw = String(previous.status ?? payload.status ?? progress.status ?? "running");
		let action = typeof previous.action === "string" ? previous.action : undefined;
		let tools = typeof previous.toolCount === "number" ? previous.toolCount : undefined;
		let logs = previousLogs;

		if (kind === "subagent_lifecycle") {
			statusRaw = firstString(payload.status) ?? statusRaw;
			// description — это статический промпт задания, не текущий шаг.
			// Оставляем action из progress/event, иначе UI покажет «Complete assignment…».
		} else if (kind === "subagent_progress") {
			statusRaw = String(progress.status ?? "running");
			// currentTool + currentToolArgs + currentToolArgsKey — точный текущий
			// шаг; lastIntent оставляем запасным вариантом.
			const currentTool = firstString(progress.currentTool);
			const currentLine = currentTool
				? OmpRpcBackend.subagentStepLine(
						currentTool,
						progress.currentToolArgs,
						firstString(progress.currentToolArgsKey),
					).replace(/^● /, "")
				: undefined;
			action = firstString(currentLine, progress.lastIntent, progress.currentToolIntent, progress.stage, currentTool) ?? action ?? "working";
			tools = firstNumber(progress.toolCount, progress.requests) ?? tools;
			const output = Array.isArray(progress.recentOutput) ? progress.recentOutput.map(String).filter(Boolean).reverse() : [];
			const recentTools = Array.isArray(progress.recentTools) ? progress.recentTools : [];
			const toolLines = recentTools
				.map((entry) => {
					const record = (entry ?? {}) as Frame;
					const name = firstString(record.tool, record.name);
					if (!name) return undefined;
					return OmpRpcBackend.subagentStepLine(
						name,
						record.args,
						firstString(record.argsKey),
						record.isError === true,
					);
				})
				.filter((line): line is string => Boolean(line))
				.reverse();
			logs = [...toolLines, ...output].slice(-30);
		} else if (kind === "subagent_event") {
			const line = OmpRpcBackend.subagentEventLine(event);
			if (line && logs[logs.length - 1] !== line) logs = [...logs, line].slice(-30);
			const eventStatus = String(event.type === "agent_end" ? "completed" : "");
			if (eventStatus) statusRaw = eventStatus;
		}

		const status: SubagentInfo["status"] =
			statusRaw === "completed" || statusRaw === "done" || statusRaw === "success"
				? "done"
				: statusRaw === "failed" || statusRaw === "error"
					? "error"
					: statusRaw === "aborted"
						? "aborted"
						: "running";
		const startedAt =
			typeof previous.startedAt === "number"
				? previous.startedAt
				: typeof progress.durationMs === "number"
					? Date.now() - Math.max(0, progress.durationMs)
					: Date.now();
		// В omp `progress.id` / `payload.id` — идентификатор агента
		// (DemoScout2), а `agent` — тип (`task`). Показываем идентификатор.
		const name = String(firstString(progress.id, payload.id, previous.name, payload.agent, progress.agent, id) ?? id);
		const merged = {
			...previous,
			...payload,
			status: statusRaw,
			action,
			toolCount: tools,
			startedAt,
			logs,
		};
		this.subagents.set(id, merged);
		this.emit({
			type: "subagent_update",
			agent: {
				id,
				name,
				role: name,
				status,
				action,
				tools,
				startedAt,
				...(logs.length > 0 ? { logs } : {}),
			},
		});
		if (status !== "running") this.subagents.delete(id);
	}

	private handleUiRequest(frame: Frame): void {
		const id = String(frame.id ?? this.nextId("ui"));
		const kind = String(frame.method ?? frame.kind ?? "select");
		const title = String(frame.title ?? frame.message ?? "");
		const options = Array.isArray(frame.options) ? frame.options.map(String) : [];
		const resolve = (value: unknown) => {
			this.send({ type: "extension_ui_response", id, value });
		};
		if (this.options.onUiRequest) this.options.onUiRequest({ id, kind, title, options, resolve });
		else resolve(undefined);
	}

	private handleResponse(frame: Frame): void {
		const command = String(frame.command ?? "");
		if (frame.success === false) {
			// omp 19.4 присылает error строкой, старые версии — объектом.
			const error = frame.error;
			const message = typeof error === "string" ? error : String((error as Frame | undefined)?.message ?? "error");
			if (command === "bash") {
				this.emit({ type: "shell_result", id: String(frame.id ?? ""), ok: false, output: `${command}: ${message}` });
			}
			const id = String(frame.id ?? "");
			const pendingResume = this.resumePending.get(id);
			if (pendingResume) {
				this.resumePending.delete(id);
				if (pendingResume.timer) clearTimeout(pendingResume.timer);
				pendingResume.reject(new Error(message));
				return;
			}
			const pendingPrompt = this.promptPending.get(id);
			if (pendingPrompt) {
				this.promptPending.delete(id);
				if (pendingPrompt.timer) clearTimeout(pendingPrompt.timer);
				pendingPrompt.reject(new Error(message));
				return;
			}
			const rewind = this.rewindPending.get(id);
			if (rewind) {
				this.rewindPending.delete(id);
				rewind(undefined);
			}
			const queue = this.queuePending.get(id);
			if (queue) {
				this.queuePending.delete(id);
				queue({ steering: [], followUp: [] });
			}
			// No-op/отмена компакции — не ошибка: UI уже получает compaction_end
			// со skipped/aborted и не должен показывать красный failed/notice.
			const recentCompaction = this.lastCompactionOutcome && Date.now() - this.lastCompactionOutcome.at < 10_000
				? this.lastCompactionOutcome
				: undefined;
			const suppressCompactionNotice =
				command === "compact" &&
				(isCompactionNoOpMessage(message) || recentCompaction?.skipped === true || recentCompaction?.aborted === true);
			if (command !== "set_event_filter" && !suppressCompactionNotice) {
				this.emit({ type: "notice", level: "error", text: `${command}: ${message}` });
			}
			return;
		}
		const data = (frame.data ?? {}) as Frame;
		const pendingResume = this.resumePending.get(String(frame.id ?? ""));
		if (pendingResume) {
			this.resumePending.delete(String(frame.id ?? ""));
			if (pendingResume.timer) clearTimeout(pendingResume.timer);
			this.stallResume = false;
			pendingResume.resolve();
			return;
		}
		const pendingPromptId = String(frame.id ?? "");
		if (this.modePromptIds.has(pendingPromptId)) {
			// Ранний success response команды `/plan`/`/vibe`/`/precise`: результат ещё
			// не применён; ждём prompt_result.
			return;
		}
		const pendingPrompt = this.promptPending.get(pendingPromptId);
		if (pendingPrompt) {
			this.promptPending.delete(pendingPromptId);
			if (pendingPrompt.timer) clearTimeout(pendingPrompt.timer);
			pendingPrompt.resolve(data);
			return;
		}
		if (command === "bash") {
			const result = (data ?? {}) as Frame;
			const id = String(frame.id ?? "");
			const raw = typeof result.output === "string" ? result.output : typeof result.stdout === "string" ? result.stdout : "";
			const text = truncateToolOutput(raw, { maxLines: 500, maxBytes: 64 * 1024 }).text;
			this.emit({
				type: "shell_result",
				id,
				ok: result.success !== false && result.exitCode !== undefined ? Number(result.exitCode) === 0 : true,
				output: text,
				exitCode: typeof result.exitCode === "number" ? result.exitCode : undefined,
			});
			return;
		}
		if (command === "abort_and_restore_queue") {
			const resolver = this.queuePending.get(String(frame.id ?? ""));
			if (resolver) {
				this.queuePending.delete(String(frame.id ?? ""));
				const chips = (value: unknown): string[] =>
					Array.isArray(value)
						? value.map((entry) => (typeof entry === "string" ? entry : String((entry as Frame)?.text ?? ""))).filter(Boolean)
						: [];
				resolver({ steering: chips(data.steering), followUp: chips(data.followUp) });
			}
			return;
		}
		if (command === "navigate_tree") {
			const resolver = this.rewindPending.get(String(frame.id ?? ""));
			if (resolver) {
				this.rewindPending.delete(String(frame.id ?? ""));
				resolver(typeof data.editorText === "string" ? data.editorText : undefined);
			}
			return;
		}
		if (command === "get_state") {
			this.applyState((frame.data ?? {}) as Frame, typeof frame.id === "string" ? frame.id : undefined);
			return;
		}
		if (command === "get_available_commands") {
			this.emitCommands(data.commands);
			return;
		}
		if (command === "set_model") {
			// omp не рассылает state_update на set_model: без get_state инфобар,
			// контекст и thinking остаются от прежней модели до следующего хода.
			this.send({ type: "get_state", id: this.nextId("state") });
			return;
		}
		if (command === "cycle_thinking_level" || command === "set_thinking_level") {
			if (command === "cycle_thinking_level") {
				const level = typeof data.level === "string" ? data.level : undefined;
				if (level) this.emit({ type: "notice", level: "info", text: `thinking: ${level}` });
			}
			// Уровень мог быть зажат моделью — перечитываем реальное состояние.
			this.send({ type: "get_state", id: this.nextId("state") });
			return;
		}
	}
}
