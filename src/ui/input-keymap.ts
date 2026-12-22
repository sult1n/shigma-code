import type { KeyBinding } from "@opentui/core";

/** Слэш-команды, после автодополнения которых ожидается аргумент. */
export const ARGUMENT_COMMANDS = new Set(["thinking", "theme", "compact", "find", "goal", "guided-goal", "btw", "image", "attach"]);

/**
 * Добавляет пробел после команды, если это одна из команд с аргументом
 * и текст ещё не заканчивается пробелом.
 */
export function withArgumentSuffix(acceptedText: string): string {
	if (!acceptedText.startsWith("/")) return acceptedText;
	if (acceptedText.endsWith(" ")) return acceptedText;
	return ARGUMENT_COMMANDS.has(acceptedText.slice(1)) ? `${acceptedText} ` : acceptedText;
}

/**
 * Горячие клавиши композера. Textarea объединяет их со своими дефолтами,
 * поэтому здесь только переопределения: Home/End работают по текущей строке,
 * а ctrl/alt-навигация и удаление — по словам.
 */
export const TEXTAREA_KEY_BINDINGS: KeyBinding[] = [
	{ name: "home", action: "line-home" },
	{ name: "end", action: "line-end" },
	{ name: "a", ctrl: true, action: "line-home" },
	{ name: "e", ctrl: true, action: "line-end" },
	{ name: "w", ctrl: true, action: "delete-word-backward" },
	{ name: "backspace", meta: true, action: "delete-word-backward" },
	{ name: "u", ctrl: true, action: "delete-to-line-start" },
	{ name: "k", ctrl: true, action: "delete-to-line-end" },
	{ name: "left", ctrl: true, action: "word-backward" },
	{ name: "right", ctrl: true, action: "word-forward" },
	{ name: "b", meta: true, action: "word-backward" },
	{ name: "f", meta: true, action: "word-forward" },
];
