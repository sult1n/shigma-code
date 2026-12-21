/**
 * Локальная оркестрация `/loop` для shigma-code.
 *
 * В RPC-режиме omp 19.6.1 нет loop mode и команд для него, поэтому клиент сам
 * разбирает аргументы, хранит состояние цикла, проверяет лимиты/условия и
 * переотправляет prompt после завершённого хода. Здесь же — чистые хелперы
 * парсинга и переходов состояния, чтобы их можно было покрыть unit-тестами
 * без запуска TUI и бэкенда.
 */

export type LoopConditionKind = "while" | "until";

export type LoopCondition = {
	kind: LoopConditionKind;
	command: string;
};

export type LoopSpec = {
	count?: number;
	durationMs?: number;
	condition?: LoopCondition;
	prompt: string;
};

export type LoopStatus = "off" | "armed" | "running" | "paused";

export type LoopState = {
	status: LoopStatus;
	prompt: string;
	count?: number;
	durationMs?: number;
	condition?: LoopCondition;
	/** Запускать `/compact` между итерациями. */
	compactBetween: boolean;
	/** Сколько итераций уже запущено (для индикатора `2/10` и лимита count). */
	iteration: number;
	/** Начало отсчёта durationMs; сбрасывается `/loop reset`. */
	startedAt?: number;
	/** Текущая итерация запущена и ожидает завершения хода. */
	inFlight: boolean;
	/** Между итерациями идёт компакция. */
	compacting: boolean;
};

export type LoopCommand =
	| { kind: "off" }
	| { kind: "compact" }
	| { kind: "reset" }
	| { kind: "resume" }
	| { kind: "start"; spec: LoopSpec }
	| { kind: "error"; message: string };

export function initialLoopState(): LoopState {
	return {
		status: "off",
		prompt: "",
		compactBetween: false,
		iteration: 0,
		inFlight: false,
		compacting: false,
	};
}

/** Разбить строку на токены как shell: одинарные/двойные кавычки и `\`. */
export function splitShellArgs(input: string): { tokens: string[]; error?: string } {
	const tokens: string[] = [];
	let current = "";
	let started = false;
	let quote: "'" | '"' | undefined;

	for (let index = 0; index < input.length; index += 1) {
		const char = input[index]!;
		if (quote === "'") {
			if (char === "'") quote = undefined;
			else current += char;
			continue;
		}
		if (quote === '"') {
			if (char === '"') {
				quote = undefined;
			} else if (char === "\\" && index + 1 < input.length) {
				const next = input[index + 1]!;
				if (next === '"' || next === "\\") {
					current += next;
					index += 1;
				} else {
					current += char;
				}
			} else {
				current += char;
			}
			continue;
		}
		if (char === "'" || char === '"') {
			quote = char;
			started = true;
			continue;
		}
		if (char === "\\" && index + 1 < input.length) {
			current += input[index + 1]!;
			started = true;
			index += 1;
			continue;
		}
		if (/\s/.test(char)) {
			if (started) {
				tokens.push(current);
				current = "";
				started = false;
			}
			continue;
		}
		current += char;
		started = true;
	}

	if (quote) return { tokens: [], error: "Parse error: unclosed quote." };
	if (started) tokens.push(current);
	return { tokens };
}

type DurationParse = { ms: number } | { error: string } | undefined;

function parseDurationToken(token: string): DurationParse {
	const match = /^(\d+(?:\.\d+)?)([A-Za-z]+)$/.exec(token);
	if (!match) return undefined;
	const value = Number(match[1]);
	const unit = match[2]!.toLowerCase();
	const factor = unit === "s" ? 1_000 : unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : undefined;
	if (factor === undefined) return { error: "Loop duration unit must be seconds, minutes, or hours." };
	if (!Number.isFinite(value) || value <= 0) return { error: "Loop duration must be positive." };
	return { ms: Math.round(value * factor) };
}

/** Длительность в миллисекундах (`30s`, `10m`, `1h`); undefined для не-длительности/ошибки. */
export function parseDurationMs(token: string): number | undefined {
	const parsed = parseDurationToken(token.trim());
	return parsed && "ms" in parsed ? parsed.ms : undefined;
}

/**
 * `/loop` без аргументов и `off|stop` — выключить; `compact` — тумблер
 * компакции между итерациями; `reset` — сбросить счётчик и таймер;
 * `resume` — продолжить после паузы; иначе `[count|duration] [--while|--until
 * '<cmd>'] [prompt]`.
 */
export function parseLoopCommand(argument: string): LoopCommand {
	const split = splitShellArgs(argument);
	if (split.error) return { kind: "error", message: split.error };
	const tokens = split.tokens;
	if (tokens.length === 0) return { kind: "off" };

	const head = tokens[0]!.toLowerCase();
	if (tokens.length === 1) {
		if (head === "off" || head === "stop") return { kind: "off" };
		if (head === "compact") return { kind: "compact" };
		if (head === "reset") return { kind: "reset" };
		if (head === "resume") return { kind: "resume" };
	}

	let count: number | undefined;
	let durationMs: number | undefined;
	let condition: LoopCondition | undefined;
	const promptTokens: string[] = [];
	let index = 0;
	while (index < tokens.length) {
		const token = tokens[index]!;
		if (promptTokens.length === 0) {
			const flag = /^--(while|until)(?:=(.*))?$/.exec(token);
			if (flag) {
				const kind = flag[1] as LoopConditionKind;
				let command = flag[2];
				if (command === undefined) {
					index += 1;
					command = tokens[index];
				}
				if (command === undefined || command === "") {
					return {
						kind: "error",
						message: `--${kind} needs a shell command. Quote it when it contains spaces: /loop --${kind} 'bun test'.`,
					};
				}
				if (condition) return { kind: "error", message: "Use only one of --while or --until." };
				condition = { kind, command };
				index += 1;
				continue;
			}
			if (count === undefined && /^[+-]?\d+$/.test(token)) {
				const value = Number(token);
				if (!Number.isInteger(value) || value <= 0) {
					return { kind: "error", message: "Loop count must be a positive integer." };
				}
				count = value;
				index += 1;
				continue;
			}
			if (durationMs === undefined) {
				const duration = parseDurationToken(token);
				if (duration) {
					if ("error" in duration) return { kind: "error", message: duration.error };
					durationMs = duration.ms;
					index += 1;
					continue;
				}
			}
		}
		promptTokens.push(token);
		index += 1;
	}

	return {
		kind: "start",
		spec: {
			...(count !== undefined ? { count } : {}),
			...(durationMs !== undefined ? { durationMs } : {}),
			...(condition ? { condition } : {}),
			prompt: promptTokens.join(" "),
		},
	};
}

export type LoopConditionExit = {
	exitCode: number | null;
	signal?: string | null;
	error?: string;
};

export type LoopConditionVerdict =
	| { action: "continue" }
	| { action: "stop"; reason: "satisfied" | "no-longer-holds" }
	| { action: "error"; detail: string };

/**
 * Семантика кодов выхода upstream:
 * - 0 — continue, 1 — stop, >=2/ошибка/сигнал — ошибка и выключение цикла;
 * - для `--until` инвертировано: 0 — условие выполнено (stop), 1 — continue;
 * - для `--while`: 0 — continue, 1 — условие больше не держится (stop).
 */
export function evaluateLoopCondition(kind: LoopConditionKind, exit: LoopConditionExit): LoopConditionVerdict {
	if (exit.error) return { action: "error", detail: exit.error };
	if (exit.signal) return { action: "error", detail: `signal ${exit.signal}` };
	if (exit.exitCode === null) return { action: "error", detail: "no exit code" };
	if (exit.exitCode === 0) {
		if (kind === "until") return { action: "stop", reason: "satisfied" };
		return { action: "continue" };
	}
	if (exit.exitCode === 1) {
		if (kind === "while") return { action: "stop", reason: "no-longer-holds" };
		return { action: "continue" };
	}
	return { action: "error", detail: `exit ${exit.exitCode}` };
}

/** Notice при остановке цикла из-за условия; пустая строка для continue. */
export function loopConditionNotice(kind: LoopConditionKind, command: string, verdict: LoopConditionVerdict): string {
	if (verdict.action === "stop") {
		return kind === "until"
			? `Loop condition \`${command}\` is now satisfied. Loop mode disabled.`
			: `Loop condition \`${command}\` no longer holds. Loop mode disabled.`;
	}
	if (verdict.action === "error") {
		return `Loop condition \`${command}\` failed (${verdict.detail}). Loop mode disabled.`;
	}
	return "";
}

/** Применить новый spec к состоянию (пустой prompt — armed). */
export function applyLoopSpec(state: LoopState, spec: LoopSpec, now = Date.now()): LoopState {
	const status: LoopStatus = spec.prompt ? "running" : "armed";
	return {
		status,
		prompt: spec.prompt,
		...(spec.count !== undefined ? { count: spec.count } : {}),
		...(spec.durationMs !== undefined ? { durationMs: spec.durationMs } : {}),
		...(spec.condition ? { condition: spec.condition } : {}),
		compactBetween: state.compactBetween,
		iteration: 0,
		...(spec.prompt ? { startedAt: now } : {}),
		inFlight: false,
		compacting: false,
	};
}

/** Armed loop: следующий обычный пользовательский промпт становится loop prompt. */
export function withLoopPrompt(state: LoopState, prompt: string, now = Date.now()): LoopState {
	return applyLoopSpec(
		state,
		{
			...(state.count !== undefined ? { count: state.count } : {}),
			...(state.durationMs !== undefined ? { durationMs: state.durationMs } : {}),
			...(state.condition ? { condition: state.condition } : {}),
			prompt,
		},
		now,
	);
}

/** Выключить loop, сохранив пользовательскую настройку compaction между итерациями. */
export function disableLoop(state: LoopState): LoopState {
	return {
		...initialLoopState(),
		compactBetween: state.compactBetween,
	};
}

export function toggleLoopCompact(state: LoopState): LoopState {
	return { ...state, compactBetween: !state.compactBetween };
}

/** Сбросить счётчик и таймер, оставив активный режим. */
export function resetLoopCounter(state: LoopState, now = Date.now()): LoopState {
	if (state.status === "off") return state;
	return { ...state, iteration: 0, startedAt: now };
}

export function beginLoopIteration(state: LoopState, now = Date.now()): LoopState {
	if (state.status === "off") return state;
	return {
		...state,
		status: "running",
		iteration: state.iteration + 1,
		startedAt: state.startedAt ?? now,
		inFlight: true,
		compacting: false,
	};
}

export function finishLoopIteration(state: LoopState): LoopState {
	return { ...state, inFlight: false };
}

export function pauseLoop(state: LoopState): LoopState {
	if (state.status !== "running" && state.status !== "armed") return state;
	return { ...state, status: "paused", inFlight: false, compacting: false };
}

export function resumeLoop(state: LoopState): LoopState {
	if (state.status !== "paused") return state;
	return { ...state, status: state.prompt ? "running" : "armed", inFlight: false, compacting: false };
}

export type LoopLimitVerdict = { reached: false } | { reached: true; reason: "count" | "duration" };

/** Проверить count/duration перед следующей итерацией. */
export function evaluateLoopLimit(state: LoopState, now = Date.now()): LoopLimitVerdict {
	if (state.count !== undefined && state.iteration >= state.count) {
		return { reached: true, reason: "count" };
	}
	if (state.durationMs !== undefined && state.startedAt !== undefined && now - state.startedAt >= state.durationMs) {
		return { reached: true, reason: "duration" };
	}
	return { reached: false };
}

/** Текст индикатора инфобара: `>> loop`, `>> loop 2/10`, `>> loop paused`. */
export function loopIndicator(state: LoopState): string | undefined {
	if (state.status === "off") return undefined;
	if (state.status === "paused") return ">> loop paused";
	if (state.count !== undefined) return `>> loop ${state.iteration}/${state.count}`;
	return ">> loop";
}

/** Нужно ли превратить обычный ввод во время хода в steer при активном loop. */
export function shouldSteerLoopMessage(state: LoopState): boolean {
	return state.status === "running" && state.inFlight;
}
