/**
 * Заголовок терминала (OSC 0/2) с состоянием агента.
 *
 * Чистая сборка строки отделена от контроллера, который пишет в терминал,
 * дедуплицирует записи и крутит спиннер в состоянии `working`.
 */

export type TerminalTitleState = "idle" | "working" | "attention";

/** Centered snake-спиннер как в omp. */
export const TERMINAL_TITLE_SPINNER_FRAMES = ["⠙", "⠸", "⢰", "⣠"] as const;

export type BuildTerminalTitleOptions = {
	/** Бренд в начале заголовка; по умолчанию `shigma`. */
	brand?: string;
	/** Максимальная длина label после санитизации; по умолчанию 80. */
	maxLabelLength?: number;
};

export type TerminalTitleOptions = {
	/** Куда писать escape-последовательности; по умолчанию `process.stdout.write`. */
	write?: (sequence: string) => void;
	/** TTY-детект; по умолчанию `process.stdout.isTTY`. */
	isTTY?: boolean;
	/** Период кадров спиннера в `working`; по умолчанию 250ms. */
	intervalMs?: number;
	/** Окружение для `SHIGMA_NO_TITLE`; по умолчанию `process.env`. */
	env?: Readonly<Record<string, string | undefined>>;
	/** Явное отключение; `false` делает контроллер no-op. */
	enabled?: boolean;
};

export type TerminalTitleController = {
	setLabel(label: string | null | undefined): void;
	setState(state: TerminalTitleState): void;
	dispose(): void;
	/** Последний записанный заголовок (для тестов/отладки). */
	current(): string | undefined;
};

export const TERMINAL_TITLE_DEFAULT_BRAND = "shigma";
export const TERMINAL_TITLE_DEFAULT_MAX_LABEL = 80;
export const TERMINAL_TITLE_DEFAULT_INTERVAL_MS = 250;

export const TERMINAL_TITLE_PUSH = "\x1b[22;2t";
export const TERMINAL_TITLE_RESET = "\x1b]0;\x07\x1b[23;2t";

const OSC_SEQUENCE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g;
const CSI_SEQUENCE = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const ESC_SEQUENCE = /\x1b[@-_]?/g;
const C1_OSC_SEQUENCE = /\x9d[^\x07\x9c]*(?:\x07|\x9c|$)/g;
const C1_CSI_SEQUENCE = /\x9b[0-?]*[ -/]*[@-~]/g;
const WHITESPACE_CONTROL = /[\t\n\r]/g;
const OTHER_CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

function normalizeMaxLength(value: number | undefined): number {
	if (value === undefined || !Number.isFinite(value)) return TERMINAL_TITLE_DEFAULT_MAX_LABEL;
	const floor = Math.floor(value);
	return floor > 0 ? floor : TERMINAL_TITLE_DEFAULT_MAX_LABEL;
}

function sanitizeText(value: unknown, maxLength: number): string | undefined {
	if (value === undefined || value === null) return undefined;
	let text = String(value);
	// Сначала вырезаем целые escape-последовательности, чтобы их payload
	// (например `]0;evil`) не превратился в видимый текст.
	text = text
		.replace(OSC_SEQUENCE, "")
		.replace(CSI_SEQUENCE, "")
		.replace(ESC_SEQUENCE, "")
		.replace(C1_OSC_SEQUENCE, "")
		.replace(C1_CSI_SEQUENCE, "");
	// Переводы строк/табы становятся пробелами, остальные control-символы удаляются.
	text = text.replace(WHITESPACE_CONTROL, " ").replace(OTHER_CONTROL, "");
	text = text.replace(/\s+/g, " ").trim();
	if (!text) return undefined;
	const chars = Array.from(text);
	if (chars.length > maxLength) text = chars.slice(0, maxLength).join("").trim();
	return text.length > 0 ? text : undefined;
}

export function sanitizeTerminalTitleLabel(
	label: string | null | undefined,
	maxLength: number = TERMINAL_TITLE_DEFAULT_MAX_LABEL,
): string | undefined {
	return sanitizeText(label, normalizeMaxLength(maxLength));
}

function normalizeFrame(frame: number): number {
	if (!Number.isFinite(frame)) return 0;
	const length = TERMINAL_TITLE_SPINNER_FRAMES.length;
	return ((Math.trunc(frame) % length) + length) % length;
}

function stateGlyph(state: TerminalTitleState, frame: number): string {
	if (state === "working") return TERMINAL_TITLE_SPINNER_FRAMES[normalizeFrame(frame)]!;
	if (state === "attention") return "!";
	return ">";
}

/**
 * Собрать заголовок вида `shigma > <label>`, `shigma ⠙ <label>` или
 * `shigma ! <label>`; пустой label опускается вместе с пробелом.
 */
export function buildTerminalTitle(
	label: string | null | undefined,
	state: TerminalTitleState,
	frame: number,
	options: BuildTerminalTitleOptions = {},
): string {
	const brand =
		sanitizeText(options.brand ?? TERMINAL_TITLE_DEFAULT_BRAND, TERMINAL_TITLE_DEFAULT_MAX_LABEL) ??
		TERMINAL_TITLE_DEFAULT_BRAND;
	const cleanLabel = sanitizeTerminalTitleLabel(label, options.maxLabelLength);
	const glyph = stateGlyph(state, frame);
	return cleanLabel ? `${brand} ${glyph} ${cleanLabel}` : `${brand} ${glyph}`;
}

function envDisablesTitle(env: Readonly<Record<string, string | undefined>>): boolean {
	const raw = env.SHIGMA_NO_TITLE;
	if (raw === undefined) return false;
	const normalized = String(raw).trim().toLowerCase();
	return normalized === "1" || normalized === "true";
}

function normalizeInterval(value: number | undefined): number {
	if (value === undefined || !Number.isFinite(value) || value <= 0) {
		return TERMINAL_TITLE_DEFAULT_INTERVAL_MS;
	}
	return Math.max(1, Math.round(value));
}

export function createTerminalTitle(options: TerminalTitleOptions = {}): TerminalTitleController {
	const env = options.env ?? process.env;
	const isTTY = options.isTTY ?? Boolean(process.stdout.isTTY);
	const active = options.enabled !== false && isTTY && !envDisablesTitle(env);
	const intervalMs = normalizeInterval(options.intervalMs);
	const write =
		options.write ??
		((sequence: string): void => {
			process.stdout.write(sequence);
		});

	let disposed = false;
	let label: string | undefined;
	let state: TerminalTitleState = "idle";
	let frame = 0;
	let timer: NodeJS.Timeout | undefined;
	let pushed = false;
	let lastWritten: string | undefined;

	const safeWrite = (sequence: string): void => {
		try {
			write(sequence);
		} catch {
			// Терминал мог закрыться; заголовок не должен ронять приложение/тест.
		}
	};

	const stopTimer = (): void => {
		if (timer === undefined) return;
		clearInterval(timer);
		timer = undefined;
	};

	const startTimer = (): void => {
		if (timer !== undefined) return;
		timer = setInterval(() => {
			if (disposed || state !== "working") {
				stopTimer();
				return;
			}
			frame = (frame + 1) % TERMINAL_TITLE_SPINNER_FRAMES.length;
			render();
		}, intervalMs);
		timer.unref?.();
	};

	const render = (): void => {
		if (!active || disposed) return;
		const next = buildTerminalTitle(label, state, frame);
		if (next === lastWritten) return;
		if (!pushed) {
			safeWrite(TERMINAL_TITLE_PUSH);
			pushed = true;
		}
		safeWrite(`\x1b]0;${next}\x07`);
		lastWritten = next;
	};

	const setLabel = (next: string | null | undefined): void => {
		if (!active || disposed) return;
		label = next ?? undefined;
		render();
	};

	const setState = (next: TerminalTitleState): void => {
		if (!active || disposed) return;
		if (state === next) return;
		state = next;
		if (next === "working") {
			frame = 0;
			startTimer();
		} else {
			stopTimer();
		}
		render();
	};

	const dispose = (): void => {
		if (disposed) return;
		if (!active) {
			disposed = true;
			return;
		}
		stopTimer();
		disposed = true;
		if (!pushed) return;
		safeWrite(TERMINAL_TITLE_RESET);
		pushed = false;
		lastWritten = undefined;
	};

	const current = (): string | undefined => (active && !disposed ? lastWritten : undefined);

	return { setLabel, setState, dispose, current };
}
