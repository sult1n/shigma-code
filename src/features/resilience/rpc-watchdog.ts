/**
 * Watchdog дочернего `omp --mode rpc-ui`: кольцевой лог stderr/RPC-ошибок,
 * понятное состояние обрыва и бесшовный рестарт на той же сессии.
 */
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import type { LogEntry, LogLevel, RpcFrame, RpcTransport, RpcWorker } from "./types.ts";

function clock(at: number): string {
	const date = new Date(at);
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Кольцевой буфер последних N строк. */
export class RingLog {
	readonly capacity: number;
	private items: LogEntry[] = [];
	private partial = "";
	private clockFn: () => number;

	constructor(capacity = 200, clockFn: () => number = Date.now) {
		this.capacity = Math.max(1, capacity);
		this.clockFn = clockFn;
	}

	get size(): number {
		return this.items.length;
	}

	push(level: LogLevel, text: string): void {
		const at = this.clockFn();
		for (const line of text.split(/\r?\n/)) {
			if (!line) continue;
			this.items.push({ at, level, text: line });
		}
		while (this.items.length > this.capacity) this.items.shift();
	}

	/** stderr приходит кусками: склеиваем недописанную строку. */
	pushStderr(chunk: string): void {
		this.partial += chunk;
		let index = this.partial.indexOf("\n");
		while (index >= 0) {
			const line = this.partial.slice(0, index).replace(/\r$/, "");
			this.partial = this.partial.slice(index + 1);
			if (line) this.push("stderr", line);
			index = this.partial.indexOf("\n");
		}
		if (this.partial.length > 4096) {
			this.push("stderr", this.partial);
			this.partial = "";
		}
	}

	flushStderr(): void {
		if (this.partial) this.push("stderr", this.partial);
		this.partial = "";
	}

	entries(): readonly LogEntry[] {
		return this.items;
	}

	clear(): void {
		this.items = [];
		this.partial = "";
	}

	/** Текст для LogsModal/копирования. */
	format(): string {
		return this.items.map((entry) => `${clock(entry.at)} [${entry.level}] ${entry.text}`).join("\n");
	}
}

// ── состояние watchdog ──────────────────────────────────────────────────────

export type WatchdogStatus = "starting" | "ready" | "disconnected" | "restarting" | "stopped";

export type WatchdogState = {
	status: WatchdogStatus;
	exitCode?: number | null;
	signal?: string;
	error?: string;
	restarts: number;
	/** Последнее состояние доехало из `ready`. */
	readyAt?: number;
};

export type RestartReport = {
	ok: boolean;
	worker?: RpcWorker;
	sessionFile?: string;
	sessionRestored: boolean;
	error?: string;
	durationMs: number;
};

export type WatchdogOptions = {
	log?: RingLog;
	onState?: (state: WatchdogState) => void;
	restarter?: (sessionFile: string | undefined) => Promise<RestartReport>;
	now?: () => number;
};

export class RpcWatchdog {
	readonly log: RingLog;
	private state: WatchdogState = { status: "starting", restarts: 0 };
	private readonly options: WatchdogOptions;
	private disposed = false;
	private restarting?: Promise<RestartReport>;

	constructor(options: WatchdogOptions = {}) {
		this.options = options;
		this.log = options.log ?? new RingLog();
	}

	get stateValue(): WatchdogState {
		return this.state;
	}

	markSpawned(): void {
		if (this.disposed) return;
		this.update({ status: "starting", exitCode: undefined, signal: undefined, error: undefined });
	}

	markReady(): void {
		if (this.disposed) return;
		this.update({ status: "ready", exitCode: undefined, signal: undefined, error: undefined, readyAt: this.now() });
	}

	/** Ошибка переключения/рестарта: показываем disconnected и пишем причину в лог. */
	markDisconnected(error: string): void {
		if (this.disposed) return;
		this.log.push("error", `RPC disconnected: ${error}`);
		this.update({ status: "disconnected", error });
	}

	noteStderr(chunk: string): void {
		this.log.pushStderr(chunk);
	}

	/** RPC-ошибка из response (`success:false`) — тоже в лог. */
	noteFrame(frame: RpcFrame): void {
		if (frame.type === "ready") {
			this.markReady();
			return;
		}
		if (frame.type === "response" && frame.success === false) {
			const error = frame.error;
			const message =
				typeof error === "string"
					? error
					: error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string"
						? (error as { message: string }).message
						: "unknown error";
			const code = typeof frame.code === "string" ? ` (${frame.code})` : "";
			this.log.push("error", `${String(frame.command ?? "command")}: ${message}${code}`);
		}
	}

	/**
	 * Неожиданный выход. `expected` — штатное закрытие (dispose/exit 0 после
	 * готовности), тогда просто stopped.
	 */
	handleExit(code: number | null, signal?: string, expected = false): void {
		if (this.disposed) return;
		this.log.flushStderr();
		if (expected || code === 0 || this.state.status === "stopped") {
			this.update({ status: "stopped", exitCode: code, signal });
			return;
		}
		this.log.push("error", `omp exited: code=${code ?? "null"}${signal ? ` signal=${signal}` : ""}`);
		this.update({ status: "disconnected", exitCode: code, signal, error: `exit code ${code ?? "null"}` });
	}

	get isDisconnected(): boolean {
		return this.state.status === "disconnected";
	}

	/** Строка состояния вместо зависшего спиннера. */
	statusLine(): string {
		const state = this.state;
		switch (state.status) {
			case "disconnected":
				return `RPC disconnected (code ${state.exitCode ?? "?"}) · [R] Restart on same session · [L] Logs`;
			case "restarting":
				return "RPC restarting… · [L] Logs";
			case "starting":
				return "RPC starting… · [L] Logs";
			case "stopped":
				return "RPC stopped · [L] Logs";
			default:
				return "";
		}
	}

	/** Бесшовный рестарт; повторные вызовы дедуплицируются. */
	async restart(): Promise<RestartReport> {
		if (this.restarting) return this.restarting;
		if (!this.options.restarter) {
			const report: RestartReport = { ok: false, sessionRestored: false, error: "restarter is not connected", durationMs: 0 };
			this.update({ status: "disconnected", error: report.error });
			return report;
		}
		const started = this.now();
		this.update({ status: "restarting" });
		this.log.push("info", "restarting RPC on the same session");
		this.restarting = (async () => {
			try {
				const report = await this.options.restarter!(undefined);
				if (report.ok) {
					this.update({ status: "ready", restarts: this.state.restarts + 1, error: undefined, readyAt: this.now() });
					this.log.push("info", `RPC restarted in ${report.durationMs}ms${report.sessionRestored ? ", session restored" : ""}`);
				} else {
					this.update({ status: "disconnected", error: report.error ?? "restart failed" });
					this.log.push("error", `restart failed: ${report.error ?? "unknown"}`);
				}
				return report;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				this.update({ status: "disconnected", error: message });
				this.log.push("error", `restart failed: ${message}`);
				return { ok: false, sessionRestored: false, error: message, durationMs: this.now() - started };
			} finally {
				this.restarting = undefined;
			}
		})();
		return this.restarting;
	}

	dispose(): void {
		this.disposed = true;
		this.update({ status: "stopped" });
	}

	private now(): number {
		return this.options.now?.() ?? Date.now();
	}

	private update(patch: Partial<WatchdogState>): void {
		this.state = { ...this.state, ...patch };
		this.options.onState?.(this.state);
	}
}

// ── рестарт воркера ─────────────────────────────────────────────────────────

export type RestartSameSessionOptions = {
	current: RpcWorker;
	start: () => Promise<RpcWorker> | RpcWorker;
	/** По умолчанию берём current.sessionFile, иначе get_state. */
	sessionFile?: string;
	/** false — только поднять backend, без восстановления сессии. */
	restoreSession?: boolean;
	/** Fallback-модель при восстановлении недоступной сохранённой модели. */
	provider?: string;
	modelId?: string;
	timeoutMs?: number;
	readyTimeoutMs?: number;
	log?: RingLog;
};

/** Один запрос по id с таймаутом. */
export function requestFrame(transport: RpcTransport, command: { type: string; [key: string]: unknown }, timeoutMs = 10_000): Promise<RpcFrame> {
	return new Promise((resolve, reject) => {
		const id = `resilience-${command.type}-${randomUUID().slice(0, 8)}`;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const unsubscribe = transport.subscribe((frame) => {
			const isError = frame.type === "error" || (frame.type === "response" && frame.id === undefined && frame.success === false);
			if (isError) {
				if (timer) clearTimeout(timer);
				unsubscribe();
				const raw = typeof frame.message === "string" ? frame.message : frame.error;
				const message =
					typeof raw === "string"
						? raw
						: raw && typeof raw === "object" && typeof (raw as { message?: unknown }).message === "string"
							? (raw as { message: string }).message
							: "command failed";
				const error = new Error(`${command.type}: ${message}`);
				if (typeof frame.code === "string") (error as Error & { code?: string }).code = frame.code;
				reject(error);
				return;
			}
			if (frame.type !== "response" || frame.id !== id) return;
			if (timer) clearTimeout(timer);
			unsubscribe();
			if (frame.success === false) {
				const raw = frame.error;
				const message =
					typeof raw === "string"
						? raw
						: raw && typeof raw === "object" && typeof (raw as { message?: unknown }).message === "string"
							? (raw as { message: string }).message
							: "command failed";
				const error = new Error(String(frame.command ?? command.type) + ": " + message);
				if (typeof frame.code === "string") (error as Error & { code?: string }).code = frame.code;
				reject(error);
			} else {
				resolve(frame);
			}
		});
		timer = setTimeout(() => {
			unsubscribe();
			reject(new Error(`${command.type}: timeout ${timeoutMs} ms`));
		}, timeoutMs);
		if (typeof timer === "object" && "unref" in timer) timer.unref();
		transport.send({ ...command, id });
	});
}

/** Дождаться `ready` (если воркер не дал promise) и согласовать protocol v2. */
export function waitForReady(transport: RpcTransport, timeoutMs = 10_000): Promise<RpcFrame> {
	return new Promise((resolve, reject) => {
		let done = false;
		const timer = setTimeout(() => {
			unsubscribe();
			reject(new Error(`ready: timeout ${timeoutMs} ms`));
		}, timeoutMs);
		const unsubscribe = transport.subscribe((frame) => {
			if (frame.type !== "ready" || done) return;
			done = true;
			clearTimeout(timer);
			unsubscribe();
			const supported = Array.isArray(frame.supportedProtocolVersions) ? frame.supportedProtocolVersions : [];
			if (supported.includes(2)) transport.send({ type: "negotiate_protocol", protocolVersion: 2 });
			resolve(frame);
		});
	});
}

/**
 * Пересоздать процесс и вернуть его на ту же сессию:
 * `open_session(<dirname>)` → проверка `get_state.sessionFile` → при
 * расхождении `switch_session(<точный файл>)`.
 */
export async function restartOnSameSession(options: RestartSameSessionOptions): Promise<RestartReport> {
	const started = Date.now();
	const timeoutMs = options.timeoutMs ?? 10_000;
	let sessionFile = options.sessionFile ?? options.current.sessionFile;
	if (options.restoreSession !== false && !sessionFile) {
		try {
			const state = await requestFrame(options.current.transport, { type: "get_state" }, timeoutMs);
			const data = (state.data ?? {}) as Record<string, unknown>;
			if (typeof data.sessionFile === "string") sessionFile = data.sessionFile;
		} catch {
			// сессию не узнать — поднимем процесс без restore
		}
	}
	try {
		await options.current.stop();
	} catch (error) {
		options.log?.push("warn", `old RPC did not stop: ${error instanceof Error ? error.message : String(error)}`);
	}

	const worker = await options.start();
	try {
		if (worker.whenReady) await worker.whenReady;
		else await waitForReady(worker.transport, options.readyTimeoutMs ?? 15_000);
	} catch (error) {
		return {
			ok: false,
			worker,
			sessionFile,
			sessionRestored: false,
			error: error instanceof Error ? error.message : String(error),
			durationMs: Date.now() - started,
		};
	}

	let restored = false;
	if (options.restoreSession !== false && sessionFile) {
		const modelOverride =
			options.provider && options.modelId ? { provider: options.provider, modelId: options.modelId } : {};
		try {
			const opened = await requestFrame(
				worker.transport,
				{ type: "open_session", sessionDir: dirname(sessionFile), ...modelOverride },
				timeoutMs,
			);
			const data = (opened.data ?? {}) as Record<string, unknown>;
			if (typeof data.sessionFile === "string") restored = data.sessionFile === sessionFile;
			if (!restored) {
				await requestFrame(worker.transport, { type: "switch_session", sessionPath: sessionFile, ...modelOverride }, timeoutMs);
				restored = true;
			}
		} catch (error) {
			// Попробовать точный файл, даже если open_session отказал.
			try {
				await requestFrame(worker.transport, { type: "switch_session", sessionPath: sessionFile, ...modelOverride }, timeoutMs);
				restored = true;
			} catch (switchError) {
				return {
					ok: false,
					worker,
					sessionFile,
					sessionRestored: false,
					error: `open_session/switch_session: ${switchError instanceof Error ? switchError.message : String(switchError)}`,
					durationMs: Date.now() - started,
				};
			}
			options.log?.push("warn", `open_session failed, switch_session succeeded: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return {
		ok: true,
		worker,
		sessionFile,
		sessionRestored: restored,
		durationMs: Date.now() - started,
	};
}

/** Готовый restarter для RpcWatchdog. */
export function createRestarter(options: RestartSameSessionOptions): (sessionFile?: string) => Promise<RestartReport> {
	return (sessionFile) => restartOnSameSession({ ...options, sessionFile });
}
