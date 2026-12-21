/**
 * Соответствие физических клавиш русской раскладки (ЙЦУКЕН) латинским
 * (QWERTY). Нужно для горячих клавиш: при русской раскладке kitty keyboard
 * присылает кириллическую букву (`с`, `ц`, …), а обработчики ищут `c`, `w`.
 */
const CYRILLIC_TO_LATIN: Readonly<Record<string, string>> = {
	й: "q",
	ц: "w",
	у: "e",
	к: "r",
	е: "t",
	н: "y",
	г: "u",
	ш: "i",
	щ: "o",
	з: "p",
	х: "[",
	ъ: "]",
	ф: "a",
	ы: "s",
	в: "d",
	а: "f",
	п: "g",
	р: "h",
	о: "j",
	л: "k",
	д: "l",
	ж: ";",
	э: "'",
	я: "z",
	ч: "x",
	с: "c",
	м: "v",
	и: "b",
	т: "n",
	ь: "m",
	б: ",",
	ю: ".",
	ё: "`",
};

/** Латинский эквивалент для имени клавиши; не-кириллица возвращается как есть. */
export function latinKeyName(name: string): string {
	if (!name) return name;
	const lower = name.toLowerCase();
	const mapped = CYRILLIC_TO_LATIN[lower];
	if (!mapped) return name;
	return name === lower ? mapped : mapped.toUpperCase();
}

/** Имя клавиши для сравнения с хоткеем (латиница, нижний регистр). */
export function shortcutKeyName(name: string | undefined): string {
	return latinKeyName(name ?? "").toLowerCase();
}

/**
 * Шаг PageUp/PageDown: обычное нажатие листает половину страницы (минимум
 * строка), Shift сохраняет прежний полный page-step.
 */
export function pageScrollStep(fullStep: number, shift = false): number {
	const full = Math.max(1, Math.floor(fullStep));
	return shift ? full : Math.max(1, Math.floor(full / 2));
}
