/**
 * Заголовок терминала (OSC 0/2) с состоянием агента.
 *
 * Поддерживаются шесть пресетов из UI-лаборатории: omp Classic, Claude Sparkle,
 * Scanner Wave, Quiet Pulse, Rich Telemetry и Shigma Geometric. Пресет и скорость
 * настраиваются в `/settings` и `/title`; по умолчанию — `Claude Sparkle` (2) и `0.60x`.
 */

export type TerminalTitlePresetId = "omp" | "sparkle" | "wave" | "pulse" | "telemetry" | "geo";
export type TerminalTitleState =
	| "idle"
	| "thinking"
	| "generating"
	| "tool"
	| "agents"
	| "ask"
	| "done"
	| "error";

export type TerminalTitlePresetInfo = {
	id: TerminalTitlePresetId;
	number: 1 | 2 | 3 | 4 | 5 | 6;
	name: string;
	tag: string;
	description: string;
};

export const TERMINAL_TITLE_PRESETS: readonly TerminalTitlePresetInfo[] = [
	{
		id: "omp",
		number: 1,
		name: "omp Classic",
		tag: "cleanest",
		description: "Minimal Braille spinner like omp, with clean idle mark and state symbols.",
	},
	{
		id: "sparkle",
		number: 2,
		name: "Claude Sparkle",
		tag: "brand vibe",
		description: "Morphing sparkle glyph paired with crisp action label.",
	},
	{
		id: "wave",
		number: 3,
		name: "Scanner Wave",
		tag: "high visibility",
		description: "Easy to spot in peripheral vision inside window/tab bars.",
	},
	{
		id: "pulse",
		number: 4,
		name: "Quiet Pulse",
		tag: "subtle",
		description: "Calm breathing circle without twitchy motion.",
	},
	{
		id: "telemetry",
		number: 5,
		name: "Rich Telemetry",
		tag: "multi-window",
		description: "Shows action, elapsed time and folder for many parallel sessions.",
	},
	{
		id: "geo",
		number: 6,
		name: "Shigma Geometric",
		tag: "signature",
		description: "Blocky corner rotation echoing the pixel mascot of shigma code.",
	},
];

export const DEFAULT_TERMINAL_TITLE_PRESET: TerminalTitlePresetId = "sparkle";
export const DEFAULT_TERMINAL_TITLE_SPEED = 0.6;
export const MIN_TERMINAL_TITLE_SPEED = 0.25;
export const MAX_TERMINAL_TITLE_SPEED = 2.0;
export const TERMINAL_TITLE_BASE_FPS = 14;
export const TERMINAL_TITLE_SPEED_PRESETS: readonly number[] = [0.25, 0.6, 1.0, 1.5, 2.0];
export const TERMINAL_TITLE_DEFAULT_BRAND = "shigma";
export const TERMINAL_TITLE_DEFAULT_MAX_LABEL = 80;
export const TERMINAL_TITLE_ANIMATED_FRAMES = 120;

const BRAILLE = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
const SPARKS = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"] as const;
const ORBITS = ["▖", "▘", "▝", "▗"] as const;
const BOXSPIN = ["◰", "◳", "◲", "◱"] as const;
const PULSES = ["○", "◔", "◑", "◕", "●", "◕", "◑", "◔"] as const;
const SCANNER = ["▓░░░░", "░▓░░░", "░░▓░░", "░░░▓░", "░░░░▓", "░░░▓░", "░░▓░░", "░▓░░░"] as const;
const TOOLBAR = ["▸░░░░", "▸▸░░░", "░▸▸░░", "░░▸▸░", "░░░▸▸", "░░░░▸"] as const;
const AGENT_SPINNER = ["◐", "◓", "◑", "◒"] as const;

/** Состояния, в которых заголовок анимируется и показывает таймер. */
export const TERMINAL_TITLE_ANIMATED_STATES: Record<TerminalTitleState, boolean> = {
	idle: false,
	thinking: true,
	generating: true,
	tool: true,
	agents: true,
	ask: false,
	done: false,
	error: false,
};

export const TERMINAL_TITLE_TIMER_STATES: Record<TerminalTitleState, boolean> = {
	idle: false,
	thinking: true,
	generating: true,
	tool: true,
	agents: true,
	ask: false,
	done: true,
	error: false,
};

export type TerminalTitleDetails = {
	/** Имя активного инструмента для состояния `tool`; по умолчанию `bash`. */
	toolName?: string;
	/** Количество активных воркеров для состояния `agents`; по умолчанию 2. */
	agentCount?: number;
	/** Прошедшие секунды текущего хода. */
	elapsedSeconds?: number;
};

export type BuildTerminalTitleOptions = TerminalTitleDetails & {
	/** Бренд в начале заголовка; по умолчанию `shigma`. */
	brand?: string;
	/** Максимальная длина label после санитизации; по умолчанию 80. */
	maxLabelLength?: number;
	/** Пресет заголовка; по умолчанию `sparkle` (2). */
	preset?: TerminalTitlePresetId | string | number;
};

export type TerminalTitleOptions = {
	/** Куда писать escape-последовательности; по умолчанию `process.stdout.write`. */
	write?: (sequence: string) => void;
	/** TTY-детект; по умолчанию `process.stdout.isTTY`. */
	isTTY?: boolean;
	/** Явный интервал кадров для тестов; иначе вычисляется из `speed`. */
	intervalMs?: number;
	/** Скорость анимации; по умолчанию `0.60x`. */
	speed?: number;
	/** Пресет заголовка; по умолчанию `Claude Sparkle` (2). */
	preset?: TerminalTitlePresetId | string | number;
	/** Окружение для `SHIGMA_NO_TITLE`; по умолчанию `process.env`. */
	env?: Readonly<Record<string, string | undefined>>;
	/** Явное отключение; `false` делает контроллер no-op. */
	enabled?: boolean;
};

export type TerminalTitleController = {
	setLabel(label: string | null | undefined): void;
	setDetails(details: TerminalTitleDetails): void;
	setState(state: TerminalTitleState): void;
	setPreset(preset: TerminalTitlePresetId | string | number): void;
	setSpeed(speed: number): void;
	dispose(): void;
	/** Последний записанный заголовок (для тестов/отладки). */
	current(): string | undefined;
};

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

export function findTerminalTitlePreset(value: unknown): TerminalTitlePresetInfo | undefined {
	if (typeof value === "number" && Number.isFinite(value)) {
		const number = Math.trunc(value);
		return TERMINAL_TITLE_PRESETS.find((preset) => preset.number === number);
	}
	if (typeof value !== "string") return undefined;
	const raw = value.trim().toLowerCase();
	if (/^[1-6]$/.test(raw)) return TERMINAL_TITLE_PRESETS.find((preset) => preset.number === Number(raw));
	return TERMINAL_TITLE_PRESETS.find((preset) => preset.id === raw || preset.name.toLowerCase() === raw);
}

export function normalizeTerminalTitlePreset(value: unknown): TerminalTitlePresetId {
	return findTerminalTitlePreset(value)?.id ?? DEFAULT_TERMINAL_TITLE_PRESET;
}

export function terminalTitlePresetLabel(value: unknown): string {
	const preset = findTerminalTitlePreset(value) ?? TERMINAL_TITLE_PRESETS[1]!;
	return `${preset.number}. ${preset.name}`;
}

export function normalizeTerminalTitleSpeed(value: unknown, fallback = DEFAULT_TERMINAL_TITLE_SPEED): number {
	const numeric = typeof value === "number" ? value : Number.NaN;
	const base = Number.isFinite(numeric) ? numeric : fallback;
	const clamped = Math.max(MIN_TERMINAL_TITLE_SPEED, Math.min(MAX_TERMINAL_TITLE_SPEED, base));
	return Number(clamped.toFixed(2));
}

export function formatTerminalTitleSpeed(speed: number): string {
	return `${normalizeTerminalTitleSpeed(speed).toFixed(2)}x`;
}

/** Базовый шаг 14 fps при 1.00x: 0.60x ≈ 119ms на кадр. */
export function terminalTitleIntervalMs(speed: number = DEFAULT_TERMINAL_TITLE_SPEED): number {
	return Math.max(1, Math.round(1000 / (TERMINAL_TITLE_BASE_FPS * normalizeTerminalTitleSpeed(speed))));
}

export function nextTerminalTitleSpeed(current: number, direction = 1): number {
	const value = normalizeTerminalTitleSpeed(current);
	const step = direction >= 0 ? 1 : -1;
	if (step > 0) {
		return TERMINAL_TITLE_SPEED_PRESETS.find((preset) => preset > value + 1e-9) ?? TERMINAL_TITLE_SPEED_PRESETS[0]!;
	}
	for (let index = TERMINAL_TITLE_SPEED_PRESETS.length - 1; index >= 0; index -= 1) {
		const preset = TERMINAL_TITLE_SPEED_PRESETS[index]!;
		if (preset < value - 1e-9) return preset;
	}
	return TERMINAL_TITLE_SPEED_PRESETS[TERMINAL_TITLE_SPEED_PRESETS.length - 1]!;
}

export function cycleTerminalTitlePreset(current: unknown, direction = 1): TerminalTitlePresetId {
	const currentId = normalizeTerminalTitlePreset(current);
	const index = TERMINAL_TITLE_PRESETS.findIndex((preset) => preset.id === currentId);
	const step = direction >= 0 ? 1 : -1;
	return TERMINAL_TITLE_PRESETS[(Math.max(0, index) + step + TERMINAL_TITLE_PRESETS.length) % TERMINAL_TITLE_PRESETS.length]!
		.id;
}

function normalizeFrame(frame: number, length: number): number {
	if (!Number.isFinite(frame)) return 0;
	const normalized = ((Math.trunc(frame) % length) + length) % length;
	return normalized;
}

function timerText(elapsedSeconds: number | undefined): string | undefined {
	if (elapsedSeconds === undefined || !Number.isFinite(elapsedSeconds)) return undefined;
	return `${Math.max(0, Math.floor(elapsedSeconds))}s`;
}

function buildTail(
	label: string | undefined,
	state: TerminalTitleState,
	elapsedSeconds: number | undefined,
	alwaysTimeFirst: boolean,
): string {
	const timer = TERMINAL_TITLE_TIMER_STATES[state] ? timerText(elapsedSeconds) : undefined;
	if (alwaysTimeFirst && timer) return ` ${timer}${label ? ` · ${label}` : ""}`;
	const parts: string[] = [];
	if (timer) parts.push(timer);
	if (label) parts.push(label);
	return parts.length > 0 ? ` · ${parts.join(" · ")}` : "";
}

function renderPreset(
	preset: TerminalTitlePresetId,
	state: TerminalTitleState,
	frame: number,
	brand: string,
	tail: string,
	tool: string,
	agents: number,
): string {
	const step = normalizeFrame(frame, TERMINAL_TITLE_ANIMATED_FRAMES);
	switch (preset) {
		case "omp": {
			const braille = BRAILLE[step % BRAILLE.length]!;
			if (state === "idle") return `✦ ${brand}${tail}`;
			if (state === "thinking" || state === "generating") return `${braille} ${brand}${tail}`;
			if (state === "tool") return `${braille} ${brand} · ${tool}${tail}`;
			if (state === "agents") return `${AGENT_SPINNER[step % AGENT_SPINNER.length]} ${brand} · ${agents} ${agents === 1 ? "agent" : "agents"}${tail}`;
			if (state === "ask") return `? ${brand} · ask${tail}`;
			if (state === "done") return `✓ ${brand}${tail}`;
			return `! ${brand} · error${tail}`;
		}
		case "sparkle": {
			const s = Math.floor(step / 2);
			const sparkle = SPARKS[s % SPARKS.length]!;
			if (state === "idle") return `✻ ${brand}${tail}`;
			if (state === "thinking") return `${sparkle} ${brand} · thinking${tail}`;
			if (state === "generating") return `${sparkle} ${brand} · writing${tail}`;
			if (state === "tool") return `${BOXSPIN[s % BOXSPIN.length]} ${brand} · ${tool}${tail}`;
			if (state === "agents") return `${sparkle} ${brand} · ${agents} ${agents === 1 ? "agent" : "agents"}${tail}`;
			if (state === "ask") return `◆ ${brand} · input needed${tail}`;
			if (state === "done") return `✓ ${brand} · ready${tail}`;
			return `✕ ${brand} · error${tail}`;
		}
		case "wave": {
			const scanner = SCANNER[step % SCANNER.length]!;
			if (state === "idle") return `${brand}${tail}`;
			if (state === "thinking" || state === "generating") return `${scanner} ${brand}${tail}`;
			if (state === "tool") return `${TOOLBAR[step % TOOLBAR.length]} ${brand} · ${tool}${tail}`;
			if (state === "agents") return `${scanner} ${agents}a · ${brand}${tail}`;
			if (state === "ask") return `[ ? ] ${brand} · answer${tail}`;
			if (state === "done") return `▓▓▓▓▓ ${brand} · done${tail}`;
			return `[ ! ] ${brand} · error${tail}`;
		}
		case "pulse": {
			const s = Math.floor(step / 2);
			const pulse = PULSES[s % PULSES.length]!;
			if (state === "idle") return `○ ${brand}${tail}`;
			if (state === "thinking" || state === "generating") return `${pulse} ${brand}${tail}`;
			if (state === "tool") return `▸ ${brand} · ${tool}${tail}`;
			if (state === "agents") return `${pulse} ${brand} · ${agents} ${agents === 1 ? "agent" : "agents"}${tail}`;
			if (state === "ask") return `◈ ${brand} · ask${tail}`;
			if (state === "done") return `● ${brand} · done${tail}`;
			return `× ${brand} · error${tail}`;
		}
		case "telemetry": {
			const braille = BRAILLE[step % BRAILLE.length]!;
			if (state === "idle") return `${brand}${tail}`;
			if (state === "thinking") return `${braille} Thinking${tail}`;
			if (state === "generating") return `${braille} Writing${tail}`;
			if (state === "tool") return `${braille} ${tool.charAt(0).toUpperCase()}${tool.slice(1)}${tail}`;
			if (state === "agents") return `${AGENT_SPINNER[step % AGENT_SPINNER.length]} ${agents} ${agents === 1 ? "agent" : "agents"}${tail}`;
			if (state === "ask") return `? Needs input${tail}`;
			if (state === "done") return `✓ Done${tail}`;
			return `! Failed${tail}`;
		}
		case "geo": {
			const s = Math.floor(step / 2);
			const orbit = ORBITS[s % ORBITS.length]!;
			const box = BOXSPIN[s % BOXSPIN.length]!;
			if (state === "idle") return `◫ ${brand}${tail}`;
			if (state === "thinking" || state === "generating") return `${orbit} ${brand}${tail}`;
			if (state === "tool") return `${box} ${brand} · ${tool}${tail}`;
			if (state === "agents") return `${box} ${brand} · ${agents}a${tail}`;
			if (state === "ask") return `▣ ${brand} · ask${tail}`;
			if (state === "done") return `■ ${brand} · done${tail}`;
			return `▤ ${brand} · err${tail}`;
		}
	}
}

/**
 * Собрать заголовок для выбранного пресета.
 *
 * Примеры при пресете по умолчанию (`sparkle`, 2):
 * `✻ shigma · app`, `✢ shigma · thinking · 14s · app`,
 * `◆ shigma · input needed · app`, `✓ shigma · ready · app`.
 */
export function buildTerminalTitle(
	label: string | null | undefined,
	state: TerminalTitleState,
	frame: number,
	options: BuildTerminalTitleOptions = {},
): string {
	const maxLength = normalizeMaxLength(options.maxLabelLength);
	const brand = sanitizeText(options.brand ?? TERMINAL_TITLE_DEFAULT_BRAND, TERMINAL_TITLE_DEFAULT_MAX_LABEL) ?? TERMINAL_TITLE_DEFAULT_BRAND;
	const cleanLabel = sanitizeText(label, maxLength);
	const tool = sanitizeText(options.toolName ?? "bash", 24) ?? "bash";
	const agents =
		options.agentCount !== undefined && Number.isFinite(options.agentCount) && options.agentCount > 0
			? Math.floor(options.agentCount)
			: 2;
	const preset = normalizeTerminalTitlePreset(options.preset);
	const tail = buildTail(cleanLabel, state, options.elapsedSeconds, preset === "telemetry");
	return renderPreset(preset, state, frame, brand, tail, tool, agents);
}

function envDisablesTitle(env: Readonly<Record<string, string | undefined>>): boolean {
	const raw = env.SHIGMA_NO_TITLE;
	if (raw === undefined) return false;
	const normalized = String(raw).trim().toLowerCase();
	return normalized === "1" || normalized === "true";
}

function normalizeInterval(value: number | undefined, speed: number): number {
	if (value === undefined || !Number.isFinite(value) || value <= 0) return terminalTitleIntervalMs(speed);
	return Math.max(1, Math.round(value));
}

export function createTerminalTitle(options: TerminalTitleOptions = {}): TerminalTitleController {
	const env = options.env ?? process.env;
	const isTTY = options.isTTY ?? Boolean(process.stdout.isTTY);
	const active = options.enabled !== false && isTTY && !envDisablesTitle(env);
	const write =
		options.write ??
		((sequence: string): void => {
			process.stdout.write(sequence);
		});

	let disposed = false;
	let label: string | undefined;
	let details: TerminalTitleDetails = {};
	let state: TerminalTitleState = "idle";
	let frame = 0;
	let preset: TerminalTitlePresetId = normalizeTerminalTitlePreset(options.preset);
	let speed = normalizeTerminalTitleSpeed(options.speed);
	let intervalMs = normalizeInterval(options.intervalMs, speed);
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

	const render = (): void => {
		if (!active || disposed) return;
		const next = buildTerminalTitle(label, state, frame, {
			preset,
			...details,
		});
		if (next === lastWritten) return;
		if (!pushed) {
			safeWrite(TERMINAL_TITLE_PUSH);
			pushed = true;
		}
		safeWrite(`\x1b]0;${next}\x07`);
		lastWritten = next;
	};

	const startTimer = (): void => {
		if (timer !== undefined) return;
		timer = setInterval(() => {
			if (disposed || !TERMINAL_TITLE_ANIMATED_STATES[state]) {
				stopTimer();
				return;
			}
			frame = (frame + 1) % TERMINAL_TITLE_ANIMATED_FRAMES;
			render();
		}, intervalMs);
		timer.unref?.();
	};

	const setLabel = (next: string | null | undefined): void => {
		if (!active || disposed) return;
		label = next ?? undefined;
		render();
	};

	const setDetails = (next: TerminalTitleDetails): void => {
		if (!active || disposed) return;
		details = { ...next };
		render();
	};

	const setState = (next: TerminalTitleState): void => {
		if (!active || disposed) return;
		if (state === next) return;
		state = next;
		if (TERMINAL_TITLE_ANIMATED_STATES[next]) {
			frame = 0;
			startTimer();
		} else {
			stopTimer();
		}
		render();
	};

	const setPreset = (next: TerminalTitlePresetId | string | number): void => {
		if (!active || disposed) return;
		preset = normalizeTerminalTitlePreset(next);
		render();
	};

	const setSpeed = (next: number): void => {
		if (!active || disposed) return;
		const normalized = normalizeTerminalTitleSpeed(next);
		if (normalized === speed) return;
		speed = normalized;
		if (options.intervalMs === undefined) intervalMs = normalizeInterval(undefined, speed);
		if (timer !== undefined) {
			stopTimer();
			if (TERMINAL_TITLE_ANIMATED_STATES[state]) startTimer();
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

	return { setLabel, setDetails, setState, setPreset, setSpeed, dispose, current };
}
