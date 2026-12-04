/**
 * Диагностика shigma-code: синхронный файловый лог, crash-dump и хвост для
 * `/logs`. Всё, что здесь происходит, обязано быть best-effort: ошибки записи
 * не должны ронять TUI и не должны мешать `cleanupTerminal()`.
 */
import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { LogEntry } from "./types.ts";

export type DiagnosticLevel =
	| "trace"
	| "start"
	| "exit"
	| "info"
	| "warn"
	| "error"
	| "rpc"
	| "ui"
	| "turn"
	| "telemetry"
	| "fatal";

/** Инъекция файловых операций для unit-тестов ротации и fallback. */
export type DiagnosticIO = {
	appendFile(path: string, data: string): void;
	readFile(path: string): string;
	mkdir(path: string): void;
	rename(from: string, to: string): void;
	remove(path: string): void;
	size(path: string): number;
	writeFile(path: string, data: string): void;
};

export type DiagnosticLoggerOptions = {
	path?: string;
	fallbackPath?: string;
	crashPath?: string;
	/** Максимальный размер одного файла до ротации. */
	maxBytes?: number;
	/** Сколько последних строк держать в памяти для crash-dump. */
	maxRecent?: number;
	now?: () => number;
	io?: DiagnosticIO;
	env?: NodeJS.ProcessEnv;
	home?: string;
	/** Версия приложения для заголовков. */
	version?: string;
};

const nodeIO: DiagnosticIO = {
	appendFile: (path, data) => appendFileSync(path, data),
	readFile: (path) => readFileSync(path, "utf8"),
	mkdir: (path) => mkdirSync(path, { recursive: true }),
	rename: (from, to) => renameSync(from, to),
	remove: (path) => {
		try {
			rmSync(path, { force: true });
		} catch {
			// файла уже нет
		}
	},
	size: (path) => {
		try {
			return statSync(path).size;
		} catch {
			return 0;
		}
	},
	writeFile: (path, data) => writeFileSync(path, data),
};

const DEFAULT_MAX_BYTES = 1_500_000; // ~1.5 MB на файл, плюс один .1
const DEFAULT_MAX_RECENT = 300;
const MAX_LINE_BYTES = 8 * 1024;

export function stateDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
	const base = env.XDG_STATE_HOME?.trim() || join(home, ".local", "state");
	return join(base, "shigma-code");
}

export function defaultLogPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
	return env.SHIGMA_LOG_FILE?.trim() || join(stateDir(env, home), "shigma.log");
}

export function defaultFallbackLogPath(env: NodeJS.ProcessEnv = process.env): string {
	return env.SHIGMA_LOG_FALLBACK?.trim() || "/tmp/shigma-code.log";
}

export function defaultCrashPath(env: NodeJS.ProcessEnv = process.env): string {
	return env.SHIGMA_CRASH_LOG?.trim() || "/tmp/shigma-crash.log";
}

function truncateLine(line: string, maxBytes = MAX_LINE_BYTES): string {
	if (Buffer.byteLength(line, "utf8") <= maxBytes) return line;
	let end = line.length;
	while (end > 0 && Buffer.byteLength(line.slice(0, end), "utf8") > maxBytes - 32) end -= 1;
	return `${line.slice(0, end)}… [truncated]`;
}

function safeJson(value: unknown): string {
	try {
		const text = JSON.stringify(value);
		if (text === undefined) return "";
		return text.length > MAX_LINE_BYTES ? `${text.slice(0, MAX_LINE_BYTES)}…` : text;
	} catch {
		return "[unserializable]";
	}
}

function errorText(error: unknown): { message: string; stack?: string; cause?: string } {
	if (error instanceof Error) {
		return {
			message: error.message,
			stack: error.stack,
			cause: error.cause === undefined ? undefined : errorText(error.cause).message,
		};
	}
	return { message: String(error) };
}

/**
 * Синхронный диагностический логгер. `log()` никогда не бросает; при
 * недоступном основном пути один раз переключается на fallback.
 */
export class DiagnosticLogger {
	path: string;
	readonly crashPath: string;
	readonly maxBytes: number;
	readonly version: string;
	private readonly fallbackPath: string;
	private readonly io: DiagnosticIO;
	private readonly now: () => number;
	private readonly maxRecent: number;
	private readonly recentLines: string[] = [];
	private bytes = 0;
	private disabled = false;

	constructor(options: DiagnosticLoggerOptions = {}) {
		const env = options.env ?? process.env;
		const home = options.home ?? homedir();
		this.io = options.io ?? nodeIO;
		this.now = options.now ?? Date.now;
		this.maxBytes = Math.max(256, options.maxBytes ?? DEFAULT_MAX_BYTES);
		this.maxRecent = Math.max(10, options.maxRecent ?? DEFAULT_MAX_RECENT);
		this.version = options.version ?? "dev";
		this.path = options.path ?? defaultLogPath(env, home);
		this.fallbackPath = options.fallbackPath ?? defaultFallbackLogPath(env);
		this.crashPath = options.crashPath ?? defaultCrashPath(env);
		this.ensureWritable();
	}

	/** Принудительно перечитать размер файла (после внешней ротации). */
	refreshSize(): void {
		this.bytes = this.io.size(this.path);
	}

	log(level: DiagnosticLevel, message: string, data?: unknown): void {
		const at = this.now();
		const header = `${new Date(at).toISOString()} pid=${process.pid} [${level}] ${message}`;
		const line = truncateLine(data === undefined ? header : `${header} ${safeJson(data)}`);
		this.pushRecent(line);
		this.append(`${line}\n`);
	}

	/** Последние строки из памяти — для crash-dump и `/logs`. */
	recent(limit = 30): string[] {
		return this.recentLines.slice(-Math.max(0, limit));
	}

	/** Последние строки с диска, приведённые к LogEntry для LogsModal. */
	tailEntries(limit = 50): LogEntry[] {
		const lines = this.tail(limit);
		return lines.map((text) => {
			const match = /^(\d{4}-\d{2}-\d{2}T[^\s]+)/.exec(text);
			const at = match ? Date.parse(match[1]!) : this.now();
			return { at: Number.isFinite(at) ? at : this.now(), level: "log", text };
		});
	}

	/** Последние строки с диска (с fallback на память). */
	tail(limit = 50): string[] {
		try {
			const text = this.io.readFile(this.path);
			const lines = text.split(/\r?\n/).filter(Boolean);
			return lines.slice(-Math.max(0, limit));
		} catch {
			return this.recent(limit);
		}
	}

	/**
	 * Полный синхронный crash-dump. Возвращает путь, по которому пытались
	 * записать (даже если запись не удалась — вызывающий печатает его).
	 */
	writeCrash(error: unknown, context: Record<string, unknown> = {}): string {
		const parsed = errorText(error);
		const memory = process.memoryUsage();
		const lines = [
			`shigma-code crash dump`,
			`time: ${new Date(this.now()).toISOString()}`,
			`version: ${this.version}`,
			`pid: ${process.pid}`,
			`node: ${process.version}`,
			`bun: ${(process.versions as Record<string, string | undefined>).bun ?? "no"}`,
			`message: ${parsed.message}`,
			`stack:`,
			parsed.stack ?? "(no stack)",
			...(parsed.cause ? [`cause: ${parsed.cause}`] : []),
			`memory: rss=${memory.rss} heapUsed=${memory.heapUsed} heapTotal=${memory.heapTotal} external=${memory.external}`,
			`context: ${safeJson(context)}`,
			`recent log (${this.recentLines.length} lines):`,
			...this.recent(40),
			"",
		];
		const text = lines.join("\n");
		try {
			this.io.mkdir(dirname(this.crashPath));
			this.io.writeFile(this.crashPath, text);
		} catch {
			// /tmp должен быть доступен; если нет — остаётся память и stderr
		}
		return this.crashPath;
	}

	private pushRecent(line: string): void {
		this.recentLines.push(line);
		while (this.recentLines.length > this.maxRecent) this.recentLines.shift();
	}

	private ensureWritable(): void {
		try {
			this.io.mkdir(dirname(this.path));
			this.bytes = this.io.size(this.path);
		} catch {
			this.failover();
		}
	}

	private failover(): void {
		if (this.disabled || this.path === this.fallbackPath) {
			this.disabled = true;
			return;
		}
		this.path = this.fallbackPath;
		try {
			this.io.mkdir(dirname(this.path));
			this.bytes = this.io.size(this.path);
		} catch {
			this.disabled = true;
		}
	}

	private append(data: string): void {
		if (this.disabled) return;
		const bytes = Buffer.byteLength(data, "utf8");
		this.rotateIfNeeded(bytes);
		try {
			this.io.appendFile(this.path, data);
			this.bytes += bytes;
		} catch {
			this.failover();
			if (this.disabled) return;
			try {
				this.io.appendFile(this.path, data);
				this.bytes += bytes;
			} catch {
				this.disabled = true;
			}
		}
	}

	private rotateIfNeeded(incoming: number): void {
		if (this.maxBytes <= 0) return;
		if (this.bytes <= 0) this.bytes = this.io.size(this.path);
		if (this.bytes + incoming <= this.maxBytes) return;
		const rotated = `${this.path}.1`;
		this.io.remove(rotated);
		try {
			this.io.rename(this.path, rotated);
		} catch {
			// файла ещё нет или ротация недоступна — продолжаем писать
		}
		this.bytes = 0;
	}
}
