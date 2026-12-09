/** Сборка StyledText из частей — единственный способ красить текст в OpenTUI. */
import { RGBA, StyledText, TextAttributes } from "@opentui/core";

export type Part = { text: string; fg?: string; bg?: string; bold?: boolean; underline?: boolean };

/** RGBA.fromHex требует #rrggbb; кэшируем, чтобы не парсить на каждый кадр. */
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
			attributes:
				(part.bold ? TextAttributes.BOLD : TextAttributes.NONE) |
				(part.underline ? TextAttributes.UNDERLINE : TextAttributes.NONE),
		}));
	return new StyledText(chunks);
}


