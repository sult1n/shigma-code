import { decodePasteBytes, stripAnsiSequences } from "@opentui/core";

/**
 * Текст из bracketed paste: UTF-8 без ANSI и управляющих символов.
 * Однострочные поля склеивают переводы строк в пробел; многострочные сохраняют.
 */
export function pasteText(bytes: Uint8Array, options: { multiline?: boolean } = {}): string {
	const text = stripAnsiSequences(decodePasteBytes(bytes)).replace(/\r\n?/g, "\n");
	const cleaned = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
	return options.multiline ? cleaned : cleaned.replace(/\n/g, " ");
}
