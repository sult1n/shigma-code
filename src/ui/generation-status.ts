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
};

/** Полное состояние живой строки, которым управляет UI. */
export type GenerationStatus = {
	action: string;
	startedAt: number;
	tokens: number;
	detail?: string;
};

function spinnerFrame(frame: number): string {
	if (!Number.isFinite(frame)) return SPINNER_FRAMES[0];
	const size = SPINNER_FRAMES.length;
	const index = ((Math.trunc(frame) % size) + size) % size;
	return SPINNER_FRAMES[index] ?? SPINNER_FRAMES[0];
}

/**
 * `<spinner> <Action>... (<Xs> · ↑ <N> tokens · esc to cancel)`.
 * Многоточие не дублируется, если действие уже им заканчивается.
 */
export function formatGenerationLine(opts: GenerationLineOptions): string {
	const action = opts.action.length > 0 ? opts.action : "Thinking";
	const label = action.endsWith("...") ? action : `${action}...`;
	const elapsedMs = opts.now - opts.startedAt;
	const seconds = Number.isFinite(elapsedMs) ? Math.floor(Math.max(0, elapsedMs) / 1000) : 0;
	return `${spinnerFrame(opts.frame)} ${label} (${seconds}s · ↑ ${formatTokens(opts.tokens)} tokens · esc to cancel)`;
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
