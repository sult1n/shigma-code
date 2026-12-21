/**
 * Persistent worker runtime for vibe mode.
 *
 * Each worker is a headless `omp --mode rpc-ui` child process driven over
 * JSONL RPC (protocol v2). The runtime owns process lifecycle, turn tracking,
 * steering and output extraction; it is self-contained (node stdlib only) so
 * both the omp extension and unit tests can use it.
 */
import { spawn as nodeSpawn } from "node:child_process";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export const VIBE_FLAVORS = ["fast", "good"] as const;
export type VibeFlavor = (typeof VIBE_FLAVORS)[number];
export const VIBE_WORKER_STATUSES = ["starting", "idle", "running", "error", "stopped"] as const;
export type VibeWorkerStatus = (typeof VIBE_WORKER_STATUSES)[number];
export const RPC_PROTOCOL_VERSION = 2;
export const MAX_WAIT_OUTPUT_CHARS = 4000;
const MAX_RPC_BUFFER_BYTES = 16 * 1024 * 1024;
const MAX_NAME_LENGTH = 80;
const DEFAULT_MAX_HISTORY = 100;
const DEFAULT_READY_TIMEOUT_MS = 30_000;
const TERMINATE_TIMEOUT_MS = 600;

export type VibeHistoryEntry = {
	role: "user" | "assistant" | "error";
	text: string;
	at: number;
	turnId?: string;
};

export type VibeWorkerSnapshot = {
	id: string;
	name: string;
	flavor: VibeFlavor;
	status: VibeWorkerStatus;
	currentRunningTurn: string | null;
	lastError?: string;
	lastOutput?: string;
	pid?: number;
	createdAt: number;
	updatedAt: number;
	turns: number;
};

export type VibeWorkerEvent =
	| { type: "worker_status"; worker: VibeWorkerSnapshot }
	| { type: "worker_output"; workerId: string; text: string }
	| { type: "worker_stopped"; workerId: string };

export type VibeSendResult = {
	worker: string;
	name: string;
	status: VibeWorkerStatus;
	action: "steered" | "prompted";
	turnId?: string;
};

export type VibeWaitResult = {
	timedOut: boolean;
	workers: VibeWorkerSnapshot[];
};

export type VibeKillResult = {
	id: string;
	name: string;
	status: "stopped";
	killed: boolean;
	pid?: number;
};

export type WorkerReadable = {
	setEncoding?(encoding: BufferEncoding): void;
	on(event: string, listener: (...args: never[]) => void): unknown;
};

export type WorkerWritable = {
	writable?: boolean;
	destroyed?: boolean;
	write(chunk: string): boolean;
	on?(event: string, listener: (...args: never[]) => void): unknown;
};

export type WorkerChild = {
	pid?: number;
	killed?: boolean;
	exitCode?: number | null;
	stdin: WorkerWritable;
	stdout: WorkerReadable;
	stderr: WorkerReadable;
	on(event: string, listener: (...args: never[]) => void): unknown;
	kill(signal?: NodeJS.Signals | string): boolean;
};

export type WorkerSpawner = (
	command: string,
	args: string[],
	options: { cwd: string; env: NodeJS.ProcessEnv; stdio: ["pipe", "pipe", "pipe"] },
) => WorkerChild;

export type VibeRuntimeOptions = {
	spawn?: WorkerSpawner;
	command?: string;
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	now?: () => number;
	onEvent?: (event: VibeWorkerEvent) => void;
	readyTimeoutMs?: number;
	killTimeoutMs?: number;
	maxHistory?: number;
};

type RpcFrame = Record<string, unknown>;

export type ActiveTurn = {
	id: string;
	promptId: string;
	userMessage: string;
	startedAt: number;
	output: string;
	draft: string;
	error?: string;
	settled: boolean;
	promptSent: boolean;
	activity: boolean;
	waiters: Set<() => void>;
};

type WorkerRecord = {
	id: string;
	name: string;
	flavor: VibeFlavor;
	instruction: string;
	status: VibeWorkerStatus;
	child?: WorkerChild;
	pid?: number;
	ready: boolean;
	readyTimer?: ReturnType<typeof setTimeout>;
	currentTurn?: ActiveTurn;
	pendingSteers: string[];
	lastError?: string;
	lastOutput?: string;
	createdAt: number;
	updatedAt: number;
	turnCounter: number;
	turns: number;
	history: VibeHistoryEntry[];
	buffer: string;
	stderrTail: string;
	killing: boolean;
	exited: boolean;
	exitCode?: number | null;
	exitSignal?: string | null;
	exitWaiters: Set<() => void>;
	retrying: boolean;
};

/** Pick the omp binary without trusting a non-omp Node/Bun executable path. */
export function resolveOmpExecutable(env: NodeJS.ProcessEnv = process.env, execPath: string = process.execPath): string {
	const envBin = env.OMP_BIN?.trim();
	if (envBin) return envBin;
	const base = basename(execPath || "").toLowerCase();
	if (base === "omp" || base === "omp.exe" || base.startsWith("omp.") || base.startsWith("omp-")) return execPath;
	return "omp";
}

/** Workers keep their transcripts outside the user's sessions bucket. */
export function resolveWorkerSessionDir(
	env: NodeJS.ProcessEnv = process.env,
	home: string = homedir(),
): string {
	const agentDir = env.PI_CODING_AGENT_DIR?.trim() || join(home, ".omp", "agent");
	return join(agentDir, "vibe-sessions");
}

export function normalizeFlavor(value: unknown): VibeFlavor {
	if (value === undefined || value === null || value === "") return "good";
	if (value === "fast" || value === "good") return value;
	throw new Error(`Invalid flavor "${String(value)}": expected "fast" or "good".`);
}

export function splitRpcLines(buffer: string, chunk: string): { lines: string[]; rest: string } {
	let next = buffer + chunk;
	const lines: string[] = [];
	let index = next.indexOf("\n");
	while (index >= 0) {
		const line = next.slice(0, index).trim();
		if (line) lines.push(line);
		next = next.slice(index + 1);
		index = next.indexOf("\n");
	}
	if (Buffer.byteLength(next, "utf8") > MAX_RPC_BUFFER_BYTES) next = "";
	return { lines, rest: next };
}

export function parseRpcLine(line: string): RpcFrame | undefined {
	const trimmed = line.trim();
	if (!trimmed) return undefined;
	try {
		const parsed: unknown = JSON.parse(trimmed);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as RpcFrame) : undefined;
	} catch {
		return undefined;
	}
}

/** Extract concatenated assistant text parts from a message frame. */
export function extractMessageText(message: unknown): string {
	if (!message || typeof message !== "object") return "";
	const record = message as Record<string, unknown>;
	if (typeof record.content === "string") return record.content.trim();
	if (!Array.isArray(record.content)) return "";
	const parts: string[] = [];
	for (const part of record.content) {
		if (typeof part === "string") {
			parts.push(part);
			continue;
		}
		if (!part || typeof part !== "object") continue;
		const entry = part as Record<string, unknown>;
		if (entry.type !== undefined && entry.type !== "text") continue;
		if (typeof entry.text === "string") parts.push(entry.text);
	}
	return parts.join("").trim();
}

export function isAssistantMessage(message: unknown): boolean {
	return Boolean(message && typeof message === "object" && (message as Record<string, unknown>).role === "assistant");
}

export function messageErrorText(message: unknown): string | undefined {
	if (!message || typeof message !== "object") return undefined;
	const record = message as Record<string, unknown>;
	const stopReason = typeof record.stopReason === "string" ? record.stopReason : undefined;
	const raw = typeof record.errorMessage === "string" ? record.errorMessage.trim() : "";
	if (stopReason === "error" || stopReason === "aborted" || raw) {
		return raw || (stopReason === "aborted" ? "Request aborted" : "Model stopped with error");
	}
	return undefined;
}

export function isTerminalAgentEnd(frame: RpcFrame): boolean {
	return frame.willRetry !== true && frame.isTerminal !== false;
}

export function promptResultError(frame: RpcFrame): string | undefined {
	if (typeof frame.error === "string" && frame.error.trim()) return frame.error.trim();
	if (frame.error && typeof frame.error === "object") {
		const message = (frame.error as Record<string, unknown>).message;
		if (typeof message === "string" && message.trim()) return message.trim();
	}
	if (typeof frame.errorMessage === "string" && frame.errorMessage.trim()) return frame.errorMessage.trim();
	const status = typeof frame.status === "string" ? frame.status.toLowerCase() : "";
	if (status === "error" || status === "failed" || status === "aborted") return status === "aborted" ? "Request aborted" : `Prompt ${status}`;
	return undefined;
}

/** Keep the tail of long worker output: final answers usually live at the end. */
export function truncateOutput(text: string, maxChars = MAX_WAIT_OUTPUT_CHARS): string {
	if (text.length <= maxChars) return text;
	return `[truncated]\n${text.slice(text.length - Math.max(0, maxChars))}`;
}

const defaultSpawner: WorkerSpawner = (command, args, options) => nodeSpawn(command, args, options) as unknown as WorkerChild;

export class VibeWorkerRuntime {
	private readonly workers = new Map<string, WorkerRecord>();
	private readonly tombstones = new Map<string, VibeWorkerSnapshot>();
	private counter = 0;
	private readonly now: () => number;
	private readonly options: VibeRuntimeOptions;

	constructor(options: VibeRuntimeOptions = {}) {
		this.options = options;
		this.now = options.now ?? (() => Date.now());
	}

	spawn(params: { instruction: string; flavor?: unknown; name?: unknown }): VibeWorkerSnapshot {
		const instruction = typeof params?.instruction === "string" ? params.instruction.trim() : "";
		if (!instruction) throw new Error("instruction is required.");
		const flavor = normalizeFlavor(params.flavor);
		let name = typeof params.name === "string" ? params.name.trim() : "";
		if (name.length > MAX_NAME_LENGTH) throw new Error(`Worker name is too long (max ${MAX_NAME_LENGTH} characters).`);
		const id = `vibe-${++this.counter}`;
		if (name) {
			this.assertNameAvailable(name);
		} else {
			name = `worker-${this.counter}`;
			let suffix = 1;
			while (this.findByName(name)) name = `worker-${this.counter}-${suffix++}`;
		}
		const at = this.now();
		const worker: WorkerRecord = {
			id,
			name,
			flavor,
			instruction,
			status: "starting",
			ready: false,
			pendingSteers: [],
			createdAt: at,
			updatedAt: at,
			turnCounter: 0,
			turns: 0,
			history: [],
			buffer: "",
			stderrTail: "",
			killing: false,
			exited: false,
			exitWaiters: new Set(),
			retrying: false,
		};
		this.workers.set(id, worker);
		this.beginTurn(worker, instruction);
		try {
			const spawner = this.options.spawn ?? defaultSpawner;
			const command = this.options.command ?? resolveOmpExecutable(this.options.env ?? process.env);
			const cwd = this.options.cwd ?? process.cwd();
			const env = { ...(this.options.env ?? process.env), PI_NO_TITLE: "1" };
			const workerSessionDir = resolveWorkerSessionDir(this.options.env ?? process.env);
			const child = spawner(command, ["--mode", "rpc-ui", "--session-dir", workerSessionDir], {
				cwd,
				env,
				stdio: ["pipe", "pipe", "pipe"],
			});
			worker.child = child;
			worker.pid = child.pid;
			child.stdout.setEncoding?.("utf8");
			child.stderr.setEncoding?.("utf8");
			child.stdout.on("data", (chunk: string | Buffer) => this.onData(worker, String(chunk)));
			child.stderr.on("data", (chunk: string | Buffer) => {
				const text = String(chunk);
				worker.stderrTail = (worker.stderrTail + text).slice(-4000);
			});
			child.on("error", (error: Error) => this.handleProcessError(worker, error));
			child.on("exit", (code: number | null, signal: string | null) => this.handleExit(worker, code, signal));
			this.sendFrame(worker, { type: "negotiate_protocol", protocolVersion: RPC_PROTOCOL_VERSION });
			const timeoutMs = this.options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
			if (timeoutMs > 0) {
				worker.readyTimer = setTimeout(() => this.handleReadyTimeout(worker, timeoutMs), timeoutMs);
				worker.readyTimer.unref?.();
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.failWorker(worker, `Failed to spawn omp worker: ${message}`);
		}
		this.emit({ type: "worker_status", worker: this.snapshot(worker) });
		return this.snapshot(worker);
	}

	send(ref: string, message: unknown): VibeSendResult {
		const worker = this.requireWorker(ref);
		const text = typeof message === "string" ? message.trim() : "";
		if (!text) throw new Error("message is required.");
		if (worker.killing) throw new Error(`Worker "${worker.name}" is stopping.`);
		if (worker.exited || worker.status === "stopped") throw new Error(`Worker "${worker.name}" is stopped.`);
		const turn = worker.currentTurn && !worker.currentTurn.settled ? worker.currentTurn : undefined;
		if (turn) {
			this.pushHistory(worker, { role: "user", text, at: this.now(), turnId: turn.id });
			worker.updatedAt = this.now();
			if (worker.ready) {
				this.sendFrame(worker, { type: "steer", message: text, id: `steer-${worker.id}-${this.counter}-${this.now()}` });
			} else {
				worker.pendingSteers.push(text);
			}
			this.emit({ type: "worker_status", worker: this.snapshot(worker) });
			return { worker: worker.id, name: worker.name, status: worker.status, action: "steered", turnId: turn.id };
		}
		const next = this.beginTurn(worker, text);
		return { worker: worker.id, name: worker.name, status: worker.status, action: "prompted", turnId: next.id };
	}

	async wait(params: { workers?: unknown; timeoutSeconds?: unknown } = {}): Promise<VibeWaitResult> {
		const filter = Array.isArray(params.workers)
			? params.workers.map((entry) => this.requireWorker(String(entry)))
			: undefined;
		const selected = filter ?? [...this.workers.values()];
		const timeoutSeconds = this.normalizeTimeout(params.timeoutSeconds);
		const timeoutMs = timeoutSeconds * 1000;
		const busy = selected.filter((worker) => worker.currentTurn && !worker.currentTurn.settled);
		if (busy.length > 0) {
			await Promise.all(busy.map((worker) => this.waitRecordIdle(worker, timeoutMs)));
		}
		const timedOut = selected.some((worker) => worker.currentTurn && !worker.currentTurn.settled);
		return {
			timedOut,
			workers: selected.map((worker) => {
				const snap = this.snapshot(worker);
				if (snap.lastOutput) snap.lastOutput = truncateOutput(snap.lastOutput);
				return snap;
			}),
		};
	}

	async kill(ref: string): Promise<VibeKillResult> {
		const worker = this.requireWorker(ref);
		return await this.killRecord(worker, "Worker killed");
	}

	list(): VibeWorkerSnapshot[] {
		return [...this.workers.values()]
			.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
			.map((worker) => this.snapshot(worker));
	}

	history(ref: string): VibeHistoryEntry[] {
		const worker = this.resolveWorker(ref);
		if (worker) return [...worker.history];
		return [];
	}

	/** Resolve by id or name without throwing (used by tests/roster). */
	resolveWorker(ref: string): WorkerRecord | undefined {
		const key = String(ref ?? "").trim();
		if (!key) return undefined;
		const direct = this.workers.get(key);
		if (direct) return direct;
		const exact = this.findByName(key);
		if (exact) return exact;
		const lower = key.toLowerCase();
		return [...this.workers.values()].find((worker) => worker.name.toLowerCase() === lower);
	}

	async whenIdle(ref: string): Promise<VibeWorkerSnapshot | undefined> {
		const worker = this.resolveWorker(ref);
		if (!worker) return undefined;
		const turn = worker.currentTurn;
		if (turn && !turn.settled) {
			await new Promise<void>((resolve) => {
				turn.waiters.add(resolve);
			});
		}
		return this.workers.get(worker.id) ? this.snapshot(worker) : this.tombstones.get(worker.id);
	}

	async stopAll(): Promise<void> {
		const records = [...this.workers.values()];
		await Promise.all(records.map((worker) => this.killRecord(worker, "Vibe mode disabled").catch(() => undefined)));
		this.tombstones.clear();
	}

	private normalizeTimeout(value: unknown): number {
		const raw = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
		if (!Number.isFinite(raw)) return 30;
		return Math.min(300, Math.max(0, raw));
	}

	private assertNameAvailable(name: string): void {
		if (this.findByName(name)) throw new Error(`Worker name "${name}" is already in use.`);
	}

	private findByName(name: string): WorkerRecord | undefined {
		const lower = name.toLowerCase();
		return [...this.workers.values()].find((worker) => worker.name === name || worker.name.toLowerCase() === lower);
	}

	private requireWorker(ref: string): WorkerRecord {
		const key = typeof ref === "string" ? ref.trim() : "";
		if (!key) throw new Error("Worker id or name is required.");
		const worker = this.resolveWorker(key);
		if (!worker) throw new Error(`Unknown worker: ${key}`);
		return worker;
	}

	private beginTurn(worker: WorkerRecord, message: string): ActiveTurn {
		const at = this.now();
		const turn: ActiveTurn = {
			id: `turn-${++worker.turnCounter}`,
			promptId: `prompt-${worker.id}-${worker.turnCounter}`,
			userMessage: message,
			startedAt: at,
			output: "",
			draft: "",
			settled: false,
			promptSent: false,
			activity: false,
			waiters: new Set(),
		};
		worker.currentTurn = turn;
		worker.turns += 1;
		worker.updatedAt = at;
		this.pushHistory(worker, { role: "user", text: message, at, turnId: turn.id });
		if (worker.ready && !worker.exited) {
			if (this.sendFrame(worker, { type: "prompt", message, id: turn.promptId })) {
				turn.promptSent = true;
				worker.status = "running";
				this.flushPendingSteers(worker);
			}
		} else if (!worker.exited) {
			worker.status = "starting";
		}
		this.emit({ type: "worker_status", worker: this.snapshot(worker) });
		return turn;
	}

	private flushPendingSteers(worker: WorkerRecord): void {
		if (worker.pendingSteers.length === 0) return;
		const steers = worker.pendingSteers.splice(0);
		for (const message of steers) {
			this.sendFrame(worker, { type: "steer", message, id: `steer-${worker.id}-${this.counter}-${this.now()}` });
		}
	}

	private sendFrame(worker: WorkerRecord, frame: RpcFrame): boolean {
		const stdin = worker.child?.stdin;
		if (!stdin || stdin.writable === false || stdin.destroyed === true) return false;
		try {
			stdin.write(`${JSON.stringify(frame)}\n`);
			return true;
		} catch {
			return false;
		}
	}

	private onData(worker: WorkerRecord, chunk: string): void {
		const { lines, rest } = splitRpcLines(worker.buffer, chunk);
		worker.buffer = rest;
		for (const line of lines) {
			const frame = parseRpcLine(line);
			if (frame) this.handleFrame(worker, frame);
		}
	}

	private handleFrame(worker: WorkerRecord, frame: RpcFrame): void {
		const type = typeof frame.type === "string" ? frame.type : "";
		switch (type) {
			case "ready":
				this.handleReady(worker);
				return;
			case "response":
				this.handleResponse(worker, frame);
				return;
			case "agent_start":
			case "turn_start": {
				const turn = worker.currentTurn;
				if (turn && !turn.settled) turn.activity = true;
				return;
			}
			case "message_start": {
				const message = frame.message;
				if (worker.currentTurn && !worker.currentTurn.settled) worker.currentTurn.activity = true;
				if (isAssistantMessage(message) && worker.currentTurn && !worker.currentTurn.settled) {
					worker.currentTurn.draft = "";
				}
				return;
			}
			case "message_update": {
				const event = frame.assistantMessageEvent;
				if (!event || typeof event !== "object") return;
				const record = event as RpcFrame;
				if (record.type !== "text_delta") return;
				const delta = typeof record.delta === "string" ? record.delta : "";
				const turn = worker.currentTurn;
				if (!delta || !turn || turn.settled) return;
				turn.activity = true;
				turn.draft += delta;
				worker.lastOutput = turn.draft || turn.output;
				worker.updatedAt = this.now();
				return;
			}
			case "message_end": {
				const message = frame.message;
				const turn = worker.currentTurn;
				if (!turn || turn.settled) return;
				turn.activity = true;
				if (!isAssistantMessage(message)) return;
				const text = extractMessageText(message);
				if (text) this.recordAssistantText(worker, turn, text);
				const errorText = messageErrorText(message);
				if (errorText && !worker.killing) {
					turn.error = errorText;
					worker.lastError = errorText;
				}
				return;
			}
			case "turn_end": {
				const message = frame.message;
				const turn = worker.currentTurn;
				if (!turn || turn.settled) return;
				turn.activity = true;
				if (worker.killing) return;
				const errorText = messageErrorText(message);
				if (errorText) {
					turn.error = errorText;
					worker.lastError = errorText;
				}
				return;
			}
			case "agent_end": {
				const turn = worker.currentTurn;
				if (!turn || turn.settled) return;
				turn.activity = true;
				const messages = Array.isArray(frame.messages) ? frame.messages : [];
				const last = [...messages].reverse().find((message) => isAssistantMessage(message));
				if (last && !worker.killing) {
					const text = extractMessageText(last);
					if (text && text !== turn.output) this.recordAssistantText(worker, turn, text);
					const errorText = messageErrorText(last);
					if (errorText) {
						turn.error = errorText;
						worker.lastError = errorText;
					}
				}
				if (isTerminalAgentEnd(frame)) this.completeTurn(worker, turn);
				return;
			}
			case "prompt_result": {
				this.handlePromptResult(worker, frame);
				return;
			}
			case "session_settled": {
				// session_settled has no prompt id: ignore late frames from the previous
				// turn so they cannot complete a freshly started turn with empty output.
				const turn = worker.currentTurn;
				if (turn && !turn.settled && turn.activity) this.completeTurn(worker, turn);
				return;
			}
			case "auto_retry_start": {
				worker.retrying = true;
				const message = typeof frame.errorMessage === "string" ? frame.errorMessage : "Unknown error";
				worker.lastError = message;
				return;
			}
			case "auto_retry_end": {
				worker.retrying = false;
				if (frame.success === false && typeof frame.finalError === "string" && frame.finalError.trim()) {
					worker.lastError = frame.finalError.trim();
				}
				return;
			}
			case "error": {
				const message = this.frameErrorText(frame) ?? "Worker RPC error";
				worker.lastError = message;
				const turn = worker.currentTurn;
				if (turn && !turn.settled) this.completeTurn(worker, turn, message);
				this.emit({ type: "worker_status", worker: this.snapshot(worker) });
				return;
			}
			case "rpc_frame_error":
			case "extension_error": {
				const message = this.frameErrorText(frame);
				if (message) worker.lastError = message;
				return;
			}
			default:
				return;
		}
	}

	private handleResponse(worker: WorkerRecord, frame: RpcFrame): void {
		if (frame.success !== false) return;
		const command = typeof frame.command === "string" ? frame.command : "";
		const message = this.frameErrorText(frame) ?? `${command || "rpc"} failed`;
		const id = typeof frame.id === "string" ? frame.id : undefined;
		const turn = worker.currentTurn;
		if (command === "prompt" && turn && !turn.settled && (!id || id === turn.promptId)) {
			this.completeTurn(worker, turn, message);
			return;
		}
		worker.lastError = message;
		this.emit({ type: "worker_status", worker: this.snapshot(worker) });
	}

	private handlePromptResult(worker: WorkerRecord, frame: RpcFrame): void {
		const turn = worker.currentTurn;
		if (!turn || turn.settled) return;
		const id = typeof frame.id === "string" ? frame.id : undefined;
		if (id && id !== turn.promptId) return;
		turn.activity = true;
		const errorText = promptResultError(frame);
		if (errorText) {
			turn.error = turn.error ?? errorText;
			worker.lastError = turn.error;
		}
		this.completeTurn(worker, turn);
	}

	private handleReady(worker: WorkerRecord): void {
		if (worker.exited || worker.killing) return;
		worker.ready = true;
		if (worker.readyTimer) {
			clearTimeout(worker.readyTimer);
			worker.readyTimer = undefined;
		}
		if (worker.lastError?.startsWith("Worker did not become ready")) worker.lastError = undefined;
		const turn = worker.currentTurn;
		if (turn && !turn.settled && !turn.promptSent) {
			if (this.sendFrame(worker, { type: "prompt", message: turn.userMessage, id: turn.promptId })) {
				turn.promptSent = true;
				worker.status = "running";
				this.flushPendingSteers(worker);
			}
		} else if (!turn && !worker.exited) {
			worker.status = "idle";
		}
		worker.updatedAt = this.now();
		this.emit({ type: "worker_status", worker: this.snapshot(worker) });
	}

	private handleReadyTimeout(worker: WorkerRecord, timeoutMs: number): void {
		if (worker.ready || worker.exited || worker.killing) return;
		const message = `Worker did not become ready within ${Math.round(timeoutMs / 1000)}s`;
		worker.lastError = message;
		const turn = worker.currentTurn;
		if (turn && !turn.settled) this.completeTurn(worker, turn, message);
		else worker.status = "error";
		worker.updatedAt = this.now();
		this.emit({ type: "worker_status", worker: this.snapshot(worker) });
	}

	private recordAssistantText(worker: WorkerRecord, turn: ActiveTurn, text: string): void {
		turn.output = text;
		turn.draft = "";
		worker.lastOutput = text;
		worker.updatedAt = this.now();
		this.pushHistory(worker, { role: "assistant", text, at: worker.updatedAt, turnId: turn.id });
		this.emit({ type: "worker_output", workerId: worker.id, text });
	}

	private completeTurn(worker: WorkerRecord, turn: ActiveTurn, errorText?: string): void {
		if (turn.settled) return;
		turn.settled = true;
		if (errorText && !turn.error) turn.error = errorText;
		const text = (turn.output || turn.draft).trim();
		if (!turn.output && text) this.recordAssistantText(worker, turn, text);
		worker.lastOutput = text || undefined;
		worker.retrying = false;
		if (turn.error) {
			worker.lastError = turn.error;
			this.pushHistory(worker, { role: "error", text: turn.error, at: this.now(), turnId: turn.id });
			worker.status = worker.exited ? "stopped" : "error";
		} else {
			worker.lastError = undefined;
			worker.status = worker.exited ? "stopped" : "idle";
		}
		worker.currentTurn = undefined;
		worker.updatedAt = this.now();
		const waiters = [...turn.waiters];
		turn.waiters.clear();
		for (const resolve of waiters) resolve();
		this.emit({ type: "worker_status", worker: this.snapshot(worker) });
	}

	private handleProcessError(worker: WorkerRecord, error: Error): void {
		if (worker.exited) return;
		const message = `Worker process error: ${error.message}`;
		this.failWorker(worker, message);
	}

	private failWorker(worker: WorkerRecord, message: string): void {
		worker.exited = true;
		worker.lastError = message;
		if (worker.readyTimer) {
			clearTimeout(worker.readyTimer);
			worker.readyTimer = undefined;
		}
		const turn = worker.currentTurn;
		if (turn && !turn.settled) this.completeTurn(worker, turn, message);
		else worker.status = "error";
		worker.status = "error";
		worker.updatedAt = this.now();
		const waiters = [...worker.exitWaiters];
		worker.exitWaiters.clear();
		for (const resolve of waiters) resolve();
		this.emit({ type: "worker_status", worker: this.snapshot(worker) });
	}

	private handleExit(worker: WorkerRecord, code: number | null, signal: string | null): void {
		if (worker.exited) return;
		worker.exited = true;
		worker.exitCode = code;
		worker.exitSignal = signal;
		if (worker.readyTimer) {
			clearTimeout(worker.readyTimer);
			worker.readyTimer = undefined;
		}
		const tail = worker.stderrTail.trim();
		const reason = worker.killing
			? "Worker killed"
			: `Worker process exited (code ${code ?? "null"}${signal ? `, signal ${signal}` : ""})${tail ? `: ${tail.slice(-500)}` : ""}`;
		const turn = worker.currentTurn;
		if (turn && !turn.settled) {
			this.completeTurn(worker, turn, reason);
		}
		if (!worker.killing) {
			worker.status = "stopped";
			if (code !== 0 && code !== null && !worker.lastError) worker.lastError = reason;
		}
		worker.updatedAt = this.now();
		const waiters = [...worker.exitWaiters];
		worker.exitWaiters.clear();
		for (const resolve of waiters) resolve();
		this.emit({ type: "worker_status", worker: this.snapshot(worker) });
	}

	private async killRecord(worker: WorkerRecord, reason: string): Promise<VibeKillResult> {
		const pid = worker.pid;
		worker.killing = true;
		const turn = worker.currentTurn;
		if (turn && !turn.settled) this.completeTurn(worker, turn, reason);
		worker.status = "stopped";
		worker.lastError = reason;
		worker.updatedAt = this.now();
		const snapshot = this.snapshot(worker);
		this.workers.delete(worker.id);
		this.tombstones.set(worker.id, snapshot);
		while (this.tombstones.size > 50) {
			const oldest = this.tombstones.keys().next().value;
			if (oldest === undefined) break;
			this.tombstones.delete(oldest);
		}
		let killed = !worker.child || worker.exited;
		if (worker.child && !worker.exited) {
			this.sendFrame(worker, { type: "abort", id: `abort-${worker.id}` });
			try {
				worker.child.kill("SIGTERM");
			} catch {
				// process may have exited between the check and the signal
			}
			const terminated = await this.waitForExit(worker, this.options.killTimeoutMs ?? TERMINATE_TIMEOUT_MS);
			if (!terminated) {
				try {
					worker.child.kill("SIGKILL");
				} catch {
					// ignore
				}
				await this.waitForExit(worker, this.options.killTimeoutMs ?? TERMINATE_TIMEOUT_MS);
			}
			killed = worker.exited || !this.isProcessAlive(worker.pid);
		}
		worker.buffer = "";
		worker.pendingSteers = [];
		this.emit({ type: "worker_stopped", workerId: worker.id });
		return { id: worker.id, name: worker.name, status: "stopped", killed, pid };
	}

	private waitForExit(worker: WorkerRecord, timeoutMs: number): Promise<boolean> {
		if (worker.exited) return Promise.resolve(true);
		const { promise, resolve } = Promise.withResolvers<boolean>();
		let settled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const finish = (value: boolean): void => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			worker.exitWaiters.delete(onExit);
			resolve(value);
		};
		const onExit = (): void => finish(true);
		worker.exitWaiters.add(onExit);
		if (timeoutMs <= 0) {
			finish(worker.exited);
		} else {
			timer = setTimeout(() => finish(worker.exited), timeoutMs);
			timer.unref?.();
		}
		return promise;
	}

	private isProcessAlive(pid: number | undefined): boolean {
		if (typeof pid !== "number" || pid <= 0) return false;
		try {
			process.kill(pid, 0);
			return true;
		} catch (error) {
			return (error as NodeJS.ErrnoException).code === "EPERM";
		}
	}

	private waitRecordIdle(worker: WorkerRecord, timeoutMs: number): Promise<void> {
		const turn = worker.currentTurn;
		if (!turn || turn.settled) return Promise.resolve();
		const { promise, resolve } = Promise.withResolvers<void>();
		let settled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const finish = (): void => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			turn.waiters.delete(finish);
			resolve();
		};
		turn.waiters.add(finish);
		if (timeoutMs <= 0) {
			finish();
		} else {
			timer = setTimeout(finish, timeoutMs);
			timer.unref?.();
		}
		return promise;
	}

	private pushHistory(worker: WorkerRecord, entry: VibeHistoryEntry): void {
		const max = this.options.maxHistory ?? DEFAULT_MAX_HISTORY;
		worker.history.push(entry);
		while (worker.history.length > max) worker.history.shift();
	}

	private snapshot(worker: WorkerRecord): VibeWorkerSnapshot {
		const current = worker.currentTurn && !worker.currentTurn.settled ? worker.currentTurn.id : null;
		return {
			id: worker.id,
			name: worker.name,
			flavor: worker.flavor,
			status: worker.status,
			currentRunningTurn: current,
			...(worker.lastError ? { lastError: worker.lastError } : {}),
			...(worker.lastOutput !== undefined ? { lastOutput: worker.lastOutput } : {}),
			...(worker.pid !== undefined ? { pid: worker.pid } : {}),
			createdAt: worker.createdAt,
			updatedAt: worker.updatedAt,
			turns: worker.turns,
		};
	}

	private frameErrorText(frame: RpcFrame): string | undefined {
		if (typeof frame.error === "string" && frame.error.trim()) return frame.error.trim();
		if (frame.error && typeof frame.error === "object") {
			const message = (frame.error as RpcFrame).message;
			if (typeof message === "string" && message.trim()) return message.trim();
		}
		for (const key of ["message", "errorMessage", "code"]) {
			const value = frame[key];
			if (typeof value === "string" && value.trim()) return value.trim();
		}
		return undefined;
	}

	private emit(event: VibeWorkerEvent): void {
		try {
			this.options.onEvent?.(event);
		} catch {
			// roster/listener errors must never break worker lifecycle
		}
	}
}
