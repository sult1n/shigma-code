/**
 * Санитайзер стрима локальных моделей и длинных tool-выводов.
 */
import type { TranscriptLine } from "./types.ts";

// ── усечение tool-вывода ────────────────────────────────────────────────────

export type TruncateOptions = {
	maxLines?: number;
	maxBytes?: number;
	/** Доля head в сохранённом хвосте. */
	headRatio?: number;
};

export type Truncated = {
	text: string;
	truncated: boolean;
	omittedLines: number;
	omittedBytes: number;
	originalLines: number;
};

/**
 * Ограничить вывод тулза для UI-памяти. Маркер:
 * `... truncated N lines` (+ `... truncated N bytes`, если режем байты).
 */
export function truncateToolOutput(output: string, options: TruncateOptions = {}): Truncated {
	const maxLines = options.maxLines ?? 500;
	const maxBytes = options.maxBytes ?? 64 * 1024;
	const originalBytes = Buffer.byteLength(output, "utf8");
	const lines = output.split("\n");
	if (lines.length <= maxLines && originalBytes <= maxBytes) {
		return { text: output, truncated: false, omittedLines: 0, omittedBytes: 0, originalLines: lines.length };
	}

	const ratio = Math.min(0.9, Math.max(0.1, options.headRatio ?? 0.6));
	const budget = Math.max(2, maxLines - 1);
	let headCount = Math.max(1, Math.floor(budget * ratio));
	let tailCount = Math.max(1, budget - headCount);
	if (headCount + tailCount >= lines.length) {
		headCount = Math.floor(lines.length / 2);
		tailCount = lines.length - headCount;
	}
	let head = lines.slice(0, headCount);
	let tail = lines.slice(lines.length - tailCount);
	let omitted = lines.length - headCount - tailCount;

	let headText = head.join("\n");
	let tailText = tail.join("\n");
	let marker = `... truncated ${omitted} lines`;
	let text = `${headText}\n${marker}\n${tailText}`;
	let omittedBytes = 0;

	// Байтовый лимит режем по строкам, чтобы не разорвать UTF-8.
	if (Buffer.byteLength(text, "utf8") > maxBytes) {
		const headBudget = Math.max(1, Math.floor(maxBytes * ratio) - 64);
		const tailBudget = Math.max(1, maxBytes - headBudget - 128);
		head = takeHead(head, headBudget);
		tail = takeTail(tail, tailBudget);
		headText = head.join("\n");
		tailText = tail.join("\n");
		omitted = lines.length - head.length - tail.length;
		omittedBytes = Math.max(0, originalBytes - Buffer.byteLength(`${headText}\n${tailText}`, "utf8"));
		marker = `... truncated ${omitted} lines`;
		if (omittedBytes > 0) marker += ` / ${omittedBytes} bytes`;
		text = `${headText}\n${marker}\n${tailText}`;
	}
	return { text, truncated: true, omittedLines: omitted, omittedBytes, originalLines: lines.length };
}

function takeHead(lines: string[], maxBytes: number): string[] {
	const out: string[] = [];
	let used = 0;
	for (const line of lines) {
		const bytes = Buffer.byteLength(line, "utf8") + 1;
		if (used + bytes > maxBytes) break;
		out.push(line);
		used += bytes;
	}
	return out.length > 0 ? out : [lines[0] ?? ""];
}

function takeTail(lines: string[], maxBytes: number): string[] {
	const out: string[] = [];
	let used = 0;
	for (let index = lines.length - 1; index >= 0; index -= 1) {
		const line = lines[index]!;
		const bytes = Buffer.byteLength(line, "utf8") + 1;
		if (used + bytes > maxBytes) break;
		out.unshift(line);
		used += bytes;
	}
	return out.length > 0 ? out : [lines[lines.length - 1] ?? ""];
}

// ── fallback-парсер  thinking…</think> ───────────────────────────────────────

const OPEN_TAG = "<" + "think" + ">";
const CLOSE_TAG = "<" + "/think" + ">";
const OPEN_TAGS = [OPEN_TAG, "<thinking>"];
const CLOSE_TAGS = [CLOSE_TAG, "</thinking>"];

function fullTagAt(buffer: string, tag: string): boolean {
	return buffer.slice(0, tag.length).toLowerCase() === tag;
}

function partialTagAt(buffer: string, tag: string): boolean {
	return buffer.length < tag.length && tag.startsWith(buffer.toLowerCase());
}

function longestTagPrefix(buffer: string): number {
	let longest = 0;
	const lower = buffer.toLowerCase();
	for (const tag of [...OPEN_TAGS, ...CLOSE_TAGS]) {
		const max = Math.min(buffer.length, tag.length - 1);
		for (let size = max; size > longest; size -= 1) {
			if (tag.startsWith(lower.slice(lower.length - size))) {
				longest = size;
				break;
			}
		}
	}
	return longest;
}

export type SanitizedDelta = { text: string; thinking: string };

/**
 * Stateful-парсер: тег ` thinking` может быть разрезан между любыми двумя
 * чанками. Всё до/после — обычный текст; внутри — thinking.
 */
export class ThinkTagParser {
	private buffer = "";
	private inThinking = false;

	get thinking(): boolean {
		return this.inThinking;
	}

	push(chunk: string): SanitizedDelta {
		this.buffer += chunk;
		let text = "";
		let thinking = "";
		const emit = (value: string) => {
			if (!value) return;
			if (this.inThinking) thinking += value;
			else text += value;
		};

		for (;;) {
			const lt = this.buffer.indexOf("<");
			if (lt < 0) {
				const keep = longestTagPrefix(this.buffer);
				if (keep > 0) {
					emit(this.buffer.slice(0, this.buffer.length - keep));
					this.buffer = this.buffer.slice(this.buffer.length - keep);
				} else {
					emit(this.buffer);
					this.buffer = "";
				}
				break;
			}
			if (lt > 0) {
				emit(this.buffer.slice(0, lt));
				this.buffer = this.buffer.slice(lt);
				continue;
			}
			// buffer начинается с "<"
			const open = OPEN_TAGS.find((tag) => fullTagAt(this.buffer, tag));
			if (open) {
				this.buffer = this.buffer.slice(open.length);
				this.inThinking = true;
				continue;
			}
			const close = CLOSE_TAGS.find((tag) => fullTagAt(this.buffer, tag));
			if (close) {
				this.buffer = this.buffer.slice(close.length);
				this.inThinking = false;
				continue;
			}
			if ([...OPEN_TAGS, ...CLOSE_TAGS].some((tag) => partialTagAt(this.buffer, tag))) break;
			emit("<");
			this.buffer = this.buffer.slice(1);
		}
		return { text, thinking };
	}

	/** Завершить поток: остаток уходит в текущий канал. */
	flush(): SanitizedDelta {
		const remainder = this.buffer;
		this.buffer = "";
		return this.inThinking ? { text: "", thinking: remainder } : { text: remainder, thinking: "" };
	}

	reset(): void {
		this.buffer = "";
		this.inThinking = false;
	}
}

// ── незакрытые code fences ──────────────────────────────────────────────────

const FENCE = /^(\s*)(`{3,}|~{3,})(.*)$/;

/** Если стрим оборвался внутри ``` — аккуратно закрыть fence. */
export function closeOpenCodeFence(markdown: string): string {
	let open: { char: string; length: number } | undefined;
	for (const line of markdown.split("\n")) {
		const match = FENCE.exec(line);
		if (!match) continue;
		const marker = match[2]!;
		const char = marker[0]!;
		if (!open) {
			open = { char, length: marker.length };
		} else if (char === open.char && marker.length >= open.length) {
			open = undefined;
		}
	}
	if (!open) return markdown;
	const suffix = markdown.endsWith("\n") ? "" : "\n";
	return `${markdown}${suffix}${open.char.repeat(open.length)}\n`;
}

/** Санитайзер оборванного ответа: закрыть fence и убрать хвостовой мусор. */
export function sanitizeAbortedText(markdown: string): string {
	return closeOpenCodeFence(markdown.replace(/\r\n/g, "\n"));
}

// ── линии для рендера с усечением ───────────────────────────────────────────

/** Разбить (уже усечённый) вывод на строки с гуттером номеров. */
export function toolOutputLines(output: string, options: { gutter?: number; maxLines?: number } = {}): TranscriptLine[] {
	const truncated = truncateToolOutput(output, { maxLines: options.maxLines }).text;
	return truncated.split("\n").map((line, index) => ({
		text: line,
		gutter: options.gutter ?? 0,
		meta: { line: index },
	}));
}
