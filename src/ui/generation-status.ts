/** Живая строка генерации: спиннер, фаза, таймер и токены. */

import { formatTokens } from "../state/metrics.ts";

export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

/** Фаза статуса: действие уже готово к показу, detail — необязательное уточнение. */
export type GenerationPhase = {
	action: "Thinking" | "Generating" | "Running" | `Running ${string}`;
	detail?: string;
};

export type GenerationLineOptions = {
	frame: number;
	action: string;
	startedAt: number;
	now: number;
	tokens: number;
	/** Активный auto-retry: вместо Thinking... рисуем статус повтора. */
	retry?: GenerationRetry;
	/** Тишина LLM дольше порога: Gen Bar рисует Stalled цветом warn. */
	stalledMs?: number;
	/** Подсказка клавиши отмены: по умолчанию `shift+esc`. */
	cancelHint?: string;
};

/** Состояние паузы перед автоматическим повтором хода. */
export type GenerationRetry = {
	attempt: number;
	/** 0 — попытки не ограничены (stall-retry). */
	maxAttempts: number;
	/** Текст ошибки провайдера (может быть пустым). */
	errorMessage?: string;
	/** Момент, с которого считаем секунды ретрая. */
	startedAt: number;
};

/** Полное состояние живой строки, которым управляет UI. */
export type GenerationStatus = {
	action: string;
	startedAt: number;
	tokens: number;
	detail?: string;
	retry?: GenerationRetry;
	stalledMs?: number;
};

function spinnerFrame(frame: number): string {
	if (!Number.isFinite(frame)) return SPINNER_FRAMES[0];
	const size = SPINNER_FRAMES.length;
	const index = ((Math.trunc(frame) % size) + size) % size;
	return SPINNER_FRAMES[index] ?? SPINNER_FRAMES[0];
}

/** Роль сегмента Gen Bar: спиннер красится акцентом, остальное — muted. */
export type GenerationSegmentRole = "spinner" | "normal";

export type GenerationSegment = {
	text: string;
	role: GenerationSegmentRole;
};

/**
 * Разбивка живой строки на цветовые сегменты. Текст совпадает с
 * formatGenerationLine, а highlight — бегущее окно в 3 буквы по слову статуса.
 */
export function generationLineSegments(opts: GenerationLineOptions): GenerationSegment[] {
	const spinner: GenerationSegment = { text: spinnerFrame(opts.frame), role: "spinner" };
	const space: GenerationSegment = { text: " ", role: "normal" };
	const cancelHint = opts.cancelHint?.trim() || "shift+esc";
	if (opts.stalledMs !== undefined) {
		const silence = Math.max(1, Math.round(opts.stalledMs / 1000));
		return [spinner, space, { text: `Stalled (no tokens for ${silence}s) · ${cancelHint} to cancel`, role: "normal" }];
	}
	const elapsedMs = opts.now - (opts.retry?.startedAt ?? opts.startedAt);
	const seconds = Number.isFinite(elapsedMs) ? Math.floor(Math.max(0, elapsedMs) / 1000) : 0;
	if (opts.retry) {
		const attempt = Number.isFinite(opts.retry.attempt) ? Math.max(1, Math.trunc(opts.retry.attempt)) : 1;
		const maxAttempts = Number.isFinite(opts.retry.maxAttempts) ? Math.trunc(opts.retry.maxAttempts) : 0;
		const counter = maxAttempts > 0 ? `${attempt}/${Math.max(attempt, maxAttempts)}` : `${attempt}/∞`;
		const error = shortRetryError(opts.retry.errorMessage);
		const detail = error ? ` · ${error}` : "";
		return [spinner, space, { text: `Retrying (${counter})${detail} (${seconds}s · ${cancelHint} to cancel)`, role: "normal" }];
	}
	const action = opts.action.length > 0 ? opts.action : "Thinking";
	const label = action.endsWith("...") ? action : `${action}...`;
	return [
		spinner,
		space,
		{ text: `${label} (${seconds}s · ↑ ${formatTokens(opts.tokens)} tokens · ${cancelHint} to cancel)`, role: "normal" },
	];
}
/** Короткий однострочный текст ошибки для Gen Bar. */
export function shortRetryError(text: string | undefined, maxLength = 48): string {
	const clean = String(text ?? "").replace(/\s+/g, " ").trim();
	if (!clean) return "";
	if (clean.length <= maxLength) return clean;
	return `${clean.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

/**
 * `<spinner> <Action>... (<Xs> · ↑ <N> tokens · shift+esc to cancel)`.
 * Во время auto-retry: `<spinner> Retrying (1/3) · <error> (<Xs> · shift+esc to cancel)`.
 * Многоточие не дублируется, если действие уже им заканчивается.
 */
export function formatGenerationLine(opts: GenerationLineOptions): string {
	return generationLineSegments(opts)
		.map((segment) => segment.text)
		.join("");
}

/** Грубая оценка стриминговых токенов: 4 символа на токен. */
export function estimateStreamTokens(text: string): number {
	return Math.max(0, Math.round(text.length / 4));
}

/** Какая фаза сейчас активна; undefined — генерация простаивает. */
export function statusPhase(input: {
	thinking: boolean;
	streaming: boolean;
	pendingTool?: string;
	shell?: boolean;
}): GenerationPhase | undefined {
	if (input.thinking) return { action: "Thinking" };
	if (input.streaming) return { action: "Generating" };
	if (input.shell) return { action: "Running bash" };
	if (input.pendingTool) return { action: `Running ${input.pendingTool}` };
	return undefined;
}
