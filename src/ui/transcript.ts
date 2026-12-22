/**
 * Плоская модель ленты для выделения мышью.
 *
 * Каждая запись — ровно одна визуальная строка терминала. Длинные логические
 * строки предварительно переносятся по ширине, поэтому координата
 * (row, charOffset) всегда совпадает с тем, что видит пользователь.
 */
import type { AssistantBlock, Block, ThinkingBlock, TurnGroupBlock, UiState } from "../state/types.ts";
import { turnGroupSummarySegments } from "../state/turn-groups.ts";
import type { ThemeColors } from "../themes/index.ts";
import { formatContext, formatDuration, formatRate, formatThinkingDuration, formatTokens, tokensPerSecond } from "../state/metrics.ts";
import { contentRows, formatToolDuration, parseOmpDiff, summarizeTool } from "../format/tools.ts";
import {
	DEFAULT_TOOL_DISPLAY_VARIANT,
	parseComposingTool,
	type ComposingPreviewRow,
	type ComposingToolPreview,
} from "../format/tool-display.ts";
import { mixHex } from "./styled.ts";
import { STATIC_THINKING_STAR } from "./animation.ts";

export type LinePart = { text: string; fg: string; bg?: string; bold?: boolean };

export type ClickTarget = { kind: "tool" | "thinking" | "turnGroup"; id: string };

export type ViewLine = {
	parts: LinePart[];
	text: string;
	/** Первые N символов невыделяемы (номера строк/гуттер). */
	gutter: number;
	selectable: boolean;
	/** true — визуальное продолжение предыдущей логической строки. */
	softWrap: boolean;
	/** Пробелы между словами, выпавшие на границе мягкого переноса. */
	softWrapSeparator?: string;
	blockId?: string;
	kind: string;
	/** Фон всей строки (плашка пользователя). */
	bg?: string;
	/** Клик по строке переключает конкретный блок. */
	click?: ClickTarget;
};

/** Ширина кодовой точки в терминальных клетках (Cyrillic = 1, CJK = 2). */
export function charWidth(codePoint: number): number {
	if (codePoint === 0) return 0;
	if (codePoint < 32 || (codePoint >= 0x7f && codePoint < 0xa0)) return 0;
	// Combining marks and zero-width joiners.
	if (
		(codePoint >= 0x0300 && codePoint <= 0x036f) ||
		(codePoint >= 0x1ab0 && codePoint <= 0x1aff) ||
		(codePoint >= 0x1dc0 && codePoint <= 0x1dff) ||
		(codePoint >= 0x20d0 && codePoint <= 0x20ff) ||
		(codePoint >= 0xfe20 && codePoint <= 0xfe2f) ||
		codePoint === 0x200b ||
		codePoint === 0x200c ||
		codePoint === 0x200d
	) {
		return 0;
	}
	if (
		(codePoint >= 0x1100 && codePoint <= 0x115f) ||
		codePoint === 0x2329 ||
		codePoint === 0x232a ||
		(codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
		(codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
		(codePoint >= 0xf900 && codePoint <= 0xfaff) ||
		(codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
		(codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
		(codePoint >= 0xff00 && codePoint <= 0xff60) ||
		(codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
		(codePoint >= 0x1f300 && codePoint <= 0x1f64f) ||
		(codePoint >= 0x1f900 && codePoint <= 0x1f9ff) ||
		(codePoint >= 0x20000 && codePoint <= 0x3fffd)
	) {
		return 2;
	}
	return 1;
}

export function displayWidth(text: string): number {
	let width = 0;
	for (const char of text) width += charWidth(char.codePointAt(0)!);
	return width;
}

/** Display-column → UTF-16 index. */
export function columnToIndex(text: string, column: number): number {
	const target = Math.max(0, column);
	let cell = 0;
	let index = 0;
	for (const char of text) {
		if (cell >= target) break;
		const width = charWidth(char.codePointAt(0)!);
		if (cell + width > target) break;
		cell += width;
		index += char.length;
	}
	return index;
}

export type WrappedSegment = { text: string; start: number; end: number };

/**
 * Знаки, которые не должны начинать новую строку: точка, запятая, скобки,
 * кавычки и т.п. Переносим их вместе с предыдущим словом (включая комбинации
 * `).`, `.)`, `...`).
 */
const TRAILING_PUNCTUATION = new Set([
	".",
	",",
	":",
	";",
	"!",
	"?",
	"…",
	")",
	"]",
	"}",
	"»",
	"”",
	"\"",
	"'",
	"’",
	"`",
]);

function isTrailingPunctuation(char: string): boolean {
	return TRAILING_PUNCTUATION.has(char);
}

function isPunctuationOnly(text: string): boolean {
	if (text.length === 0) return false;
	for (const char of text) if (!isTrailingPunctuation(char)) return false;
	return true;
}

/** Разделить `word.` на основу `word` и хвост пунктуации `.`. */
function splitTrailingPunctuation(text: string): { base: string; suffix: string } {
	let index = text.length;
	while (index > 0 && isTrailingPunctuation(text[index - 1]!)) index -= 1;
	return { base: text.slice(0, index), suffix: text.slice(index) };
}

/**
 * Есть ли в диапазоне содержательный символ (не пробел и не пунктуация).
 * Нужно, чтобы не приклеивать пунктуацию к пустой/пунктуационной строке.
 */
function hasWordContent(text: string, start: number, end: number): boolean {
	for (let index = start; index < end; index += 1) {
		const char = text[index]!;
		if (!/\s/.test(char) && !isTrailingPunctuation(char)) return true;
	}
	return false;
}

/** Строка состоит только из пробелов и/или завершающей пунктуации. */
function isBlankOrPunctuation(text: string): boolean {
	for (const char of text) {
		if (!/\s/.test(char) && !isTrailingPunctuation(char)) return false;
	}
	return true;
}

/**
 * Переносит одну логическую строку по display-ширине, сохраняя UTF-16
 * диапазоны. Пунктуация в конце строки не отрывается: если следующий символ —
 * `.`/`,`/`)` и т.п., он остаётся в текущем сегменте (строка может стать на
 * 1–2 клетки шире limit). Пустые строки дают один пустой сегмент.
 */
export function wrapLineText(text: string, width: number): WrappedSegment[] {
	const limit = Math.max(1, width);
	if (text.length === 0) return [{ text: "", start: 0, end: 0 }];
	const segments: WrappedSegment[] = [];
	let start = 0;
	let cell = 0;
	let index = 0;
	for (const char of text) {
		const charWidthValue = charWidth(char.codePointAt(0)!);
		if (cell > 0 && cell + charWidthValue > limit) {
			const segment = text.slice(start, index);
			const keepPunctuation =
				isTrailingPunctuation(char) && (hasWordContent(text, start, index) || isBlankOrPunctuation(segment));
			if (!keepPunctuation) {
				segments.push({ text: segment, start, end: index });
				start = index;
				cell = 0;
			}
		}
		cell += charWidthValue;
		index += char.length;
	}
	if (start < text.length || segments.length === 0) segments.push({ text: text.slice(start), start, end: text.length });
	return segments;
}

type WordChunk = {
	start: number;
	end: number;
	/** Текст без разделителей — для расчёта ширины и переноса. */
	clean: string;
};

/**
 * Разбиение на слова по пробелам, где отдельно стоящая пунктуация
 * приклеивается к предыдущему слову. Диапазоны остаются в координатах
 * исходной строки, чтобы styled parts и выделение не разъехались.
 */
function splitWordChunks(text: string): WordChunk[] {
	const chunks: WordChunk[] = [];
	for (const match of text.matchAll(/\S+/g)) {
		const start = match.index!;
		const end = start + match[0].length;
		if (isPunctuationOnly(match[0]) && chunks.length > 0) {
			const previous = chunks[chunks.length - 1]!;
			previous.end = end;
			previous.clean += match[0];
			continue;
		}
		chunks.push({ start, end, clean: match[0] });
	}
	return chunks;
}

/**
 * Слово, которое не влезает в limit, режем по символам, но хвостовую
 * пунктуацию оставляем приклеенной к последнему куску. Если основа слова
 * влезает, а слово целиком — нет только из-за пунктуации, не режем вовсе:
 * всё слово уедет на следующую строку.
 */
function splitLongWord(word: string, limit: number): string[] {
	const { base, suffix } = splitTrailingPunctuation(word);
	if (base.length === 0 || displayWidth(base) <= limit) return [word];
	const pieces = wrapLineText(base, limit).map((piece) => piece.text);
	if (suffix) pieces[pieces.length - 1] = `${pieces[pieces.length - 1] ?? ""}${suffix}`;
	return pieces.length > 0 ? pieces : [word];
}

/**
 * Перенос по границам слов. Длинное слово, не влезающее в строку, режется
 * только как крайний случай (URL/идентификатор), обычный текст — по пробелам.
 * Пунктуация остаётся приклеенной к слову и никогда не оказывается одна.
 */
export function wrapWordText(text: string, width: number): string[] {
	const limit = Math.max(1, width);
	const out: string[] = [];
	let line = "";
	const flush = () => {
		if (line) out.push(line);
		line = "";
	};
	for (const word of splitWordChunks(text).map((chunk) => chunk.clean)) {
		const wordWidth = displayWidth(word);
		const { base } = splitTrailingPunctuation(word);
		const splittable = wordWidth > limit && base.length > 0 && displayWidth(base) > limit;
		if (splittable) {
			flush();
			const pieces = splitLongWord(word, limit);
			for (const piece of pieces.slice(0, -1)) out.push(piece);
			line = pieces[pieces.length - 1] ?? "";
			continue;
		}
		if (!line) {
			line = word;
			continue;
		}
		if (displayWidth(line) + 1 + wordWidth <= limit) line += ` ${word}`;
		else {
			out.push(line);
			line = word;
		}
	}
	flush();
	return out;
}

/**
 * Перенос по словам с сохранением UTF-16 диапазонов исходной строки.
 * В отличие от `wrapWordText` подходит для styled parts и выделения.
 */
export function wrapWordSegments(text: string, width: number): WrappedSegment[] {
	const limit = Math.max(1, width);
	if (text.length === 0) return [{ text: "", start: 0, end: 0 }];
	const chunks = splitWordChunks(text);
	if (chunks.length === 0) return [{ text: "", start: 0, end: 0 }];
	const segments: WrappedSegment[] = [];
	let currentStart = -1;
	let currentEnd = -1;
	let firstChunk = true;
	const pushCurrent = () => {
		if (currentStart >= 0 && currentEnd > currentStart) {
			segments.push({ text: text.slice(currentStart, currentEnd), start: currentStart, end: currentEnd });
		}
		currentStart = -1;
		currentEnd = -1;
	};
	for (const chunk of chunks) {
		const chunkWidth = displayWidth(chunk.clean);
		const { base: cleanBase } = splitTrailingPunctuation(chunk.clean);
		const splittable = chunkWidth > limit && cleanBase.length > 0 && displayWidth(cleanBase) > limit;
		if (splittable) {
			// Длинное слово режем по символам. Если на текущей строке уже есть
			// начало (маркер `● ` или предыдущие слова), сначала добиваем её —
			// иначе маркер оказался бы один на строке.
			const combinedStart = currentStart >= 0 ? currentStart : firstChunk ? 0 : chunk.start;
			const combined = text.slice(combinedStart, chunk.end);
			const pieces = wrapLineText(combined, limit);
			for (const piece of pieces.slice(0, -1)) {
				segments.push({ text: piece.text, start: combinedStart + piece.start, end: combinedStart + piece.end });
			}
			const last = pieces[pieces.length - 1];
			if (last) {
				currentStart = combinedStart + last.start;
				currentEnd = chunk.end;
			}
			firstChunk = false;
			continue;
		}
		if (currentStart < 0) {
			// Сохраняем ведущие пробелы только в самой первой строке (отступы кода).
			currentStart = firstChunk ? 0 : chunk.start;
			currentEnd = chunk.end;
			firstChunk = false;
			continue;
		}
		if (displayWidth(text.slice(currentStart, chunk.end)) <= limit) currentEnd = chunk.end;
		else {
			pushCurrent();
			currentStart = chunk.start;
			currentEnd = chunk.end;
		}
	}
	pushCurrent();
	return segments.length > 0 ? segments : [{ text: "", start: 0, end: 0 }];
}

function clipParts(parts: readonly LinePart[], start: number, end: number): LinePart[] {
	const out: LinePart[] = [];
	let cursor = 0;
	for (const part of parts) {
		const from = cursor;
		const to = cursor + part.text.length;
		cursor = to;
		const left = Math.max(start, from);
		const right = Math.min(end, to);
		if (right <= left) continue;
		out.push({ ...part, text: part.text.slice(left - from, right - from) });
	}
	return out;
}

function addWrapped(
	target: ViewLine[],
	parts: readonly LinePart[],
	options: {
		width: number;
		gutter?: number;
		blockId?: string;
		kind: string;
		bg?: string;
		click?: ClickTarget;
		selectable?: boolean;
		/** Дополнительный отступ для строк-продолжений. */
		continuationIndent?: number;
		/** Постоянный префикс (например, `  │ `) на каждой строке. */
		prefix?: readonly LinePart[];
		/** Префикс строк-продолжений; по умолчанию совпадает с `prefix`. */
		continuationPrefix?: readonly LinePart[];
	},
): void {
	const text = parts.map((part) => part.text).join("");
	const prefixText = options.prefix?.map((part) => part.text).join("") ?? "";
	const continuationPrefixText = options.continuationPrefix?.map((part) => part.text).join("") ?? prefixText;
	const prefixWidth = Math.max(prefixText.length, continuationPrefixText.length);
	// Сначала переносим по словам (пунктуация остаётся приклеенной к слову),
	// затем рисуем сегменты как есть: OpenTUI не должен переносить их повторно.
	const segments = wrapWordSegments(text, Math.max(1, options.width - prefixWidth));
	segments.forEach((segment, index) => {
		const isContinuation = index > 0;
		const segmentParts = clipParts(parts, segment.start, segment.end);
		const separator = isContinuation && index > 0 ? text.slice(segments[index - 1]!.end, segment.start) : "";
		if (options.prefix) {
			const linePrefix =
				isContinuation && options.continuationPrefix ? options.continuationPrefix : options.prefix;
			const linePrefixText = linePrefix.map((part) => part.text).join("");
			target.push({
				parts: [...linePrefix, ...segmentParts],
				text: `${linePrefixText}${segment.text}`,
				gutter: linePrefixText.length,
				selectable: options.selectable ?? true,
				softWrap: isContinuation,
				...(separator ? { softWrapSeparator: separator } : {}),
				blockId: options.blockId,
				kind: options.kind,
				bg: options.bg,
				click: options.click,
			});
			return;
		}
		const indent = isContinuation ? (options.continuationIndent ?? 0) : 0;
		const indentFg = parts.find((part) => part.text.length > 0)?.fg ?? "";
		const renderedParts =
			indent > 0 ? [{ text: " ".repeat(indent), fg: indentFg } as LinePart, ...segmentParts] : segmentParts;
		target.push({
			parts: renderedParts,
			text: (indent > 0 ? " ".repeat(indent) : "") + segment.text,
			gutter: isContinuation ? indent : (options.gutter ?? 0),
			selectable: options.selectable ?? true,
			softWrap: isContinuation,
			...(separator ? { softWrapSeparator: separator } : {}),
			blockId: options.blockId,
			kind: options.kind,
			bg: options.bg,
			click: options.click,
		});
	});
}

function spacer(): ViewLine {
	return { parts: [], text: "", gutter: 0, selectable: false, softWrap: false, kind: "spacer" };
}

/** Добавить пустую строку, если предыдущая строка ещё не пустая. */
function pushSpacer(target: ViewLine[]): void {
	if (target[target.length - 1]?.kind === "spacer") return;
	target.push(spacer());
}

function textParts(text: string, fg: string, bold = false): LinePart[] {
	return text.length > 0 ? [{ text, fg, bold }] : [];
}

/** Небольшой инлайн-парсер markdown: код в бэктиках и **жирный**. */
export type InlineToken = { text: string; code?: boolean; bold?: boolean };

function pushInlineToken(out: InlineToken[], text: string, code: boolean, bold: boolean): void {
	if (!text) return;
	const previous = out[out.length - 1];
	if (previous && previous.code === (code || undefined) && previous.bold === (bold || undefined)) {
		previous.text += text;
		return;
	}
	out.push({ text, code: code || undefined, bold: bold || undefined });
}

function parseInline(text: string, bold: boolean): InlineToken[] {
	const out: InlineToken[] = [];
	let buffer = "";
	const flush = () => {
		pushInlineToken(out, buffer, false, bold);
		buffer = "";
	};
	let index = 0;
	while (index < text.length) {
		const char = text[index]!;
		if (char === "`") {
			const end = text.indexOf("`", index + 1);
			if (end < 0) {
				buffer += char;
				index += 1;
				continue;
			}
			flush();
			pushInlineToken(out, text.slice(index + 1, end), true, bold);
			index = end + 1;
			continue;
		}
		if (char === "*" && text[index + 1] === "*") {
			const end = text.indexOf("**", index + 2);
			if (end < 0) {
				buffer += "**";
				index += 2;
				continue;
			}
			flush();
			for (const token of parseInline(text.slice(index + 2, end), true)) {
				pushInlineToken(out, token.text, token.code === true, token.bold === true);
			}
			index = end + 2;
			continue;
		}
		buffer += char;
		index += 1;
	}
	flush();
	return out;
}

/** Разобрать инлайн-markdown в токены без символов разметки. */
export function parseInlineMarkdown(text: string): InlineToken[] {
	return parseInline(text, false);
}

function inlineTokensToParts(tokens: readonly InlineToken[], colors: ThemeColors): LinePart[] {
	return tokens
		.filter((token) => token.text.length > 0)
		.map((token) => ({
			text: token.text,
			fg: token.code ? colors.inlineCode : colors.fg,
			...(token.bold ? { bold: true } : {}),
		}));
}

/** Разметить одну строку инлайн-markdown цветами темы. */
export function inlineMarkdownParts(text: string, colors: ThemeColors): LinePart[] {
	return inlineTokensToParts(parseInlineMarkdown(text), colors);
}

/** Разбить строку таблицы на ячейки без крайних `|`. */
export function splitTableRow(line: string): string[] {
	let trimmed = line.trim();
	if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
	if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
	return trimmed.split("|").map((cell) => cell.trim());
}

/** Строка-разделитель markdown-таблицы (`|---|:--:|`). */
export function isTableSeparator(line: string): boolean {
	const trimmed = line.trim();
	if (!trimmed.includes("|")) return false;
	const cells = splitTableRow(trimmed);
	return cells.length > 0 && cells.every((cell) => /^:?-{1,}:?$/.test(cell));
}

function tableCellWidth(cell: string): number {
	return displayWidth(parseInlineMarkdown(cell).map((token) => token.text).join(""));
}

function tableBorder(widths: readonly number[], left: string, middle: string, right: string, colors: ThemeColors): LinePart[] {
	const spans = widths.map((width) => "─".repeat(width + 2)).join(middle);
	return [{ text: `${left}${spans}${right}`, fg: colors.rule }];
}

function renderTableRow(cells: readonly string[], widths: readonly number[], colors: ThemeColors, header: boolean): LinePart[] {
	const parts: LinePart[] = [{ text: "│", fg: colors.rule }];
	cells.forEach((cell, index) => {
		if (index > 0) parts.push({ text: "│", fg: colors.rule });
		parts.push({ text: " ", fg: colors.rule });
		const tokens = parseInlineMarkdown(cell);
		const used = displayWidth(tokens.map((token) => token.text).join(""));
		for (const token of tokens) {
			parts.push({
				text: token.text,
				fg: token.code ? colors.inlineCode : colors.fg,
				...(header || token.bold ? { bold: true } : {}),
			});
		}
		const pad = Math.max(0, (widths[index] ?? used) - used);
		if (pad > 0) parts.push({ text: " ".repeat(pad), fg: colors.fg, ...(header ? { bold: true } : {}) });
		parts.push({ text: " ", fg: colors.rule });
	});
	parts.push({ text: "│", fg: colors.rule });
	return parts;
}

/**
 * Отрисовать таблицу сеткой, как в макете: внешняя рамка, разделитель шапки
 * и `│` между колонками. Никаких сырых `|---|` в ленте.
 */
export function renderMarkdownTable(rows: readonly (readonly string[])[], colors: ThemeColors): LinePart[][] {
	const columnCount = Math.max(1, ...rows.map((row) => row.length));
	const normalized = rows.map((row) => Array.from({ length: columnCount }, (_, index) => row[index] ?? ""));
	const widths = Array.from({ length: columnCount }, (_, column) =>
		Math.max(1, ...normalized.map((row) => tableCellWidth(row[column] ?? ""))),
	);
	const out: LinePart[][] = [];
	out.push(tableBorder(widths, "┌", "┬", "┐", colors));
	normalized.forEach((row, index) => {
		out.push(renderTableRow(row, widths, colors, index === 0));
		if (index === 0) out.push(tableBorder(widths, "├", "┼", "┤", colors));
	});
	out.push(tableBorder(widths, "└", "┴", "┘", colors));
	return out;
}

/** Строка — элемент маркированного или нумерованного списка. */
function isListItem(line: string): boolean {
	return /^(?:[-*+]|\d+[.)])\s+/.test(line.trimStart());
}

/**
 * Markdown ассистента → логические строки частей. Возвращает строки до
 * переноса: вызывающий пропускает их через addWrapped/wrapLineText, поэтому
 * soft-wrap и координаты выделения остаются корректными.
 *
 * Пустой массив — намеренный spacer между markdown-блоками. Внутри код-фенсов
 * и строк таблицы пустые строки не добавляются; ведущий/хвостовой spacer не
 * нужен, его добавляет обёртка ассистента.
 */
type MarkdownParseState = {
	inCode: boolean;
	paragraphOpen: boolean;
	listOpen: boolean;
	previous: "none" | "paragraph" | "code" | "table" | "list";
};

function emptyMarkdownState(): MarkdownParseState {
	return { inCode: false, paragraphOpen: false, listOpen: false, previous: "none" };
}

function parseMarkdownLines(
	source: readonly string[],
	colors: ThemeColors,
	out: LinePart[][],
	state: MarkdownParseState,
): void {
	const pushSpacer = () => {
		if (out.length === 0 || out[out.length - 1]!.length === 0) return;
		out.push([]);
	};
	let { inCode, paragraphOpen, listOpen, previous } = state;
	for (let index = 0; index < source.length; index += 1) {
		const line = source[index]!;
		if (line.trimStart().startsWith("```")) {
			if (!inCode) {
				pushSpacer();
				paragraphOpen = false;
				listOpen = false;
				previous = "code";
			}
			inCode = !inCode;
			continue;
		}
		if (inCode) {
			out.push(textParts(line, colors.codeBlock));
			continue;
		}
		if (!line.trim()) {
			paragraphOpen = false;
			listOpen = false;
			continue;
		}
		if (line.includes("|") && index + 1 < source.length && isTableSeparator(source[index + 1]!)) {
			pushSpacer();
			const rows: string[][] = [splitTableRow(line)];
			let cursor = index + 2;
			while (cursor < source.length) {
				const candidate = source[cursor]!;
				if (isTableSeparator(candidate)) {
					cursor += 1;
					continue;
				}
				if (!candidate.trim() || !candidate.includes("|")) break;
				rows.push(splitTableRow(candidate));
				cursor += 1;
			}
			for (const row of renderMarkdownTable(rows, colors)) out.push(row);
			index = cursor - 1;
			paragraphOpen = false;
			listOpen = false;
			previous = "table";
			continue;
		}
		const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
		if (heading) {
			pushSpacer();
			out.push([{ text: heading[2]!, fg: colors.fg, bold: true }]);
			paragraphOpen = false;
			listOpen = false;
			previous = "paragraph";
			continue;
		}
		if (isListItem(line)) {
			if (!listOpen) {
				pushSpacer();
				listOpen = true;
			}
			out.push(inlineMarkdownParts(line, colors));
			paragraphOpen = false;
			previous = "list";
			continue;
		}
		if (!paragraphOpen || listOpen || previous === "table" || previous === "code") {
			pushSpacer();
		}
		out.push(inlineMarkdownParts(line, colors));
		paragraphOpen = true;
		listOpen = false;
		previous = "paragraph";
	}
	state.inCode = inCode;
	state.paragraphOpen = paragraphOpen;
	state.listOpen = listOpen;
	state.previous = previous;
}

export function renderMarkdownLines(text: string, colors: ThemeColors): LinePart[][] {
	const out: LinePart[][] = [];
	parseMarkdownLines(text.split("\n"), colors, out, emptyMarkdownState());
	return out;
}

export type MarkdownLineCache = {
	prefixText: string;
	prefixLines: LinePart[][];
	lastText?: string;
	lastLines?: LinePart[][];
	completeText?: string;
	completeLines?: LinePart[][];
};

export function createMarkdownLineCache(): MarkdownLineCache {
	return { prefixText: "", prefixLines: [] };
}

/** Конец последнего пустого абзаца вне code fence — стабильная граница. */
function markdownSafeCut(text: string): number {
	const lines = text.split("\n");
	let inCode = false;
	let offset = 0;
	let cut = 0;
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index]!;
		const isLast = index === lines.length - 1;
		if (line.trimStart().startsWith("```")) {
			inCode = !inCode;
		} else if (!inCode && line.trim().length === 0 && !isLast) {
			cut = offset + line.length + 1;
		}
		offset += line.length + (isLast ? 0 : 1);
	}
	return cut;
}

/**
 * Инкрементальный markdown для активного стрима: завершённые абзацы до
 * последнего `\n\n` кешируются, каждый тик перепарсивается только текущий
 * хвост. Завершённый блок один раз проходит полный проход.
 */
export function renderMarkdownLinesCached(
	text: string,
	colors: ThemeColors,
	cache: MarkdownLineCache,
	complete = false,
): LinePart[][] {
	if (complete) {
		if (cache.completeText === text && cache.completeLines) return cache.completeLines;
		const lines = renderMarkdownLines(text, colors);
		cache.completeText = text;
		cache.completeLines = lines;
		return lines;
	}
	if (!text.startsWith(cache.prefixText)) {
		cache.prefixText = "";
		cache.prefixLines = [];
		cache.lastText = undefined;
		cache.lastLines = undefined;
	}
	const cut = markdownSafeCut(text);
	if (cut > cache.prefixText.length) {
		const chunk = text.slice(cache.prefixText.length, cut);
		const out = [...cache.prefixLines];
		parseMarkdownLines(chunk.split("\n"), colors, out, emptyMarkdownState());
		cache.prefixText = text.slice(0, cut);
		cache.prefixLines = out;
	} else if (cut < cache.prefixText.length) {
		cache.prefixText = "";
		cache.prefixLines = [];
	}
	if (cache.lastText === text && cache.lastLines) return cache.lastLines;
	const tail = text.slice(cache.prefixText.length);
	const out = [...cache.prefixLines];
	if (tail.length > 0) parseMarkdownLines(tail.split("\n"), colors, out, emptyMarkdownState());
	cache.lastText = text;
	cache.lastLines = out;
	return out;
}
function truncateDisplay(text: string, width: number): string {
	if (width <= 0) return "";
	if (displayWidth(text) <= width) return text;
	if (width === 1) return "…";
	let out = "";
	let used = 0;
	const target = width - 1;
	for (const char of text) {
		const size = charWidth(char.codePointAt(0)!);
		if (used + size > target) break;
		out += char;
		used += size;
	}
	return `${out}…`;
}

function assistantFooter(block: Extract<Block, { kind: "assistant" }>, colors: ThemeColors, width: number): ViewLine[] {
	const metrics = block.metrics;
	if (!metrics) return [];
	// tok/s — только по активному стримингу LLM, не по wall-clock хода:
	// трёхминутный `wait` не должен размывать скорость до 0.8 tok/s.
	const rate = tokensPerSecond(metrics.outputTokens, metrics.streamMs ?? metrics.durationMs);
	const rateText = rate !== undefined ? formatRate(rate) : "";
	const leftBase = `shigma code · ${metrics.model} · ${formatThinkingDuration(metrics.durationMs)}`;
	const left = rateText ? `${leftBase} · ${rateText}` : leftBase;
	const right = formatContext(metrics.contextUsed, metrics.contextLimit);
	const prefix = "  └ ";
	const effective = Math.max(20, width - 2);
	const total = displayWidth(left) + displayWidth(right) + displayWidth(prefix) + 1;
	if (total <= effective) {
		const gap = Math.max(1, effective - displayWidth(left) - displayWidth(right) - displayWidth(prefix));
		return [
			{
				parts: [
					{ text: prefix, fg: colors.dim },
					{ text: left, fg: colors.muted },
					{ text: " ".repeat(gap), fg: colors.bg },
					{ text: right, fg: colors.dim },
				],
				text: `${prefix}${left}${" ".repeat(gap)}${right}`,
				gutter: 2,
				selectable: true,
				softWrap: false,
				blockId: block.id,
				kind: "assistant",
			},
		];
	}

	// Не помещается в одну строку: гарантируем, что первая строка не обрежется
	// посреди `tok/s`. Если базовая часть влезает — переносим rate на вторую.
	const room = Math.max(1, effective - displayWidth(prefix));
	const firstLine = displayWidth(left) <= room ? left : displayWidth(leftBase) <= room ? leftBase : truncateDisplay(leftBase, room);
	const secondParts: LinePart[] = [{ text: "    ", fg: colors.dim }];
	const secondText: string[] = [];
	if (firstLine !== left && rateText) {
		secondParts.push({ text: rateText, fg: colors.muted }, { text: " · ", fg: colors.dim });
		secondText.push(rateText);
	}
	secondParts.push({ text: right, fg: colors.dim });
	secondText.push(right);

	return [
		{
			parts: [
				{ text: prefix, fg: colors.dim },
				{ text: firstLine, fg: colors.muted },
			],
			text: `${prefix}${firstLine}`,
			gutter: 2,
			selectable: true,
			softWrap: false,
			blockId: block.id,
			kind: "assistant",
		},
		{
			parts: secondParts,
			text: `    ${secondText.join(" · ")}`,
			gutter: 4,
			selectable: true,
			softWrap: false,
			blockId: block.id,
			kind: "assistant",
		},
	];
}

/**
 * Заголовок блока reasoning. Вынесен отдельно, чтобы тикер мог обновлять
 * только одну текстовую строку, не пересобирая всё дерево OpenTUI.
 */
export function formatThinkingHeader(
	block: ThinkingBlock,
	colors: ThemeColors,
	now = Date.now(),
	star = STATIC_THINKING_STAR,
): ViewLine {
	const elapsed =
		block.durationMs !== undefined
			? block.durationMs
			: block.endedAt !== undefined
				? Math.max(0, block.endedAt - block.startedAt)
				: Math.max(1, now - block.startedAt);
	const duration = elapsed > 0 ? ` · ${formatThinkingDuration(elapsed)}` : "";
	const tokens = formatTokens(Math.max(0, Math.round(block.text.length / 4)));
	const glyph = block.endedAt === undefined ? star : STATIC_THINKING_STAR;
	return {
		parts: [
			{ text: `${glyph} `, fg: colors.accent },
			{ text: "Thinking", fg: colors.thinking },
			{ text: `${duration} · ${tokens} tokens · `, fg: colors.muted },
			{ text: block.expanded ? "▾ collapse" : "▸ expand", fg: colors.dim },
		],
		text: `${glyph} Thinking${duration} · ${tokens} tokens · ${block.expanded ? "▾ collapse" : "▸ expand"}`,
		gutter: 0,
		selectable: true,
		softWrap: false,
		blockId: block.id,
		kind: "thinking",
		click: { kind: "thinking", id: block.id },
	};
}

/**
 * Собрать визуальные строки ленты. `width` — ширина текстовой области
 * (терминал минус отступы/скроллбар).
 */
export type TranscriptFlags = {
	/** В ленте уже есть строка tool `todo` — activity-дубль не нужен. */
	hasTodoTool?: boolean;
	/** Есть живой activity-блок Task — сырой `task`-тул не рисуем. */
	hasTaskActivity?: boolean;
	/** Инкрементальный Markdown-рендер активного assistant-блока. */
	renderMarkdown?: (block: AssistantBlock, text: string, colors: ThemeColors) => LinePart[][];
	/** Текущий кадр звёздочки активного Thinking. */
	thinkingStar?: string;
	/** Цвет пульсации точки выполняющегося тулза. */
	toolPulseColor?: string;
	/** Тулзы, чья строка резюме сейчас вспыхивает --success после завершения. */
	toolFlashIds?: ReadonlySet<string>;
	/** Плашка пользователя, подсвеченная после jump. */
	highlightUserId?: string;
	/** Подсказка клавиши отмены в pending-резюме инструментов. */
	cancelHint?: string;
};

/** Заголовок свёрнутой серии шагов: одна строка без переносов. */
export function formatTurnGroupHeader(
	block: TurnGroupBlock,
	colors: ThemeColors,
	expanded: boolean,
	width: number,
): ViewLine {
	const segments = turnGroupSummarySegments(block.steps);
	const suffix = expanded ? "▾ collapse" : "▸ expand";
	const prefix = "✻ ";
	const effective = Math.max(20, width - 1);
	const room = Math.max(4, effective - displayWidth(prefix) - displayWidth(suffix) - 3);
	const isCount = (segment: string) =>
		/^(?:read|edited|searched|ran) \d+ / .test(segment) || /^\d+ steps?$/.test(segment);
	const selected = [...segments];
	// Длинные перечисления не режем посреди слова: убираем счётчики
	// с конца, оставляя Thought / thinking tok / failed и `expand`.
	while (selected.length > 0 && displayWidth(selected.join(" · ")) > room) {
		const index = selected.findLastIndex(isCount);
		if (index < 0) break;
		selected.splice(index, 1);
	}
	const summary = selected.join(" · ") || "steps";
	const shown = truncateDisplay(summary, room);
	const failed = segments.find((segment) => /^\d+ failed$/.test(segment));
	const failedAt = failed ? shown.indexOf(failed) : -1;
	const summaryParts: LinePart[] =
		failedAt >= 0
			? [
					{ text: shown.slice(0, failedAt), fg: colors.muted },
					{ text: failed!, fg: colors.warn },
					{ text: shown.slice(failedAt + failed!.length), fg: colors.muted },
				]
			: [{ text: shown, fg: colors.muted }];
	return {
		parts: [
			{ text: prefix, fg: colors.accent },
			...summaryParts,
			{ text: " · ", fg: colors.dim },
			{ text: suffix, fg: colors.dim },
		],
		text: `${prefix}${shown} · ${suffix}`,
		gutter: 0,
		selectable: true,
		softWrap: false,
		blockId: block.id,
		kind: "turnGroup",
		click: { kind: "turnGroup", id: block.id },
	};
}

export function buildTranscriptLines(
	state: UiState,
	colors: ThemeColors,
	width: number,
	now = Date.now(),
	flags: TranscriptFlags = {},
): ViewLine[] {
	const lines: ViewLine[] = [];
	const textWidth = Math.max(16, width);
	const hasTodoTool =
		flags.hasTodoTool ??
		state.blocks.some(
			(block) => block.kind === "tool" && ["todo", "todo_write", "todowrite"].includes(block.name.toLowerCase()),
		);
	const hasTaskActivity =
		flags.hasTaskActivity ?? state.blocks.some((block) => block.kind === "activity" && block.id === "activity-agents");

	let previousHadFooter = false;
	for (const block of state.blocks) {
		switch (block.kind) {
			case "user": {
				// Футер хода уже визуально отделяет следующий user-turn:
				// не добавляем вторую пустую строку перед серой плашкой.
				if (!previousHadFooter) pushSpacer(lines);
				const bodyWidth = Math.max(1, textWidth - 4);
				const highlighted = flags.highlightUserId === block.id;
				const lineBg = highlighted ? mixHex(colors.userBg, colors.accent, 0.18) : colors.userBg;
				// Серая плашка ровно по высоте текста: без пустых строк сверху/снизу.
				const logical = block.text.split("\n");
				logical.forEach((source, index) => {
					const userSegments = wrapWordSegments(source, bodyWidth);
					for (const [segmentIndex, segment] of userSegments.entries()) {
						const firstLine = index === 0 && segmentIndex === 0;
						const separator = segmentIndex > 0 ? source.slice(userSegments[segmentIndex - 1]!.end, segment.start) : "";
						const prefix = firstLine ? "> " : "  ";
						const prefixParts: LinePart[] = highlighted
							? [
									{ text: prefix.slice(0, 1), fg: colors.bg, bg: colors.accent },
									{ text: prefix.slice(1), fg: colors.accent },
								]
							: [{ text: prefix, fg: firstLine ? colors.accent : colors.muted }];
						lines.push({
							parts: [...prefixParts, { text: segment.text, fg: colors.fg }],
							text: `${prefix}${segment.text}`,
							gutter: 2,
							selectable: true,
							softWrap: segmentIndex > 0,
							...(separator ? { softWrapSeparator: separator } : {}),
							blockId: block.id,
							kind: "user",
							bg: lineBg,
						});
					}
				});
				for (const [index, mimeType] of (block.images ?? []).entries()) {
					const firstLine = block.text.length === 0 && index === 0;
					const prefix = firstLine ? "> " : "  ";
					const label = `[image] ${mimeType}`;
					lines.push({
						parts: [
							{ text: prefix, fg: firstLine ? colors.accent : colors.muted },
							{ text: label, fg: colors.accent },
						],
						text: `${prefix}${label}`,
						gutter: 2,
						selectable: true,
						softWrap: false,
						blockId: block.id,
						kind: "user",
						bg: lineBg,
					});
				}
				break;
			}
			case "thinking": {
				pushSpacer(lines);
				lines.push(formatThinkingHeader(block, colors, now, flags.thinkingStar ?? STATIC_THINKING_STAR));
				if (block.expanded) {
					const bodyWidth = Math.max(8, textWidth - 4);
					for (const source of block.text.split("\n")) {
						if (!source.trim()) continue;
						const thinkingSegments = wrapWordSegments(source, bodyWidth);
						for (const [index, segment] of thinkingSegments.entries()) {
							const wrapped = segment.text;
							const separator = index > 0 ? source.slice(thinkingSegments[index - 1]!.end, segment.start) : "";
							lines.push({
								parts: [
									{ text: "  │ ", fg: colors.rule },
									{ text: wrapped, fg: colors.thinking },
								],
								text: `  │ ${wrapped}`,
								gutter: 4,
								selectable: true,
								softWrap: index > 0,
								...(separator ? { softWrapSeparator: separator } : {}),
								blockId: block.id,
								kind: "thinking",
							});
						}
					}
				}
				break;
			}
			case "tool": {
				const displayVariant = state.toolDisplayVariant ?? DEFAULT_TOOL_DISPLAY_VARIANT;
				const composingPreview = block.streaming ? parseComposingTool(block.name, block.streaming.rawArgs) : undefined;
				// Вариант 4: composing-тул живёт только в Gen Bar, в ленте появляется
				// после tool_execution_start (block.streaming очищается tool_call).
				if (composingPreview && displayVariant === 4) break;
				// task-тул возвращает «Spawned agent ... read proc://» мгновенно, а
				// живой статус агента ведёт activity-блок. Не дублируем строку.
				if (hasTaskActivity && ["task", "task_write", "subagent"].includes(block.name.toLowerCase())) break;
				pushSpacer(lines);
				const summary = summarizeTool(block.name, block.args, block.details, block.status, {
					now,
					startedAt: block.startedAt,
					cancelHint: flags.cancelHint,
				});
				const label = composingPreview ? composingPreview.label : summary.label;
				const detail = composingPreview
					? composingPreview.meta
						? `(${composingPreview.meta})`
						: undefined
					: summary.detail;
				const todoTool = ["todo", "todo_write", "todowrite"].includes(block.name.toLowerCase());
				const todoMatch = todoTool ? /^\((\d+)\/(\d+)/.exec(summary.detail ?? "") : null;
				const todoIncomplete = Boolean(todoMatch && Number(todoMatch[1]) < Number(todoMatch[2]));
				const pulseColor = flags.toolPulseColor ?? colors.accent;
				const flashing = block.status === "ok" && (flags.toolFlashIds?.has(block.id) ?? false);
				const dot =
					block.status === "error"
						? colors.warn
						: todoIncomplete
							? colors.accent
							: block.status === "pending"
								? pulseColor
								: colors.success;
				const labelFg = block.status === "error" ? colors.warn : flashing ? colors.success : colors.fg;
				const exclude = (block.args as Record<string, unknown> | undefined)?.excludeFromContext === true;
				lines.push({
					parts: [
						{ text: "● ", fg: dot },
						{ text: label, fg: labelFg, bold: true },
						...(detail ? [{ text: `  ${detail}`, fg: colors.muted }] : []),
						...(exclude ? [{ text: "  no-context", fg: colors.dim }] : []),
					],
					text: `● ${label}${detail ? `  ${detail}` : ""}${exclude ? "  no-context" : ""}`,
					gutter: 0,
					selectable: true,
					softWrap: false,
					blockId: block.id,
					kind: "tool",
					click: { kind: "tool", id: block.id },
				});
				if (composingPreview) {
					appendComposingPreview(lines, composingPreview, displayVariant, colors, textWidth, block.id);
				} else if (block.expanded) {
					for (const detailLine of toolDetailLines(block, colors)) {
						const total = detailLine.parts.reduce((sum, part) => sum + part.text.length, 0);
						const prefix = clipParts(detailLine.parts, 0, detailLine.gutter);
						const content = clipParts(detailLine.parts, detailLine.gutter, total);
						addWrapped(lines, content, {
							width: textWidth,
							gutter: detailLine.gutter,
							prefix,
							blockId: block.id,
							kind: "tool",
							selectable: true,
						});
					}
				}
				break;
			}
			case "turnGroup": {
				pushSpacer(lines);
				const expanded = block.expanded;
				lines.push(formatTurnGroupHeader(block, colors, expanded, textWidth));
				if (expanded) {
					lines.push(
						...buildTranscriptLines({ ...state, blocks: block.steps }, colors, textWidth, now, flags),
					);
				} else {
					pushSpacer(lines);
				}
				break;
			}
			case "assistant": {
				pushSpacer(lines);
				const rendered = flags.renderMarkdown
					? flags.renderMarkdown(block, block.text, colors)
					: renderMarkdownLines(block.text, colors);
				let firstContent = true;
				rendered.forEach((parts) => {
					if (parts.length === 0) {
						pushSpacer(lines);
						return;
					}
					const border = /^[┌├└]/.test(parts[0]?.text ?? "");
					const prefix: LinePart = { text: firstContent && !border ? "● " : "  ", fg: colors.fg };
					if (!border) firstContent = false;
					addWrapped(lines, [prefix, ...parts], {
						width: textWidth - 2,
						gutter: 2,
						blockId: block.id,
						kind: "assistant",
						continuationIndent: 2,
					});
				});
				const footer = assistantFooter(block, colors, textWidth);
				if (footer.length > 0) {
					// Футер примыкает к последней строке ответа: пустые строки
					// остаются только между абзацами/списками/кодом внутри текста.
					while (lines[lines.length - 1]?.kind === "spacer") lines.pop();
					lines.push(...footer);
					// Один ровный отступ после футера: до следующего user-turn
					// или до Gen Bar / линии композера в конце ленты.
					pushSpacer(lines);
				}
				break;
			}
			case "activity": {
				// Если сам тул `todo` уже нарисован строкой с раскрытием, activity-
				// дубль не нужен.
				if (block.id === "activity-todos" && hasTodoTool) break;
				pushSpacer(lines);
				const dot =
					block.tone === "running"
						? colors.accent
						: block.tone === "success"
							? colors.success
							: block.tone === "warn"
								? colors.warn
								: colors.muted;
				const parts: LinePart[] = [{ text: block.label, fg: colors.fg, bold: true }];
				if (block.detail) parts.push({ text: `  ${block.detail}`, fg: colors.muted });
				addWrapped(lines, parts, {
					width: textWidth,
					blockId: block.id,
					kind: "activity",
					prefix: [{ text: "● ", fg: dot }],
					continuationPrefix: [{ text: "  ", fg: dot }],
				});
				break;
			}
			case "notice": {
				pushSpacer(lines);
				if (block.level === "error") {
					addWrapped(lines, textParts(block.text, colors.warn), {
						width: textWidth,
						blockId: block.id,
						kind: "notice",
						prefix: [{ text: "● ", fg: colors.warn }],
						continuationPrefix: [{ text: "  ", fg: colors.warn }],
					});
					break;
				}
				addWrapped(lines, textParts(block.text, colors.muted), {
					width: textWidth,
					blockId: block.id,
					kind: "notice",
				});
				break;
			}
			case "metrics":
				// Метрики уже нарисованы футером ассистента.
				break;
			default:
				break;
		}
		previousHadFooter = block.kind === "assistant" && block.metrics !== undefined;
	}
	// Ровно одна пустая строка внизу ленты перед Gen Bar / композером.
	pushSpacer(lines);
	return lines;
}

/**
 * Body стримящегося tool call: вариант 2 — последние 3 строки, вариант 3 —
 * весь поток. Оформление повторяет reference: `│`-гуттер, номера строк для
 * Write, цветные +/- для Edit, курсор `▎` на последней строке.
 */
function appendComposingPreview(
	target: ViewLine[],
	preview: ComposingToolPreview,
	variant: number,
	colors: ThemeColors,
	width: number,
	blockId: string,
): void {
	if (!preview.supported || preview.rows.length === 0) return;
	if (variant !== 2 && variant !== 3) return;
	const tail = variant === 2;
	const rows = tail ? preview.rows.slice(-3) : preview.rows;
	const offset = tail ? preview.rows.length - rows.length : 0;
	const bodyFg = tail ? colors.thinking : colors.muted;
	const border: LinePart = { text: "  │ ", fg: colors.rule };
	rows.forEach((row: ComposingPreviewRow, index: number) => {
		const isLast = offset + index === preview.rows.length - 1;
		const cursor: LinePart[] = isLast ? [{ text: "▎", fg: colors.accent }] : [];
		if (row.kind === "diff") {
			const fg = row.sign === "+" ? colors.success : colors.warn;
			addWrapped(target, [{ text: `${row.sign} ${row.text}`, fg }, ...cursor], {
				width,
				prefix: [border],
				blockId,
				kind: "tool",
				selectable: true,
			});
			return;
		}
		if (row.kind === "code") {
			const numberText = `${String(row.line).padStart(4)} `;
			const number: LinePart = { text: numberText, fg: colors.dim };
			const numberPadding: LinePart = { text: " ".repeat(numberText.length), fg: colors.dim };
			addWrapped(target, [{ text: row.text, fg: bodyFg }, ...cursor], {
				width,
				prefix: [border, number],
				continuationPrefix: [border, numberPadding],
				blockId,
				kind: "tool",
				selectable: true,
			});
			return;
		}
		addWrapped(target, [{ text: row.text, fg: bodyFg }, ...cursor], {
			width,
			prefix: [border],
			blockId,
			kind: "tool",
			selectable: true,
		});
	});
}

type DetailLine = { parts: LinePart[]; text: string; gutter: number };

function toolDetailLines(block: Extract<Block, { kind: "tool" }>, colors: ThemeColors): DetailLine[] {
	const out: DetailLine[] = [];
	const row = (line: number | undefined, marker: string, text: string, fg: string) => {
		const number = line === undefined ? "" : `${String(line).padStart(4)} `;
		const prefix = "  │ ";
		out.push({
			parts: [
				{ text: prefix, fg: colors.rule },
				{ text: number, fg: colors.dim },
				{ text: `${marker}${text}`, fg },
			],
			text: `${prefix}${number}${marker}${text}`,
			gutter: prefix.length + number.length,
		});
	};

	if (block.status === "error") {
		for (const line of block.output.split("\n").slice(0, 8)) row(undefined, "", line, colors.warn);
		return out;
	}

	const details = (block.details ?? {}) as Record<string, unknown>;
	const name = block.name.toLowerCase();

	if (name === "todo" || name === "todo_write" || name === "todowrite") {
		const phases = Array.isArray(details.phases) ? details.phases : Array.isArray(details.todoPhases) ? details.todoPhases : [];
		for (const phase of phases) {
			const record = phase && typeof phase === "object" ? (phase as Record<string, unknown>) : {};
			const phaseName = typeof record.name === "string" ? record.name : "";
			if (phaseName) row(undefined, "", phaseName, colors.muted);
			const tasks = Array.isArray(record.tasks) ? record.tasks : [];
			for (const task of tasks) {
				const entry = task && typeof task === "object" ? (task as Record<string, unknown>) : {};
				const status = String(entry.status ?? "pending");
				const mark = status === "completed" ? "✓" : status === "in_progress" ? "●" : status === "abandoned" ? "–" : "○";
				const fg = status === "completed" ? colors.success : status === "in_progress" ? colors.accent : colors.muted;
				row(undefined, `${mark} `, String(entry.content ?? ""), fg);
			}
		}
		if (out.length === 0) row(undefined, "", "(no todo details)", colors.muted);
		return out;
	}

	if (name === "task" || name === "task_write" || name === "subagent") {
		const progress = Array.isArray(details.progress) ? details.progress : [];
		for (const entry of progress) {
			const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
			const id = String(record.id ?? record.agentId ?? record.agent ?? "agent");
			const status = String(record.status ?? "");
			const duration = formatToolDuration(typeof record.durationMs === "number" ? record.durationMs : undefined);
			const task = typeof record.task === "string" ? record.task : "";
			const fg = status === "completed" ? colors.success : status === "failed" ? colors.warn : colors.accent;
			row(undefined, "● ", `${id}${status ? ` ${status}` : ""}${duration ? ` · ${duration}` : ""}`, fg);
			if (task) row(undefined, "  ", task, colors.muted);
		}
		if (out.length === 0) row(undefined, "", "(no subagent progress)", colors.muted);
		return out;
	}

	if (name === "wait") {
		const jobs = Array.isArray(details.jobs) ? details.jobs : [];
		for (const entry of jobs) {
			const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
			const id = String(record.agentId ?? record.label ?? record.jobId ?? "job");
			const status = String(record.status ?? "");
			const duration = formatToolDuration(typeof record.durationMs === "number" ? record.durationMs : undefined);
			row(undefined, "● ", `${id}${status ? ` ${status}` : ""}${duration ? ` · ${duration}` : ""}`, status === "failed" ? colors.warn : colors.muted);
		}
		const agents = Array.isArray(details.agents) ? details.agents : [];
		for (const entry of agents) {
			const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
			row(undefined, "● ", `${String(record.id ?? "agent")} running`, colors.accent);
		}
		if (out.length === 0) row(undefined, "", "(no waiting jobs)", colors.muted);
		return out;
	}
	const args = (block.args ?? {}) as Record<string, unknown>;

	if (name === "ask" || name === "ask_user_question") {
		if (block.status === "pending") {
			row(undefined, "", "waiting for answer below…", colors.muted);
			return out;
		}
		if (details.cancelled === true) {
			row(undefined, "", "skipped", colors.muted);
			return out;
		}
		const notes = details.notes && typeof details.notes === "object" ? (details.notes as Record<string, unknown>) : {};
		const questions = Array.isArray(args.questions) ? (args.questions as Record<string, unknown>[]) : [];
		const answers = Array.isArray(details.answers) ? (details.answers as Record<string, unknown>[]) : [];
		if (answers.length > 0) {
			answers.forEach((answer, index) => {
				const id = typeof answer.id === "string" ? answer.id : typeof answer.name === "string" ? answer.name : "";
				const question =
					typeof answer.question === "string"
						? answer.question
						: typeof questions[index]?.question === "string"
							? String(questions[index]?.question)
							: "";
				if (question) row(undefined, "Q ", question, colors.fg);
				const labels = Array.isArray(answer.selectedOptions)
					? answer.selectedOptions.filter((value): value is string => typeof value === "string")
					: [];
				const custom = typeof answer.customInput === "string" ? answer.customInput : "";
				// formAnswers уже отдаёт готовый текст (`Other: ...`, значение option)
				// и не нуждается в кавычках вокруг всего ответа.
				const direct = typeof answer.answer === "string" ? answer.answer : "";
				const value = direct || [...labels, custom ? `"${custom}"` : ""].filter(Boolean).join(", ") || "(no answer)";
				row(undefined, "A ", value, colors.success);
				const note = id && typeof notes[id] === "string" ? String(notes[id]) : "";
				if (note) row(undefined, "note: ", note, colors.muted);
			});
			return out;
		}
		if (details.data && typeof details.data === "object") {
			for (const [key, value] of Object.entries(details.data as Record<string, unknown>)) {
				row(undefined, "", `${key}=${Array.isArray(value) ? value.join(", ") : String(value)}`, colors.fg);
			}
			return out;
		}
	}

	if (name === "edit" || name === "multiedit" || name === "write") {
		const diff = typeof details.diff === "string" ? details.diff : "";
		const args = (block.args ?? {}) as Record<string, unknown>;
		const rows = diff
			? parseOmpDiff(diff)
			: name === "write"
				? contentRows(typeof args.content === "string" ? args.content : "")
				: [];
		if (rows.length === 0) {
			row(undefined, "", "(diff unavailable)", colors.muted);
			return out;
		}
		for (const entry of rows) {
			const marker = entry.kind === "add" ? "+" : entry.kind === "remove" ? "-" : " ";
			const fg = entry.kind === "add" ? colors.success : entry.kind === "remove" ? colors.warn : colors.muted;
			row(entry.line, marker, entry.text, fg);
		}
		return out;
	}

	if (name === "read") {
		const outputLines = block.output.split("\n");
		const offset = Number((block.args as Record<string, unknown>)?.offset ?? 1);
		outputLines.slice(0, 12).forEach((line, index) => row(offset + index, "", line, colors.fg));
		return out;
	}

	const output = block.output.trim();
	for (const line of (output || "(no output)").split("\n").slice(0, 12)) row(undefined, "", line, colors.muted);
	const exit = block.status === "ok" ? "exit 0" : "exit 1";
	const duration = block.durationMs !== undefined ? ` · ${formatDuration(block.durationMs)}` : "";
	row(undefined, "", `(${exit}${duration})`, colors.dim);
	return out;
}
