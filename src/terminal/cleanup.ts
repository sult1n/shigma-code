/**
 * Идемпотентный синхронный сброс терминала. Используется и нормальным
 * выходом, и signal/exception-путями, поэтому здесь нет async и нет
 * зависимостей от UI-слоя.
 */
import { writeSync } from "node:fs";

export const TERMINAL_RESET_SEQUENCES = {
	mouseOff: "\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l",
	kittyKeyboardOff: "\x1b[<u",
	bracketedPasteOff: "\x1b[?2004l",
	alternateScreenOff: "\x1b[?1049l",
	cursorShow: "\x1b[?25h",
} as const;

/** Одна строка на все сбросы — меньше шансов потерять часть при падении. */
export const TERMINAL_RESET_ALL =
	TERMINAL_RESET_SEQUENCES.mouseOff +
	TERMINAL_RESET_SEQUENCES.kittyKeyboardOff +
	TERMINAL_RESET_SEQUENCES.bracketedPasteOff +
	TERMINAL_RESET_SEQUENCES.alternateScreenOff +
	TERMINAL_RESET_SEQUENCES.cursorShow;

export type TerminalCleanupDeps = {
	/** Синхронная запись в stdout; по умолчанию `fs.writeSync(1, data)`. */
	writeSync?: (data: string) => void;
	/** stdin с `setRawMode`; в тестах можно передать fake. */
	stdin?: { setRawMode?: (mode: boolean) => void } | null;
	/** Остановить дочерний omp и таймеры. */
	stop?: () => void;
	/** Аккуратно уничтожить renderer/UI. */
	destroy?: () => void;
};

type CleanupState = {
	done: boolean;
	deps: TerminalCleanupDeps;
};

let state: CleanupState | undefined;

function defaultWrite(data: string): void {
	writeSync(1, data);
}

function defaultDeps(): TerminalCleanupDeps {
	return {
		writeSync: defaultWrite,
		stdin: process.stdin,
	};
}

/** Настроить/дополнить зависимости; можно вызывать несколько раз по мере старта. */
export function configureTerminalCleanup(deps: TerminalCleanupDeps): void {
	if (!state) state = { done: false, deps: defaultDeps() };
	state.deps = { ...state.deps, ...deps };
}

/**
 * Выполнить сброс ровно один раз. Возвращает true, если сброс был выполнен
 * этим вызовом (полезно для тестов и для подавления повторной работы).
 */
export function cleanupTerminal(): boolean {
	if (!state) state = { done: false, deps: defaultDeps() };
	if (state.done) return false;
	state.done = true;

	const { deps } = state;
	try {
		(deps.writeSync ?? defaultWrite)(TERMINAL_RESET_ALL);
	} catch {
		// даже если stdout уже закрыт, остальные шаги должны выполниться
	}
	try {
		deps.stdin?.setRawMode?.(false);
	} catch {
		// raw mode мог быть уже выключен/недоступен
	}
	try {
		deps.stop?.();
	} catch {
		// не даём сбою backend помешать destroy
	}
	try {
		deps.destroy?.();
	} catch {
		// renderer мог быть уже уничтожен
	}
	return true;
}

export function terminalCleanupDone(): boolean {
	return state?.done === true;
}

/** Только для unit-тестов: вернуть модуль в исходное состояние. */
export function resetTerminalCleanupForTests(): void {
	state = undefined;
}
