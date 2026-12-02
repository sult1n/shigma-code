/** Сборка StyledText из частей — единственный способ красить текст в OpenTUI. */
import { RGBA, StyledText, TextAttributes } from "@opentui/core";

export type Part = { text: string; fg?: string; bg?: string; bold?: boolean };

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

/** Плоский текст без стилей (для тестов и логов). */
export function plain(parts: readonly Part[]): string {
	return parts.map((part) => part.text).join("");
}
