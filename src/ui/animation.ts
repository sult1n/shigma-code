/** Сдержанные анимации TUI: звёздочка Thinking, спиннеры, пульс тулзов. */
import type { ThemeColors } from "../themes/index.ts";
import { mixHex } from "./styled.ts";

export const DEFAULT_ANIMATION_SPEED = 0.6;
export const MIN_ANIMATION_SPEED = 0.2;
export const MAX_ANIMATION_SPEED = 2.0;
/** Пресеты для /settings: 0.60x — спокойный базовый тик ≈83ms. */
export const ANIMATION_SPEED_PRESETS: readonly number[] = [0.35, 0.6, 1.0, 1.6];

export const THINKING_STARS = ["·", "✢", "✳", "✶", "✻", "✽"] as const;
export const STATIC_THINKING_STAR = "✻";
export const SUBAGENT_SPINNER_FRAMES = ["◐", "◓", "◑", "◒"] as const;

export function normalizeAnimationSpeed(value: unknown, fallback = DEFAULT_ANIMATION_SPEED): number {
	const numeric = typeof value === "number" ? value : Number.NaN;
	const base = Number.isFinite(numeric) ? numeric : fallback;
	const clamped = Math.max(MIN_ANIMATION_SPEED, Math.min(MAX_ANIMATION_SPEED, base));
	return Number(clamped.toFixed(2));
}

/** Базовый тик анимации: 1.00x = 50ms, 0.60x ≈ 83ms. */
export function animationTickMs(speed: number = DEFAULT_ANIMATION_SPEED): number {
	return Math.max(1, Math.round(50 / normalizeAnimationSpeed(speed)));
}

export function formatAnimationSpeed(speed: number): string {
	return `${normalizeAnimationSpeed(speed).toFixed(2)}x`;
}

/** Следующий/предыдущий пресет скорости с зацикливанием. */
export function nextAnimationSpeed(current: number, direction = 1): number {
	const value = normalizeAnimationSpeed(current);
	const step = direction >= 0 ? 1 : -1;
	if (step > 0) {
		const next = ANIMATION_SPEED_PRESETS.find((preset) => preset > value + 1e-9);
		return next ?? ANIMATION_SPEED_PRESETS[0]!;
	}
	for (let index = ANIMATION_SPEED_PRESETS.length - 1; index >= 0; index -= 1) {
		const preset = ANIMATION_SPEED_PRESETS[index]!;
		if (preset < value - 1e-9) return preset;
	}
	return ANIMATION_SPEED_PRESETS[ANIMATION_SPEED_PRESETS.length - 1]!;
}

/** Звёздочка Thinking: активная меняется каждые 2 базовых тика, завершённая — статичный ✻. */
export function thinkingStarForTick(tick: number, active: boolean): string {
	if (!active) return STATIC_THINKING_STAR;
	const index = Math.floor(Math.max(0, tick) / 2) % THINKING_STARS.length;
	return THINKING_STARS[index]!;
}

/** Мини-спиннер субагента: смена каждые 2 базовых тика. */
export function subagentSpinnerForTick(tick: number): string {
	const index = Math.floor(Math.max(0, tick) / 2) % SUBAGENT_SPINNER_FRAMES.length;
	return SUBAGENT_SPINNER_FRAMES[index]!;
}

/** Мягкая пульсация акцента для спиннера субагента. */
export function subagentSpinnerColor(colors: ThemeColors, tick: number): string {
	const phase = [0.55, 0.78, 1, 0.78][Math.floor(Math.max(0, tick) / 2) % 4]!;
	return mixHex(colors.bg, colors.accent, phase);
}

/**
 * Плавный пульс точки выполняющегося тулза: dim → accent → fg → accent → dim.
 * Полный цикл — 16 базовых тиков (~1.33s при 0.60x), цвет интерполируется
 * между ключевыми кадрами каждый тик, без резких скачков.
 */
export function toolPulseColor(colors: ThemeColors, tick: number): string {
	const palette = [colors.dim, colors.accent, colors.fg, colors.accent];
	const value = Math.max(0, tick);
	const segment = Math.floor(value / 4) % palette.length;
	const fraction = (value % 4) / 4;
	const from = palette[segment]!;
	const to = palette[(segment + 1) % palette.length]!;
	return mixHex(from, to, fraction);
}

/** Плавное затухание линии композера после Esc: --warn → --rule (smoothstep). */
export function composerRuleFlashColor(colors: ThemeColors, progress: number): string {
	const raw = Math.max(0, Math.min(1, progress));
	const eased = raw * raw * (3 - 2 * raw);
	return mixHex(colors.warn, colors.rule, eased);
}
