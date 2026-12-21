/**
 * Индексация JSONL-сессий omp на диске и безопасное восстановление.
 *
 * Формат: `~/.omp/agent/sessions/<encoded-cwd>/<timestamp>_<sessionId>.jsonl`.
 * Первая строка — фиксированный 256-байтный title-slot (`type: "title"`),
 * затем заголовок `type: "session"`, затем дерево `SessionEntry`.
 */
import { closeSync, openSync, readFileSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { RpcError, type SessionEntry } from "../types.ts";
import type { RpcActions } from "./rpc-actions.ts";

export type SessionSummary = {
	path: string;
	id: string;
	cwd: string;
	/** ISO timestamp из заголовка. */
	timestamp: string;
	/** mtime файла (не используется для сортировки списка). */
	modified: number;
	/** Время создания сессии (header timestamp). */
	createdAt: number;
	/** Время последнего отправленного пользователем промпта. */
	lastUserPromptAt?: number;
	size: number;
	title?: string;
	model?: string;
	thinkingLevel?: string;
	messageCount: number;
	/** Короткий заголовок/превью для строки списка. */
	preview: string;
	/** Полный(ее) первый промпт для split-preview, без дополнительного чтения файла. */
	prompt?: string;
	parentSession?: string;
	/** Причина fork/дочерней сессии (`task` = субагент). */
	forkTrigger?: string;
	/** Сессия, которую продолжает этот файл (continuation, не fork). */
	continuationOf?: string;
	hasTitleSlot: boolean;
};

export type SessionIndexOptions = {
	/** Корень `sessions`; по умолчанию `~/.omp/agent/sessions` (с учётом env). */
	sessionsRoot?: string;
	/** Если задан — только bucket этой рабочей директории. */
	cwd?: string;
	/** Сканировать все проекты. */
	all?: boolean;
	limit?: number;
	/** Не читать файлы больше этого размера целиком (остаток считаем по префиксу). */
	maxFileBytes?: number;
	/** Схлопывать continuation-копии одной сессии в одну строку (по умолчанию да). */
	collapseContinuations?: boolean;
	/** Какую копию семьи предпочесть (например, текущий файл сессии). */
	preferPath?: string;
};

/** `PI_CODING_AGENT_DIR` → `<agent>/sessions`; иначе `~/.omp/agent/sessions`. */
export function defaultSessionsRoot(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
	const agentDir = env.PI_CODING_AGENT_DIR ?? join(home, ".omp", "agent");
	return join(agentDir, "sessions");
}

/** Канонический путь: симлинки схлопываются, как в самом omp. */
export function canonicalPath(path: string): string {
	try {
		return realpathSync.native(path);
	} catch {
		return resolve(path);
	}
}

/**
 * Bucket рабочей директории по правилам omp:
 * `-<relative>` под home, `-tmp-<relative>` под temp, иначе `--<encoded-absolute>--`.
 */
function encodeSessionCwdWith(cwd: string, homeCanonical: string, tempCanonical: string): string {
	const canonical = cwd;
	const under = (base: string): string | undefined => {
		const rel = relative(base, canonical);
		if (rel === "") return "";
		if (rel.startsWith("..") || rel === ".." || rel.startsWith(`..${sep}`)) return undefined;
		return rel;
	};
	const encodeRelative = (rel: string): string => rel.split(/[\\/]+/).filter(Boolean).join("-");

	const homeRel = under(homeCanonical);
	if (homeRel !== undefined) return `-${encodeRelative(homeRel)}`;
	const tempRel = under(tempCanonical);
	if (tempRel !== undefined) return `-tmp-${encodeRelative(tempRel)}`;
	const absolute = canonical.replace(/^[\\/]+/, "").replace(/[\\/]+$/, "");
	return `--${absolute.replace(/[\\/:]+/g, "-")}--`;
}

/** Bucket по каноническому (realpath) пути. */
export function encodeSessionCwd(cwd: string, home = homedir(), tempRoot = tmpdir()): string {
	return encodeSessionCwdWith(canonicalPath(cwd), canonicalPath(home), canonicalPath(tempRoot));
}

/**
 * Bucket по «сырому» (resolved, но не realpath) пути. omp может писать сессию
 * в bucket симлинка, а мы искать в bucket realpath — тогда сессия «пропадает».
 */
export function encodeSessionCwdRaw(cwd: string, home = homedir(), tempRoot = tmpdir()): string {
	return encodeSessionCwdWith(resolve(cwd), canonicalPath(home), canonicalPath(tempRoot));
}

/** `~` в cwd: оболочка обычно раскрывает, но CLI/конфиг могут передать строкой. */
export function expandHomePath(path: string, home = homedir()): string {
	const clean = path.trim();
	if (clean === "~") return home;
	if (clean.startsWith("~/")) return join(home, clean.slice(2));
	return clean;
}

function absoluteBucketName(path: string): string {
	return `--${path.replace(/^[\\/]+/, "").replace(/[\\/]+$/, "").replace(/[\\/:]+/g, "-")}--`;
}

/** Все bucket'ы, в которых omp мог сохранить сессию этого cwd. */
export function sessionDirCandidates(cwd: string, sessionsRoot = defaultSessionsRoot(), home = homedir()): string[] {
	const expanded = expandHomePath(cwd, home);
	const canonical = canonicalPath(expanded);
	const raw = resolve(expanded);
	const dirs = new Set<string>([
		join(sessionsRoot, encodeSessionCwdWith(canonical, canonicalPath(home), canonicalPath(tmpdir()))),
		join(sessionsRoot, encodeSessionCwdWith(raw, canonicalPath(home), canonicalPath(tmpdir()))),
		// HOME процесса может отличаться от HOME, под которым запускали omp.
		join(sessionsRoot, absoluteBucketName(canonical)),
		join(sessionsRoot, absoluteBucketName(raw)),
	]);
	return [...dirs];
}

/** Директория сессий для cwd. */
export function sessionDirForCwd(cwd: string, sessionsRoot = defaultSessionsRoot(), home = homedir()): string {
	return join(sessionsRoot, encodeSessionCwd(cwd, home));
}

/** Все JSONL-сессии в bucket (без рекурсии). */
function listJsonl(dir: string): string[] {
	let entries;
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
	return entries
		.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl") && !entry.name.startsWith("."))
		.map((entry) => join(dir, entry.name));
}

function walkBuckets(root: string, limit: number): string[] {
	const files: string[] = [];
	let buckets;
	try {
		buckets = readdirSync(root, { withFileTypes: true });
	} catch {
		return files;
	}
	for (const bucket of buckets) {
		if (!bucket.isDirectory() || bucket.name.startsWith(".")) continue;
		for (const file of listJsonl(join(root, bucket.name))) {
			files.push(file);
			if (files.length >= limit) return files;
		}
	}
	return files;
}

function textFromContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const record = block as Record<string, unknown>;
		if (typeof record.text === "string") parts.push(record.text);
		else if (typeof record.content === "string") parts.push(record.content);
	}
	return parts.join(" ");
}

function normalizeWhitespace(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

function timestampOf(value: unknown, fallback: number): number {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const parsed = Date.parse(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return fallback;
}

function previewOf(text: string, max = 120): string {
	const clean = normalizeWhitespace(text);
	return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

/** Полная история сообщений из локального JSONL (fallback, если RPC не отдал). */
export type DiskSessionHistory = {
	messages: unknown[];
	total: number;
	warnings: string[];
	/** Число compaction-записей в .jsonl: история до компакции остаётся в messages. */
	compactions: number;
};

/**
 * Читает `type:"message"` записи из файла сессии. Тулзы/thinking внутри
 * сообщений не теряются: их разберёт `blocksFromHistory` (с усечением).
 */
export function readSessionMessages(path: string, maxBytes = Number.POSITIVE_INFINITY): DiskSessionHistory {
	const warnings: string[] = [];
	let text: string;
	try {
		const info = statSync(path);
		if (info.size > maxBytes) {
			warnings.push(`session file is ${info.size} bytes; reading only the last ${maxBytes}`);
			const fd = openSync(path, "r");
			try {
				const start = Math.max(0, info.size - maxBytes);
				const buffer = Buffer.alloc(info.size - start);
				readSync(fd, buffer, 0, buffer.length, start);
				text = buffer.toString("utf8");
			} finally {
				closeSync(fd);
			}
			// Первая строка после произвольного смещения может быть обрезана.
			const newline = text.indexOf("\n");
			if (newline >= 0) text = text.slice(newline + 1);
		} else {
			text = readFileSync(path, "utf8");
		}
	} catch (error) {
		return { messages: [], total: 0, warnings: [`cannot read session file: ${error instanceof Error ? error.message : String(error)}`], compactions: 0 };
	}

	const messages: unknown[] = [];
	let compactions = 0;
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		let record: Record<string, unknown>;
		try {
			const parsed = JSON.parse(trimmed) as unknown;
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
			record = parsed as Record<string, unknown>;
		} catch {
			warnings.push("skipped a malformed JSONL line");
			continue;
		}
		if (record.type === "compaction") {
			compactions += 1;
			// Маркер компакции в ленте: старые сообщения остаются, но видно,
			// где контекст был переписан (omp хранит summary в этой записи).
			const summary = typeof record.summary === "string" ? record.summary : "";
			if (summary) {
				messages.push({
					role: "compactionSummary",
					summary,
					...(typeof record.tokensBefore === "number" ? { tokensBefore: record.tokensBefore } : {}),
					...(typeof record.tokensAfter === "number" ? { tokensAfter: record.tokensAfter } : {}),
					...(typeof record.method === "string" ? { method: record.method } : {}),
					slug: record.id,
					timestamp: record.timestamp,
				});
			}
			continue;
		}
		if (record.type !== "message") continue;
		const message = record.message;
		if (!message || typeof message !== "object" || Array.isArray(message)) continue;
		messages.push(message);
	}
	if (warnings.length > 0) warnings.length = Math.min(warnings.length, 20);
	return { messages, total: messages.length, warnings, compactions };
}

const USER_ROLE = /"role"\s*:\s*"user"/;

/**
 * Последний пользовательский промпт в конце большого JSONL.
 * Префикс ограничен `maxFileBytes`, поэтому для сортировки хвост читаем
 * с конца чанками и расширяем окно, пока не найдём `role: "user"`.
 */
function lastUserPromptTimestamp(path: string, size: number, fallback: number, chunk = 256 * 1024): number | undefined {
	let fd: number | undefined;
	try {
		fd = openSync(path, "r");
		const buffer = Buffer.allocUnsafe(Math.min(chunk, size));
		let end = size;
		while (end > 0) {
			const start = Math.max(0, end - Math.min(chunk, size));
			const length = end - start;
			readSync(fd, buffer, 0, length, start);
			// Границу чанка считаем началом строки только если перед ней был `\n`.
			let first = 0;
			if (start > 0) {
				const previous = Buffer.allocUnsafe(1);
				readSync(fd, previous, 0, 1, start - 1);
				first = previous[0] === 0x0a ? 0 : 1;
			}
			const lines = buffer.toString("utf8", 0, length).split("\n");
			for (let index = lines.length - 1; index >= first; index -= 1) {
				const line = lines[index]!.trim();
				if (!line || !USER_ROLE.test(line)) continue;
				try {
					const record = JSON.parse(line) as Record<string, unknown>;
					if (record.type !== "message") continue;
					const message = (record.message ?? {}) as Record<string, unknown>;
					if (message.role !== "user") continue;
					return timestampOf(record.timestamp ?? message.timestamp, fallback);
				} catch {
					// битая строка не решает сортировку
				}
			}
			end = start;
		}
		return undefined;
	} catch {
		return undefined;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

const MESSAGE_LINE = /^\s*\{\s*"type"\s*:\s*"message"\s*[,}]/;

/**
 * Быстрый подсчёт message-записей по всему файлу (без JSON.parse огромных
 * tool-строк): нужен для больших сессий, где 4 MiB-префикс обрывается на
 * одном длинном выводе тула.
 */
function countMessageLines(path: string): number {
	let fd: number | undefined;
	try {
		fd = openSync(path, "r");
		const buffer = Buffer.allocUnsafe(1024 * 1024);
		let carry = "";
		let count = 0;
		for (;;) {
			const read = readSync(fd, buffer, 0, buffer.length, null);
			if (read <= 0) break;
			carry += buffer.toString("utf8", 0, read);
			let start = 0;
			let newline = carry.indexOf("\n", start);
			while (newline >= 0) {
				const line = carry.slice(start, newline).trimStart();
				if (MESSAGE_LINE.test(line) || line.startsWith('{"type":"message"')) count += 1;
				start = newline + 1;
				newline = carry.indexOf("\n", start);
			}
			carry = carry.slice(start);
			// Одна строка больше 8 MiB: не копим её целиком, только учитываем тип.
			if (carry.length > 8 * 1024 * 1024) {
				if (carry.startsWith('{"type":"message"')) count += 1;
				carry = "";
			}
		}
		const tail = carry.trimStart();
		if (tail && (MESSAGE_LINE.test(tail) || tail.startsWith('{"type":"message"'))) count += 1;
		return count;
	} catch {
		return 0;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/** Прочитать только начало файла (без readFileSync всего 20 MiB файла). */
function readHeadText(path: string, maxBytes: number): { text: string; truncated: boolean } {
	const fd = openSync(path, "r");
	try {
		const size = statSync(path).size;
		const length = Math.max(0, Math.min(size, maxBytes));
		const buffer = Buffer.allocUnsafe(length);
		const read = length > 0 ? readSync(fd, buffer, 0, length, 0) : 0;
		return { text: buffer.toString("utf8", 0, read), truncated: size > read };
	} finally {
		closeSync(fd);
	}
}

/** Разбор одного файла сессии. Битые/чужие файлы возвращают undefined. */
export function readSessionSummary(path: string, maxFileBytes = 4 * 1024 * 1024): SessionSummary | undefined {
	let stat;
	try {
		stat = statSync(path);
	} catch {
		return undefined;
	}
	if (!stat.isFile() || stat.size === 0) return undefined;
	let raw: string;
	try {
		const head = readHeadText(path, maxFileBytes);
		raw = head.text;
		// Хвост большого файла мог разрезать строку — последнюю неполную отбрасываем.
		if (head.truncated && !raw.endsWith("\n")) {
			const cut = raw.lastIndexOf("\n");
			raw = cut >= 0 ? raw.slice(0, cut + 1) : "";
		}
	} catch {
		return undefined;
	}

	const lines = raw.split("\n");

	let hasTitleSlot = false;
	let title: string | undefined;
	let header: Record<string, unknown> | undefined;
	let model: string | undefined;
	let thinkingLevel: string | undefined;
	let firstPrompt = "";
	let firstAssistant = "";
	let messageCount = 0;
	let lastUserPromptAt: number | undefined;

	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index]!.trim();
		if (!line) continue;
		let record: Record<string, unknown>;
		try {
			record = JSON.parse(line) as Record<string, unknown>;
		} catch {
			// Битая строка после валидного заголовка не должна убивать индекс.
			if (!header) return undefined;
			continue;
		}
		const type = typeof record.type === "string" ? record.type : "";
		if (type === "title" && !hasTitleSlot) {
			hasTitleSlot = true;
			if (typeof record.title === "string" && record.title.trim()) title = record.title.trim();
			continue;
		}
		if (type === "session" && !header) {
			header = record;
			continue;
		}
		if (!header) continue;
		if (type === "message") {
			messageCount += 1;
			const message = (record.message ?? {}) as Record<string, unknown>;
			const role = typeof message.role === "string" ? message.role : "";
			const text = textFromContent(message.content);
			if (role === "user") {
				lastUserPromptAt = timestampOf(record.timestamp ?? message.timestamp, stat.mtimeMs);
				if (!firstPrompt) firstPrompt = text;
			}
			if (role === "assistant" && !firstAssistant) firstAssistant = text;
			if (role === "assistant" && typeof message.model === "string" && message.model) model = message.model;
			if (role === "assistant" && typeof message.thinkingLevel === "string") thinkingLevel = message.thinkingLevel;
			continue;
		}
		if (type === "model_change") {
			if (typeof record.model === "string") model = record.model;
			else if (typeof record.provider === "string" && typeof record.modelId === "string") {
				model = `${record.provider}/${record.modelId}`;
			}
			continue;
		}
		if (type === "thinking_level_change" && typeof record.thinkingLevel === "string") {
			thinkingLevel = record.thinkingLevel;
			continue;
		}
		if (type === "title_change" && typeof record.title === "string" && record.title.trim()) {
			title = record.title.trim();
		}
	}

	if (!header || typeof header.id !== "string" || typeof header.cwd !== "string") return undefined;
	if (typeof header.title === "string" && header.title.trim()) title = title || header.title.trim();

	// Файл больше лимита: префикс мог разрезаться на первой длинной tool-строке
	// (даже до первого сообщения). Считаем message-записи по всему файлу и
	// последний промпт ищем в хвосте, а не отбрасываем сессию как пустую.
	if (stat.size > maxFileBytes) {
		messageCount = Math.max(messageCount, countMessageLines(path));
		const tailPrompt = lastUserPromptTimestamp(path, stat.size, stat.mtimeMs);
		if (tailPrompt !== undefined) lastUserPromptAt = tailPrompt;
	}

	const createdAt = timestampOf(header.timestamp, stat.mtimeMs);
	return {
		path,
		id: header.id,
		cwd: header.cwd,
		timestamp: typeof header.timestamp === "string" ? header.timestamp : new Date(stat.mtimeMs).toISOString(),
		modified: stat.mtimeMs,
		createdAt,
		lastUserPromptAt,
		size: stat.size,
		title,
		model,
		thinkingLevel,
		messageCount,
		preview: previewOf(firstPrompt || firstAssistant || title || ""),
		prompt: previewOf(firstPrompt || firstAssistant || title || "", 2000),
		parentSession: typeof header.parentSession === "string" ? header.parentSession : undefined,
		forkTrigger: typeof header.forkTrigger === "string" ? header.forkTrigger : undefined,
		continuationOf: typeof header.continuationOf === "string" ? header.continuationOf : undefined,
		hasTitleSlot,
	};
}

/** Полный (не обрезанный) текст первого промпта пользователя для split-preview. */
export function readSessionPromptText(path: string): string | undefined {
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
	for (const line of raw.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		let record: Record<string, unknown>;
		try {
			record = JSON.parse(trimmed) as Record<string, unknown>;
		} catch {
			continue;
		}
		if (record.type !== "message") continue;
		const message = (record.message ?? {}) as Record<string, unknown>;
		if (message.role !== "user") continue;
		const text = textFromContent(message.content).trim();
		if (text) return text;
	}
	return undefined;
}

/** cwd из заголовка файла (лёгкое чтение первых КБ, без разбора всей сессии). */
function readHeaderCwd(path: string): string | undefined {
	try {
		const { text } = readHeadText(path, 64 * 1024);
		for (const line of text.split("\n")) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			let record: Record<string, unknown>;
			try {
				record = JSON.parse(trimmed) as Record<string, unknown>;
			} catch {
				continue;
			}
			if (record.type === "session" && typeof record.cwd === "string") return record.cwd;
		}
	} catch {
		// файл исчез/нечитаем
	}
	return undefined;
}

function normalizedCwdKey(path: string, home: string): string {
	const expanded = expandHomePath(path, home);
	const canonical = canonicalPath(expanded).replace(/[\\/]+$/, "");
	return canonical || "/";
}

/** Один и тот же каталог с учётом `~`, relative-путей, `..` и симлинков. */
export function sameCwd(a: string, b: string, home = homedir()): boolean {
	return normalizedCwdKey(a, home) === normalizedCwdKey(b, home);
}

/** Нужно ли перезапускать backend при переходе из `currentCwd` в `targetCwd`. */
export function shouldRestartForCwd(currentCwd: string | undefined, targetCwd: string | undefined): boolean {
	if (!targetCwd) return false;
	if (!currentCwd) return true;
	return !sameCwd(currentCwd, targetCwd);
}

/** Список сессий: по умолчанию для `cwd`, иначе все. Свежие сверху. */
export function indexSessions(options: SessionIndexOptions = {}): SessionSummary[] {
	const root = options.sessionsRoot ?? defaultSessionsRoot();
	const limit = options.limit ?? 500;
	const home = homedir();
	let files: string[];
	let cwdFilter: Set<string> | undefined;
	if (options.all || !options.cwd) {
		files = walkBuckets(root, limit * 4);
	} else {
		cwdFilter = new Set([
			normalizedCwdKey(options.cwd, home),
			normalizedCwdKey(expandHomePath(options.cwd, home), home),
		]);
		// 1) быстрые bucket'ы для canonical/raw/absolute/home-вариантов cwd;
		// 2) сверка заголовка session.cwd во всех bucket'ах — сессия не теряется,
		//    если omp писал в другой HOME/симлинк/с trailing slash.
		const seen = new Set<string>();
		files = [];
		for (const dir of sessionDirCandidates(options.cwd, root, home)) {
			for (const file of listJsonl(dir)) {
				if (seen.has(file)) continue;
				seen.add(file);
				files.push(file);
			}
		}
		for (const file of walkBuckets(root, limit * 8)) {
			if (seen.has(file)) continue;
			seen.add(file);
			const headerCwd = readHeaderCwd(file);
			if (!headerCwd) continue;
			if (!cwdFilter.has(normalizedCwdKey(headerCwd, home))) continue;
			files.push(file);
		}
	}
	const summaries: SessionSummary[] = [];
	for (const file of files) {
		const summary = readSessionSummary(file, options.maxFileBytes);
		// Субагентские (task) сессии не показываем в /sessions.
		if (summary && summary.forkTrigger !== "task") summaries.push(summary);
	}
	const visible = options.collapseContinuations === false ? summaries : collapseContinuationFamilies(summaries, options.preferPath);
	visible.sort((a, b) => {
		const aPrompt = a.lastUserPromptAt;
		const bPrompt = b.lastUserPromptAt;
		if (aPrompt !== undefined && bPrompt !== undefined && aPrompt !== bPrompt) return bPrompt - aPrompt;
		if (aPrompt !== undefined && bPrompt === undefined) return -1;
		if (aPrompt === undefined && bPrompt !== undefined) return 1;
		return b.createdAt - a.createdAt;
	});
	return visible.slice(0, limit);
}

/** Одна логическая сессия = цепочка файлов, связанных `continuationOf`. */
function collapseContinuationFamilies(
	summaries: readonly SessionSummary[],
	preferPath?: string,
): SessionSummary[] {
	const byId = new Map<string, SessionSummary>();
	for (const summary of summaries) byId.set(summary.id, summary);
	const familyOf = (summary: SessionSummary): string => {
		let current = summary;
		const seen = new Set<string>();
		while (current.continuationOf && !seen.has(current.id)) {
			seen.add(current.id);
			const parent = byId.get(current.continuationOf);
			if (!parent) return current.continuationOf;
			current = parent;
		}
		return current.id;
	};
	const families = new Map<string, SessionSummary[]>();
	for (const summary of summaries) {
		const key = familyOf(summary);
		const family = families.get(key);
		if (family) family.push(summary);
		else families.set(key, [summary]);
	}
	const pick = (family: readonly SessionSummary[]): SessionSummary => {
		if (family.length === 1) return family[0]!;
		let best = family[0]!;
		const rank = (summary: SessionSummary): number[] => [
			preferPath && summary.path === preferPath ? 1 : 0,
			summary.lastUserPromptAt ?? Number.NEGATIVE_INFINITY,
			summary.messageCount,
			summary.createdAt,
			summary.size,
		];
		for (let index = 1; index < family.length; index += 1) {
			const candidate = family[index]!;
			const a = rank(candidate);
			const b = rank(best);
			for (let field = 0; field < a.length; field += 1) {
				if (a[field]! > b[field]!) {
					best = candidate;
					break;
				}
				if (a[field]! < b[field]!) break;
			}
		}
		return best;
	};
	return [...families.values()].map(pick);
}

/** Найти сессию по id или по имени файла. */
export function findSession(sessions: readonly SessionSummary[], idOrPath: string): SessionSummary | undefined {
	return sessions.find((session) => session.id === idOrPath || session.path === idOrPath || basename(session.path).includes(idOrPath));
}

/** Компактная подпись строки сессии для пикера. */
export function formatSessionRow(summary: SessionSummary): { title: string; description: string } {
	const stamp = (() => {
		// В списке видно время последнего промпта: по нему же и отсортировано.
		const date = new Date(summary.lastUserPromptAt ?? summary.timestamp);
		if (Number.isNaN(date.getTime())) return summary.timestamp;
		const pad = (n: number) => String(n).padStart(2, "0");
		return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
	})();
	const project = summary.cwd.split(/[\\/]+/).filter(Boolean).pop() ?? summary.cwd;
	const title = summary.title || summary.preview || "(empty session)";
	const description = [stamp, project, summary.model ?? "model ?", `${summary.messageCount} msgs`].join(" · ");
	return { title, description };
}

// ── безопасное восстановление ───────────────────────────────────────────────

export type OpenSessionOutcome =
	| {
			status: "opened";
			sessionDir: string;
			sessionFile?: string;
			resumed?: boolean;
			cancelled?: boolean;
	  }
	| { status: "cancelled"; sessionDir: string }
	| {
			status: "model_unavailable";
			sessionDir: string;
			sessionFile?: string;
			requestedModel?: string;
			error: string;
			/** Выбрать fallback-модель и повторить открытие. */
			chooseFallback: (provider: string, modelId: string) => Promise<OpenSessionOutcome>;
	  }
	| { status: "failed"; sessionDir: string; sessionFile?: string; error: string; code?: string };

export type OpenSessionTarget = {
	/** Конкретный файл — используем `switch_session`. */
	sessionFile?: string;
	/** Директория — используем `open_session`. */
	sessionDir?: string;
	/** cwd для вычисления директории. */
	cwd?: string;
	/** Явная fallback-модель (пропускает проверку сохранённой). */
	provider?: string;
	modelId?: string;
};

const MODEL_RESTORE_RE = /Could not restore model\s+([^\s]+)/i;

/** `provider/modelId` → пара; первый слэш — разделитель. */
export function splitModelRef(ref: string): { provider: string; modelId: string } | undefined {
	const slash = ref.indexOf("/");
	if (slash <= 0 || slash === ref.length - 1) return undefined;
	return { provider: ref.slice(0, slash), modelId: ref.slice(slash + 1) };
}

export type OpenSessionDeps = {
	actions: Pick<RpcActions, "waitForReady" | "openSession" | "switchSession">;
	readyTimeoutMs?: number;
};

/**
 * Открыть сессию ТОЛЬКО после `ready`, без CLI-флага `-r`:
 * `open_session` (директория) или `switch_session` (файл).
 *
 * Если сохранённая модель недоступна, omp отвечает
 * `Could not restore model <provider/id>`; возвращаем специальный статус с
 * колбэком `chooseFallback`, а не отправляем транскрипт в другую модель молча.
 */
export async function openSessionSafely(target: OpenSessionTarget, deps: OpenSessionDeps): Promise<OpenSessionOutcome> {
	const sessionDir = target.sessionDir ?? (target.cwd ? sessionDirForCwd(target.cwd) : "");
	await deps.actions.waitForReady(deps.readyTimeoutMs ?? 15_000);
	const open = async (provider?: string, modelId?: string): Promise<OpenSessionOutcome> => {
		try {
			if (target.sessionFile) {
				const result = await deps.actions.switchSession(target.sessionFile, provider, modelId);
				if (result.cancelled) return { status: "cancelled", sessionDir };
				return { status: "opened", sessionDir, sessionFile: target.sessionFile };
			}
			if (!sessionDir) return { status: "failed", sessionDir, error: "sessionDir or sessionFile is required" };
			const result = await deps.actions.openSession(sessionDir, provider, modelId);
			if (result.cancelled) return { status: "cancelled", sessionDir };
			return {
				status: "opened",
				sessionDir,
				sessionFile: result.sessionFile,
				resumed: result.resumed,
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const match = MODEL_RESTORE_RE.exec(message);
			if (match?.[1]) {
				const requested = match[1];
				return {
					status: "model_unavailable",
					sessionDir,
					sessionFile: target.sessionFile,
					requestedModel: requested,
					error: message,
					chooseFallback: (fallbackProvider, fallbackModelId) => open(fallbackProvider, fallbackModelId),
				};
			}
			const code = error instanceof RpcError ? error.code : undefined;
			return { status: "failed", sessionDir, sessionFile: target.sessionFile, error: message, code };
		}
	};
	return open(target.provider, target.modelId);
}

/** Развернуть дерево сессии в плоские строки для UI/тестов. */
export function flattenEntries(entries: readonly SessionEntry[], leafId: string | null): Array<{ entry: SessionEntry; depth: number; active: boolean }> {
	const children = new Map<string | null, SessionEntry[]>();
	for (const entry of entries) {
		const key = entry.parentId ?? null;
		const list = children.get(key) ?? [];
		list.push(entry);
		children.set(key, list);
	}
	const active = new Set<string>();
	if (leafId) {
		const byId = new Map(entries.map((entry) => [entry.id, entry]));
		let cursor: SessionEntry | undefined = byId.get(leafId);
		while (cursor) {
			active.add(cursor.id);
			cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
		}
	}
	const out: Array<{ entry: SessionEntry; depth: number; active: boolean }> = [];
	const visit = (parent: string | null, depth: number) => {
		for (const entry of children.get(parent) ?? []) {
			out.push({ entry, depth, active: active.has(entry.id) });
			visit(entry.id, depth + 1);
		}
	};
	for (const entry of children.get(null) ?? []) {
		out.push({ entry, depth: 0, active: active.has(entry.id) });
		visit(entry.id, 1);
	}
	return out;
}

/** Проверить, что файл сессии реально существует (перед восстановлением). */

