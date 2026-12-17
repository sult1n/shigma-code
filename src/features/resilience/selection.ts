/**
 * Выделение мышью в терминальном транскрипте и умный Ctrl+C.
 *
 * Координаты — 0-based экранные (row/col), как их отдают SGR-мышь и OpenTUI.
 */
import type { TranscriptLine } from "./types.ts";

export { copyText, osc52 } from "../../format/osc52.ts";
export type { CopyDeps, CopyResult, Osc52Options } from "../../format/osc52.ts";
import type { CopyResult } from "../../format/osc52.ts";

export type SelectionPoint = { row: number; col: number };
export type SelectionSpan = { row: number; start: number; end: number };

/** Один визуальный ряд внутри логической строки. */
export type VisualRow = {
	/** Начало в UTF-16 индексах исходной строки. */
	start: number;
	/** Конец (не включая) в UTF-16 индексах исходной строки. */
	end: number;
	/** true — ряд является продолжением предыдущего (soft-wrap). */
	softWrap?: boolean;
};

// ── Геометрия текста ────────────────────────────────────────────────────────

function isCombiningCodePoint(codePoint: number): boolean {
	return (
		(codePoint >= 0x0300 && codePoint <= 0x036f) ||
		(codePoint >= 0x1ab0 && codePoint <= 0x1aff) ||
		(codePoint >= 0x1dc0 && codePoint <= 0x1dff) ||
		(codePoint >= 0x20d0 && codePoint <= 0x20ff) ||
		(codePoint >= 0xfe00 && codePoint <= 0xfe0f) ||
		(codePoint >= 0xfe20 && codePoint <= 0xfe2f) ||
		(codePoint >= 0xe0100 && codePoint <= 0xe01ef)
	);
}

function isWideCodePoint(codePoint: number): boolean {
	return (
		codePoint === 0x00a9 ||
		codePoint === 0x00ae ||
		codePoint === 0x203c ||
		codePoint === 0x2049 ||
		codePoint === 0x2122 ||
		codePoint === 0x2139 ||
		(codePoint >= 0x1100 && codePoint <= 0x115f) ||
		(codePoint >= 0x2194 && codePoint <= 0x2199) ||
		(codePoint >= 0x21a9 && codePoint <= 0x21aa) ||
		(codePoint >= 0x231a && codePoint <= 0x231b) ||
		codePoint === 0x2328 ||
		codePoint === 0x2329 ||
		codePoint === 0x232a ||
		codePoint === 0x23cf ||
		(codePoint >= 0x23e9 && codePoint <= 0x23f3) ||
		(codePoint >= 0x23f8 && codePoint <= 0x23fa) ||
		codePoint === 0x24c2 ||
		(codePoint >= 0x25aa && codePoint <= 0x25ab) ||
		codePoint === 0x25b6 ||
		codePoint === 0x25c0 ||
		(codePoint >= 0x25fb && codePoint <= 0x25fe) ||
		(codePoint >= 0x2600 && codePoint <= 0x27bf) ||
		(codePoint >= 0x2934 && codePoint <= 0x2935) ||
		(codePoint >= 0x2b05 && codePoint <= 0x2b07) ||
		(codePoint >= 0x2b1b && codePoint <= 0x2b1c) ||
		codePoint === 0x2b50 ||
		codePoint === 0x2b55 ||
		(codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
		(codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
		(codePoint >= 0xf900 && codePoint <= 0xfaff) ||
		(codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
		(codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
		(codePoint >= 0xff00 && codePoint <= 0xff60) ||
		(codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
		codePoint === 0x3030 ||
		codePoint === 0x303d ||
		codePoint === 0x3297 ||
		codePoint === 0x3299 ||
		(codePoint >= 0x1b000 && codePoint <= 0x1b2ff) ||
		(codePoint >= 0x1f000 && codePoint <= 0x1f2ff) ||
		(codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
		(codePoint >= 0x20000 && codePoint <= 0x3fffd)
	);
}

function isRegionalIndicator(codePoint: number): boolean {
	return codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff;
}

function codePointSize(codePoint: number): number {
	return codePoint > 0xffff ? 2 : 1;
}

/** Ширина кодовой точки с учётом ZWJ/комбинирующих последовательностей. */
function sequenceWidth(codePoint: number, previous: number): number {
	if (codePoint === 0x200d) return 0; // zero-width joiner
	if (codePoint < 0x20 || (codePoint >= 0x7f && codePoint < 0xa0)) return 0;
	if (isCombiningCodePoint(codePoint)) return 0;
	if (previous === 0x200d) return 0;
	if (isRegionalIndicator(codePoint) && isRegionalIndicator(previous)) return 0;
	return isWideCodePoint(codePoint) ? 2 : 1;
}

/** Отображаемая ширина строки: кириллица = 1, CJK/эмодзи = 2. */
export function displayWidth(text: string): number {
	let width = 0;
	let previous = 0;
	for (const char of text) {
		const codePoint = char.codePointAt(0) ?? 0;
		width += sequenceWidth(codePoint, previous);
		previous = codePoint;
	}
	return width;
}

/** UTF-16 индекс на границе, ближайшей слева к экранной колонке. */
export function displayColumnToIndex(text: string, column: number): number {
	const target = Number.isFinite(column) ? Math.max(0, Math.trunc(column)) : 0;
	if (target <= 0) return 0;
	let width = 0;
	let previous = 0;
	for (let index = 0; index < text.length; ) {
		const codePoint = text.codePointAt(index) ?? 0;
		const nextWidth = width + sequenceWidth(codePoint, previous);
		if (nextWidth > target) return index;
		width = nextWidth;
		previous = codePoint;
		index += codePointSize(codePoint);
	}
	return text.length;
}

/** Экранная колонка начала UTF-16 индекса (дробный суррогат округляется вниз). */
export function indexToDisplayColumn(text: string, index: number): number {
	let end = Number.isFinite(index) ? clamp(Math.trunc(index), 0, text.length) : 0;
	if (end > 0 && end < text.length) {
		const code = text.charCodeAt(end);
		const previous = text.charCodeAt(end - 1);
		if (code >= 0xdc00 && code <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff) end -= 1;
	}
	let width = 0;
	let previous = 0;
	for (let cursor = 0; cursor < end; ) {
		const codePoint = text.codePointAt(cursor) ?? 0;
		width += sequenceWidth(codePoint, previous);
		previous = codePoint;
		cursor += codePointSize(codePoint);
	}
	return width;
}

/** Продлить конец ряда до границы графемы (VS/ZWJ/комбинирующие). */
function extendGraphemeEnd(text: string, index: number): number {
	let cursor = index;
	while (cursor < text.length) {
		const codePoint = text.codePointAt(cursor) ?? 0;
		if (codePoint === 0x200d) {
			cursor += 1;
			if (cursor < text.length) {
				const joined = text.codePointAt(cursor) ?? 0;
				cursor += codePointSize(joined);
			}
			continue;
		}
		if (!isCombiningCodePoint(codePoint)) break;
		cursor += codePointSize(codePoint);
	}
	return cursor;
}

function nextWrapEnd(text: string, start: number, width: number): number {
	let cursor = start;
	let used = 0;
	let previous = 0;
	while (cursor < text.length) {
		const codePoint = text.codePointAt(cursor) ?? 0;
		const charWidth = sequenceWidth(codePoint, previous);
		if (used > 0 && used + charWidth > width) break;
		used += charWidth;
		previous = codePoint;
		cursor += codePointSize(codePoint);
		if (used >= width) break;
	}
	if (cursor === start) cursor += codePointSize(text.codePointAt(start) ?? 1);
	return Math.min(text.length, extendGraphemeEnd(text, cursor));
}

/**
 * Разбить логическую строку на визуальные ряды по ширине.
 *
 * `gutter` — UTF-16 длина невыделяемого префикса; на первом ряду он съедает
 * соответствующее число экранных колонок. Диапазоны рядов не включают гуттер,
 * а все ряды после первого помечены `softWrap: true`.
 */
export function wrapLogicalLine(text: string, width: number, gutter = 0): VisualRow[] {
	const limit = Number.isFinite(width) ? Math.max(1, Math.trunc(width)) : 1;
	const start = Number.isFinite(gutter) ? clamp(Math.trunc(gutter), 0, text.length) : 0;
	if (start >= text.length) return [{ start, end: start }];
	const rows: VisualRow[] = [];
	let cursor = start;
	let available = Math.max(1, limit - displayWidth(text.slice(0, start)));
	while (cursor < text.length) {
		const end = nextWrapEnd(text, cursor, available);
		rows.push(rows.length === 0 ? { start: cursor, end } : { start: cursor, end, softWrap: true });
		cursor = end;
		available = limit;
	}
	return rows.length > 0 ? rows : [{ start, end: start }];
}

/** Отличить drag от клика: порог по максимальной из осей. */
export function isDragGesture(
	start: { x: number; y: number },
	end: { x: number; y: number },
	threshold = 1,
): boolean {
	return Math.max(Math.abs(end.x - start.x), Math.abs(end.y - start.y)) > threshold;
}

export type SelectionText = {
	text: string;
	chars: number;
	spans: SelectionSpan[];
	/** Сколько непустых строк попало в выделение. */
	lines: number;
	start: SelectionPoint;
	end: SelectionPoint;
};

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function normalizePoint(point: SelectionPoint): SelectionPoint {
	return { row: Math.max(0, Math.trunc(point.row)), col: Math.max(0, Math.trunc(point.col)) };
}

function comparePoints(a: SelectionPoint, b: SelectionPoint): number {
	return a.row === b.row ? a.col - b.col : a.row - b.row;
}

/** Модель drag-выделения: begin → update… → finish. */
export class TextSelection {
	private anchorPoint: SelectionPoint | null = null;
	private focusPoint: SelectionPoint | null = null;

	get anchor(): SelectionPoint | null {
		return this.anchorPoint;
	}

	get focus(): SelectionPoint | null {
		return this.focusPoint;
	}

	get active(): boolean {
		return this.anchorPoint !== null;
	}

	get hasRange(): boolean {
		return this.anchorPoint !== null && this.focusPoint !== null && comparePoints(this.anchorPoint, this.focusPoint) !== 0;
	}

	begin(point: SelectionPoint): void {
		this.anchorPoint = normalizePoint(point);
		this.focusPoint = normalizePoint(point);
	}

	update(point: SelectionPoint): void {
		if (!this.anchorPoint) return;
		this.focusPoint = normalizePoint(point);
	}

	/** Отпускание мыши. Возвращает true, если есть непустое выделение. */
	finish(point?: SelectionPoint): boolean {
		if (!this.anchorPoint) return false;
		if (point) this.focusPoint = normalizePoint(point);
		return this.hasRange;
	}

	clear(): void {
		this.anchorPoint = null;
		this.focusPoint = null;
	}

	/** Нормализованный диапазон (start ≤ end). */
	range(): { start: SelectionPoint; end: SelectionPoint } | null {
		if (!this.anchorPoint || !this.focusPoint) return null;
		return comparePoints(this.anchorPoint, this.focusPoint) <= 0
			? { start: this.anchorPoint, end: this.focusPoint }
			: { start: this.focusPoint, end: this.anchorPoint };
	}

	/** Извлечь чистый текст по строкам, обрезая гуттер и non-selectable. */
	extract(lines: readonly TranscriptLine[]): SelectionText {
		const range = this.range();
		if (!range) {
			return {
				text: "",
				chars: 0,
				spans: [],
				lines: 0,
				start: this.anchorPoint ?? { row: 0, col: 0 },
				end: this.focusPoint ?? { row: 0, col: 0 },
			};
		}
		const spans: SelectionSpan[] = [];
		let selectedLines = 0;
		let text = "";
		let previousRow = -1;
		for (let row = range.start.row; row <= range.end.row; row += 1) {
			const line = lines[row];
			if (!line || line.selectable === false) continue;
			const gutter = clamp(line.gutter ?? 0, 0, line.text.length);
			const startCol = row === range.start.row ? clamp(range.start.col, gutter, line.text.length) : gutter;
			const endCol = row === range.end.row ? clamp(range.end.col, gutter, line.text.length) : line.text.length;
			const from = Math.min(startCol, endCol);
			const to = Math.max(startCol, endCol);
			if (to <= from) continue;
			const chunk = line.text.slice(from, to);
			if (chunk.length === 0) continue;
			// Мягкий перенос: следующий ряд с softWrap — продолжение, а не новая строка.
			// Пробел(ы), выпавшие на границе переноса, возвращаем при склейке.
			const continuation = row === previousRow + 1 && line.softWrap === true;
			if (text.length > 0) {
				if (continuation) {
					if (line.softWrapSeparator) text += line.softWrapSeparator;
				} else {
					text += "\n";
				}
			}
			text += chunk;
			spans.push({ row, start: from, end: to });
			selectedLines += 1;
			previousRow = row;
		}
		return {
			text,
			chars: text.length,
			spans,
			lines: selectedLines,
			start: range.start,
			end: range.end,
		};
	}

	/** Подсветка одной строки для рендера. */
	spansForRow(lines: readonly TranscriptLine[], row: number): SelectionSpan[] {
		return this.extract(lines).spans.filter((span) => span.row === row);
	}
}

// ── Ctrl+C ──────────────────────────────────────────────────────────────────

export type CtrlCContext = {
	/** Текст текущего выделения (уже извлечённый). */
	selectionText?: string;
	/** Идёт генерация/стриминг. */
	isStreaming?: boolean;
	/** Текст в композере. */
	inputText?: string;
};

export type CtrlCAction =
	| { kind: "copy"; text: string; chars: number; status: string }
	| { kind: "abort"; status: string }
	| { kind: "clear-input"; status: string }
	| { kind: "exit"; status: string };

/**
 * Жёсткая матрица приоритетов:
 * выделение → abort → очистка инпута → выход.
 */
export function resolveCtrlCAction(context: CtrlCContext): CtrlCAction {
	const selection = context.selectionText ?? "";
	if (selection.length > 0) {
		return { kind: "copy", text: selection, chars: selection.length, status: `Copied ${selection.length} chars` };
	}
	if (context.isStreaming) return { kind: "abort", status: "Aborted" };
	if ((context.inputText ?? "").length > 0) return { kind: "clear-input", status: "Input cleared" };
	return { kind: "exit", status: "Bye" };
}

export type CtrlCDeps = {
	copy?: (text: string) => CopyResult | void;
	abort?: () => void;
	clearInput?: () => void;
	exit?: () => void;
	clearSelection?: () => void;
	/** Показать короткий статус в инфобаре. */
	status?: (text: string) => void;
};

/** Исполнить решение Ctrl+C. Возвращает действие для тестов/интеграции. */
export function performCtrlC(context: CtrlCContext, deps: CtrlCDeps = {}): CtrlCAction {
	const action = resolveCtrlCAction(context);
	switch (action.kind) {
		case "copy": {
			const result = deps.copy?.(action.text);
			deps.clearSelection?.();
			deps.status?.(result && "status" in result ? result.status : action.status);
			return action;
		}
		case "abort":
			deps.abort?.();
			deps.status?.(action.status);
			return action;
		case "clear-input":
			deps.clearInput?.();
			deps.status?.(action.status);
			return action;
		case "exit":
			deps.exit?.();
			deps.status?.(action.status);
			return action;
	}
}

/** Автокопирование при отпускании мыши (copyOnSelect). */
export function finishSelection(
	selection: TextSelection,
	lines: readonly TranscriptLine[],
	options: { copyOnSelect?: boolean; copy?: (text: string) => CopyResult | void; clear?: () => void } = {},
): { copied: boolean; text: string; status?: string } {
	const extracted = selection.extract(lines);
	if (options.copyOnSelect && extracted.text.length > 0) {
		const result = options.copy?.(extracted.text);
		options.clear?.();
		return {
			copied: true,
			text: extracted.text,
			status: result && "status" in result ? result.status : `Copied ${extracted.chars} chars`,
		};
	}
	return { copied: false, text: extracted.text };
}
