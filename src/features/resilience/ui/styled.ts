/** StyledText и текстовые помощники для UI resilience. */
import { RGBA, StyledText, TextAttributes } from "@opentui/core";

export type Part = { text: string; fg?: string; bg?: string; bold?: boolean };

const cache = new Map<string, RGBA>();

export function color(hex: string): RGBA {
	let value = cache.get(hex);
	if (!value) {
		value = RGBA.fromHex(hex);
		cache.set(hex, value);
	}
	return value;
}

/** Пробелы с явным bg: при bg-фоне меню diff-рендер иначе оставляет старые глифы. */
export function opaqueParts(parts: readonly Part[], background: string): Part[] {
	const out: Part[] = [];
	for (const part of parts) {
		for (const token of part.text.split(/(\s+)/)) {
			if (!token) continue;
			const space = /^\s+$/.test(token);
			out.push({ ...part, text: token, fg: space ? background : part.fg, bg: part.bg ?? background });
		}
	}
	return out;
}

export function styled(parts: readonly Part[]): StyledText {
	return new StyledText(
		parts
			.filter((part) => part.text.length > 0)
			.map((part) => ({
				__isChunk: true as const,
				text: part.text,
				fg: part.fg ? color(part.fg) : undefined,
				bg: part.bg ? color(part.bg) : undefined,
				attributes: part.bold ? TextAttributes.BOLD : TextAttributes.NONE,
			})),
	);
}

export function plain(parts: readonly Part[]): string {
	return parts.map((part) => part.text).join("");
}

export function truncate(text: string, width: number): string {
	if (width <= 0) return "";
	if (text.length <= width) return text;
	if (width === 1) return "…";
	return `${text.slice(0, width - 1)}…`;
}

/** Сегменты строки с подсветкой выделения. */
export function highlightSegments(
	text: string,
	spans: readonly { start: number; end: number }[],
): Array<{ text: string; selected: boolean }> {
	if (spans.length === 0) return [{ text, selected: false }];
	const sorted = [...spans].sort((a, b) => a.start - b.start);
	const segments: Array<{ text: string; selected: boolean }> = [];
	let cursor = 0;
	for (const span of sorted) {
		const start = Math.max(cursor, Math.min(span.start, text.length));
		const end = Math.max(start, Math.min(span.end, text.length));
		if (start > cursor) segments.push({ text: text.slice(cursor, start), selected: false });
		if (end > start) segments.push({ text: text.slice(start, end), selected: true });
		cursor = end;
	}
	if (cursor < text.length) segments.push({ text: text.slice(cursor), selected: false });
	return segments;
}
