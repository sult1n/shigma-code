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
	/** Фаза бегущего блика; по умолчанию совпадает с frame. */
	shimmerFrame?: number;
	action: string;
	startedAt: number;
	now: number;
	tokens: number;
	/** Активный auto-retry: вместо Thinking... рисуем статус повтора. */
	retry?: GenerationRetry;
	/** Тишина LLM дольше порога: Gen Bar рисует Stalled цветом warn. */
	stalledMs?: number;
};

/** Состояние паузы перед автоматическим повтором хода. */
export type GenerationRetry = {
	attempt: number;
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

/** Роль сегмента Gen Bar: спиннер/peak — акцент, strong — fg, dim — dim, normal — muted. */
export type GenerationSegmentRole = "spinner" | "dim" | "normal" | "strong" | "peak";

export type GenerationSegment = {
	text: string;
	role: GenerationSegmentRole;
};

const SHIMMER_WIDTH = 5;
const SHIMMER_RADIUS = Math.floor(SHIMMER_WIDTH / 2);

function shimmerSegments(text: string, phase: number): GenerationSegment[] {
	const chars = Array.from(text);
	if (chars.length === 0) return [];
	const period = chars.length + SHIMMER_WIDTH;
	const raw = Number.isFinite(phase) ? Math.trunc(phase) : 0;
	// Центр волны плавно входит слева, проходит слово и уходит вправо:
	// dim → muted → fg → accent → fg → muted → dim, шириной 5 символов.
	const center = (((raw % period) + period) % period) - SHIMMER_RADIUS;
	const segments: GenerationSegment[] = [];
	let currentRole: GenerationSegmentRole | undefined;
	let buffer = "";
	const flush = (): void => {
		if (!buffer || !currentRole) return;
		segments.push({ text: buffer, role: currentRole });
		buffer = "";
	};
	for (let index = 0; index < chars.length; index += 1) {
		const distance = Math.abs(index - center);
		const role: GenerationSegmentRole =
			distance === 0
				? "peak"
				: distance === 1
					? "strong"
					: distance === 2
						? "dim"
						: "normal";
		if (role !== currentRole) {
			flush();
			currentRole = role;
		}
		buffer += chars[index]!;
	}
	flush();
	return segments;
}

/**
 * Разбивка живой строки на цветовые сегменты. Текст совпадает с
 * formatGenerationLine, а highlight — бегущее окно в 3 буквы по слову статуса.
 */
export function generationLineSegments(opts: GenerationLineOptions): GenerationSegment[] {
	const spinner: GenerationSegment = { text: spinnerFrame(opts.frame), role: "spinner" };
	const space: GenerationSegment = { text: " ", role: "normal" };
	if (opts.stalledMs !== undefined) {
		const silence = Math.max(1, Math.round(opts.stalledMs / 1000));
		return [spinner, space, { text: `Stalled (no tokens for ${silence}s) · esc to cancel`, role: "normal" }];
	}
	const elapsedMs = opts.now - (opts.retry?.startedAt ?? opts.startedAt);
	const seconds = Number.isFinite(elapsedMs) ? Math.floor(Math.max(0, elapsedMs) / 1000) : 0;
	const phase = opts.shimmerFrame ?? opts.frame;
	if (opts.retry) {
		const attempt = Number.isFinite(opts.retry.attempt) ? Math.max(1, Math.trunc(opts.retry.attempt)) : 1;
		const max = Number.isFinite(opts.retry.maxAttempts) ? Math.max(attempt, Math.trunc(opts.retry.maxAttempts)) : attempt;
		const error = shortRetryError(opts.retry.errorMessage);
		const detail = error ? ` · ${error}` : "";
		return [
			spinner,
			space,
			...shimmerSegments("Retrying", phase),
			{ text: ` (${attempt}/${max})${detail} (${seconds}s · esc to cancel)`, role: "normal" },
		];
	}
	const action = opts.action.length > 0 ? opts.action : "Thinking";
	const label = action.endsWith("...") ? action : `${action}...`;
	return [
		spinner,
		space,
		...shimmerSegments(label, phase),
		{ text: ` (${seconds}s · ↑ ${formatTokens(opts.tokens)} tokens · esc to cancel)`, role: "normal" },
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
 * `<spinner> <Action>... (<Xs> · ↑ <N> tokens · esc to cancel)`.
 * Во время auto-retry: `<spinner> Retrying (1/3) · <error> (<Xs> · esc to cancel)`.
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
