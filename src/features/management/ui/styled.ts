/** Сборка StyledText и мелкие текстовые помощники для модалок. */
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
	const chunks = parts
		.filter((part) => part.text.length > 0)
		.map((part) => ({
			__isChunk: true as const,
			text: part.text,
			fg: part.fg ? color(part.fg) : undefined,
			bg: part.bg ? color(part.bg) : undefined,
			attributes: part.bold ? TextAttributes.BOLD : TextAttributes.NONE,
		}));
	return new StyledText(chunks);
}

export function plain(parts: readonly Part[]): string {
	return parts.map((part) => part.text).join("");
}

/** Обрезать до display-ширины (упрощённо: 1 символ = 1 колонка). */
export function truncate(text: string, width: number): string {
	if (width <= 0) return "";
	if (text.length <= width) return text;
	if (width === 1) return "…";
	return `${text.slice(0, width - 1)}…`;
}

/** Дополнить пробелами справа. */
export function padEnd(text: string, width: number): string {
	const cut = truncate(text, width);
	return cut + " ".repeat(Math.max(0, width - cut.length));
}

/** Строка-разделитель. */
export function rule(width: number, char = "─"): string {
	return char.repeat(Math.max(0, width));
}
