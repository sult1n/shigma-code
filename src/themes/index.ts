/** Загрузка тем: встроенные, пользовательские JSON, валидация. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BUILTIN_THEMES, DEFAULT_THEME, REQUIRED_COLORS, type Theme, type ThemeColors } from "./builtin.ts";

export type { Theme, ThemeColors } from "./builtin.ts";
export { BUILTIN_THEMES, DEFAULT_THEME, REQUIRED_COLORS } from "./builtin.ts";

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Проверка формы темы: имя, все обязательные цвета, hex-значения. */
export function validateTheme(raw: unknown): { ok: true; theme: Theme } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object") return { ok: false, error: "тема должна быть объектом" };
	const value = raw as Record<string, unknown>;
	const name = typeof value.name === "string" ? value.name : "";
	if (!name) return { ok: false, error: "нет поля name" };
	const colorsRaw = value.colors;
	if (!colorsRaw || typeof colorsRaw !== "object") return { ok: false, error: "нет поля colors" };
	const colors: Partial<ThemeColors> = {};
	for (const key of REQUIRED_COLORS) {
		const v = (colorsRaw as Record<string, unknown>)[key];
		if (typeof v !== "string" || !HEX.test(v)) {
			return { ok: false, error: `цвет ${key} отсутствует или не hex` };
		}
		colors[key] = v;
	}
	return { ok: true, theme: { name, colors: colors as ThemeColors } };
}

/** Каталоги пользовательских тем: наш репозиторий и конфиг omp. */
export function themeDirs(cwd = process.cwd()): string[] {
	const dirs = [join(cwd, "themes")];
	const ompAgent = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".omp", "agent");
	dirs.push(join(ompAgent, "themes"));
	return dirs;
}

export type ThemeRegistry = {
	names: string[];
	get(name: string): Theme;
	has(name: string): boolean;
};

/** Собирает встроенные и пользовательские темы; ошибки пользовательских не фатальны. */
export function loadThemes(dirs: readonly string[] = themeDirs()): ThemeRegistry & { errors: string[] } {
	const themes = new Map<string, Theme>(Object.entries(BUILTIN_THEMES));
	const errors: string[] = [];
	for (const dir of dirs) {
		if (!existsSync(dir)) continue;
		for (const entry of readdirSync(dir)) {
			if (!entry.endsWith(".json")) continue;
			const id = entry.slice(0, -5);
			try {
				const parsed = JSON.parse(readFileSync(join(dir, entry), "utf8"));
				const result = validateTheme(parsed);
				if (!result.ok) {
					errors.push(`${entry}: ${result.error}`);
					continue;
				}
				themes.set(id, result.theme);
			} catch (error) {
				errors.push(`${entry}: ${(error as Error).message}`);
			}
		}
	}
	return {
		errors,
		names: [...themes.keys()].sort(),
		has: (name) => themes.has(name),
		get(name) {
			const theme = themes.get(name) ?? themes.get(DEFAULT_THEME);
			if (!theme) throw new Error(`theme ${name} not found`);
			return theme;
		},
	};
}
