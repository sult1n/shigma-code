/**
 * Плоская модель ленты для выделения мышью.
 *
 * Каждая запись — ровно одна визуальная строка терминала. Длинные логические
 * строки предварительно переносятся по ширине, поэтому координата
 * (row, charOffset) всегда совпадает с тем, что видит пользователь.
 */
import type { Block, UiState } from "../state/types.ts";
import type { ThemeColors } from "../themes/index.ts";
import { formatContext, formatDuration } from "../state/metrics.ts";
import { parseOmpDiff, summarizeTool, contentRows } from "../format/tools.ts";

export type LinePart = { text: string; fg: string; bg?: string; bold?: boolean };

export type ClickTarget = { kind: "tool" | "thinking"; id: string };

export type ViewLine = {
	parts: LinePart[];
	text: string;
	/** Первые N символов невыделяемы (номера строк/гуттер). */
	gutter: number;
	selectable: boolean;
	/** true — визуальное продолжение предыдущей логической строки. */
	softWrap: boolean;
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

/** UTF-16 index → display column. */
export function indexToColumn(text: string, index: number): number {
	const limit = Math.max(0, Math.min(index, text.length));
	let cell = 0;
	let offset = 0;
	for (const char of text) {
		if (offset >= limit) break;
		cell += charWidth(char.codePointAt(0)!);
		offset += char.length;
	}
	return cell;
}

export type WrappedSegment = { text: string; start: number; end: number };

/**
 * Переносит одну логическую строку по display-ширине, сохраняя UTF-16
 * диапазоны. Пустые строки дают один пустой сегмент.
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
			segments.push({ text: text.slice(start, index), start, end: index });
			start = index;
			cell = 0;
		}
		cell += charWidthValue;
		index += char.length;
	}
	if (start < text.length || segments.length === 0) segments.push({ text: text.slice(start), start, end: text.length });
	return segments;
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
	},
): void {
	const text = parts.map((part) => part.text).join("");
	const segments = wrapLineText(text, options.width);
	segments.forEach((segment, index) => {
		const isContinuation = index > 0;
		const segmentParts = clipParts(parts, segment.start, segment.end);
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

function textParts(text: string, fg: string, bold = false): LinePart[] {
	return text.length > 0 ? [{ text, fg, bold }] : [];
}

function assistantFooter(block: Extract<Block, { kind: "assistant" }>, colors: ThemeColors, width: number): ViewLine[] {
	const metrics = block.metrics;
	if (!metrics) return [];
	const left = `${metrics.agent ?? metrics.mode} · ${metrics.model} · ${formatDuration(metrics.durationMs)}`;
	const right = formatContext(metrics.contextUsed, metrics.contextLimit);
	const effective = Math.max(20, width - 2);
	const total = displayWidth(left) + displayWidth(right) + 3;
	if (total <= effective) {
		const gap = Math.max(1, effective - displayWidth(left) - displayWidth(right) - 2);
		return [
			{
				parts: [
					{ text: "└ ", fg: colors.dim },
					{ text: left, fg: colors.muted },
					{ text: " ".repeat(gap), fg: colors.bg },
					{ text: right, fg: colors.dim },
				],
				text: `└ ${left}${" ".repeat(gap)}${right}`,
				gutter: 0,
				selectable: true,
				softWrap: false,
				blockId: block.id,
				kind: "assistant",
			},
		];
	}
	return [
		{
			parts: [{ text: `└ ${left}`, fg: colors.muted }],
			text: `└ ${left}`,
			gutter: 0,
			selectable: true,
			softWrap: false,
			blockId: block.id,
			kind: "assistant",
		},
		{
			parts: [{ text: `  ${right}`, fg: colors.dim }],
			text: `  ${right}`,
			gutter: 0,
			selectable: true,
			softWrap: false,
			blockId: block.id,
			kind: "assistant",
		},
	];
}

/**
 * Собрать визуальные строки ленты. `width` — ширина текстовой области
 * (терминал минус отступы/скроллбар).
 */
export function buildTranscriptLines(state: UiState, colors: ThemeColors, width: number, now = Date.now()): ViewLine[] {
	const lines: ViewLine[] = [];
	const textWidth = Math.max(16, width);

	for (const block of state.blocks) {
		switch (block.kind) {
			case "user": {
				lines.push(spacer());
				addWrapped(lines, textParts(block.text, colors.fg), {
					width: textWidth,
					blockId: block.id,
					kind: "user",
					bg: colors.userBg,
				});
				break;
			}
			case "thinking": {
				lines.push(spacer());
				const elapsed = (block.endedAt ?? now) - block.startedAt;
				const tokens = Math.max(0, Math.round(block.text.length / 4));
				lines.push({
					parts: [
						{ text: "✻ ", fg: colors.accent },
						{ text: "Thinking", fg: colors.thinking },
						{ text: ` · ${formatDuration(elapsed)} · ${tokens} tokens · `, fg: colors.muted },
						{ text: block.expanded ? "▾ collapse" : "▸ expand", fg: colors.dim },
					],
					text: `✻ Thinking · ${formatDuration(elapsed)} · ${tokens} tokens · ${block.expanded ? "▾ collapse" : "▸ expand"}`,
					gutter: 0,
					selectable: true,
					softWrap: false,
					blockId: block.id,
					kind: "thinking",
					click: { kind: "thinking", id: block.id },
				});
				if (block.expanded) {
					for (const source of block.text.split("\n")) {
						if (!source.trim()) continue;
						addWrapped(lines, textParts(source, colors.thinking), {
							width: textWidth - 2,
							gutter: 2,
							blockId: block.id,
							kind: "thinking",
							continuationIndent: 2,
						});
					}
				}
				break;
			}
			case "tool": {
				lines.push(spacer());
				const summary = summarizeTool(block.name, block.args, block.details);
				const dot = block.status === "error" ? colors.warn : block.status === "pending" ? colors.accent : colors.success;
				const exclude = (block.args as Record<string, unknown> | undefined)?.excludeFromContext === true;
				lines.push({
					parts: [
						{ text: "● ", fg: dot },
						{ text: summary.label, fg: colors.fg, bold: true },
						...(exclude ? [{ text: "  no-context", fg: colors.dim }] : []),
					],
					text: `● ${summary.label}${exclude ? "  no-context" : ""}`,
					gutter: 0,
					selectable: true,
					softWrap: false,
					blockId: block.id,
					kind: "tool",
					click: { kind: "tool", id: block.id },
				});
				if (block.expanded) {
					for (const detail of toolDetailLines(block, colors)) {
						addWrapped(lines, detail.parts, {
							width: textWidth - 1,
							gutter: detail.gutter,
							blockId: block.id,
							kind: "tool",
							selectable: true,
						});
					}
				}
				break;
			}
			case "assistant": {
				lines.push(spacer());
				for (const source of block.text.split("\n")) {
					addWrapped(lines, textParts(source, colors.fg), {
						width: textWidth,
						blockId: block.id,
						kind: "assistant",
					});
				}
				for (const footerLine of assistantFooter(block, colors, textWidth)) lines.push(footerLine);
				break;
			}
			case "notice": {
				addWrapped(lines, textParts(block.text, block.level === "error" ? colors.warn : colors.muted), {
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
	}
	return lines;
}

type DetailLine = { parts: LinePart[]; text: string; gutter: number };

function toolDetailLines(block: Extract<Block, { kind: "tool" }>, colors: ThemeColors): DetailLine[] {
	const out: DetailLine[] = [];
	const row = (line: number | undefined, marker: string, text: string, fg: string) => {
		const number = line === undefined ? "" : String(line).padStart(4);
		out.push({
			parts: [
				{ text: "│ ", fg: colors.dim },
				{ text: `${number} `, fg: colors.dim },
				{ text: `${marker}${text}`, fg },
			],
			text: `│ ${number} ${marker}${text}`,
			gutter: 7,
		});
	};

	if (block.status === "error") {
		for (const line of block.output.split("\n").slice(0, 8)) row(undefined, "", line, colors.warn);
		return out;
	}

	const details = (block.details ?? {}) as Record<string, unknown>;
	const name = block.name.toLowerCase();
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
