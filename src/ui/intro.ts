/**
 * Внутришелловая стартовая анимация заголовка: градиент и пробегающий блик
 * на маскоте/слове shigma code, как welcome-intro в omp. Не блокирует UI.
 */
import type { Theme } from "../themes/index.ts";

export const INTRO_DURATION_MS = 2600;

export function shouldShowIntro(env: NodeJS.ProcessEnv = process.env): boolean {
	const off = env.SHIGMA_NO_SPLASH?.trim().toLowerCase();
	if (off === "1" || off === "true" || off === "yes") return false;
	if (env.NODE_TEST_CONTEXT) return false;
	return true;
}

export type Rgb = [number, number, number];

export function parseHex(hex: string): Rgb {
	const clean = hex.replace("#", "");
	const full = clean.length === 3 ? [...clean].map((char) => char + char).join("") : clean;
	return [
		parseInt(full.slice(0, 2), 16) || 0,
		parseInt(full.slice(2, 4), 16) || 0,
		parseInt(full.slice(4, 6), 16) || 0,
	];
}

export function themeGradientStops(theme: Theme): Rgb[] {
	return [parseHex(theme.colors.accent), parseHex(theme.colors.modeEdit), parseHex(theme.colors.success)];
}

export function gradientColor(t: number, stops: readonly Rgb[], shine = 0): string {
	const clamped = Math.max(0, Math.min(1, t));
	const scaled = clamped * (stops.length - 1);
	const index = Math.min(stops.length - 2, Math.floor(scaled));
	const fraction = scaled - index;
	const from = stops[index]!;
	const to = stops[index + 1]!;
	const channels = [0, 1, 2].map((channel) => {
		const base = from[channel]! + (to[channel]! - from[channel]!) * fraction;
		return Math.round(base + (255 - base) * shine);
	});
	return `#${channels.map((value) => Math.max(0, Math.min(255, value)).toString(16).padStart(2, "0")).join("")}`;
}

export type IntroFrame = {
	progress: number;
	eased: number;
	phase: number;
	shinePos: number;
	shineStrength: number;
};

export function introFrame(elapsedMs: number, durationMs = INTRO_DURATION_MS): IntroFrame {
	const elapsed = Math.max(0, elapsedMs);
	const progress = Math.max(0, Math.min(1, elapsed / Math.max(1, durationMs)));
	const eased = 1 - (1 - progress) ** 3;
	return {
		progress,
		eased,
		phase: (elapsed / 1600) % 1,
		shinePos: (progress * 2.2) % 1,
		shineStrength: Math.max(0, 1 - progress) * 0.85,
	};
}
