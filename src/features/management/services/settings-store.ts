/**
 * Настройки отображения и поведения, которыми управляет `/settings`.
 * Источник истины — store; RPC-эффекты (auto-compaction/retry) применяет
 * колбэк интеграции, чтобы модуль не спавнил процессы сам.
 */
import type { SettingRow } from "../types.ts";
import { DEFAULT_ANIMATION_SPEED, formatAnimationSpeed, normalizeAnimationSpeed } from "../../../ui/animation.ts";
import {
	DEFAULT_TERMINAL_TITLE_PRESET,
	DEFAULT_TERMINAL_TITLE_SPEED,
	formatTerminalTitleSpeed,
	normalizeTerminalTitlePreset,
	normalizeTerminalTitleSpeed,
	terminalTitlePresetLabel,
	type TerminalTitlePresetId,
} from "../../../terminal/title.ts";
import {
	DEFAULT_TOOL_DISPLAY_VARIANT,
	normalizeToolDisplayVariant,
	toolDisplayVariantLabel,
	type ToolDisplayVariant,
} from "../../../format/tool-display.ts";

export type ManagementSettings = {
	theme: string;
	/** Скорость анимаций: 0.60x baseline, допустимо 0.20–2.00. */
	animationSpeed: number;
	/** Пресет заголовка терминала (по умолчанию 2 — Claude Sparkle). */
	terminalTitlePreset: TerminalTitlePresetId;
	/** Скорость анимации заголовка терминала (по умолчанию 0.60x). */
	terminalTitleSpeed: number;
	autoCompaction: boolean;
	autoRetry: boolean;
	/** Скрывать thinking-блоки в ленте (Ctrl+T). */
	hideThinking: boolean;
	/** Автосворачивать thinking до одной строки. */
	collapseThinking: boolean;
	/** Показывать шапку (маскот, модель, cwd). */
	showHeader: boolean;
	/** Показывать однострочные tool-строки. */
	showTools: boolean;
	/** Не закрывать меню выбора после применения модели/сессии. */
	keepMenusOpen: boolean;
	/** Сворачивать длинные серии Thinking+тулзов в одну строку. */
	collapseLongTurns: boolean;
	/** `true` — обычный Esc отменяет генерацию; `false` — только Shift+Esc. */
	cancelWithEsc: boolean;
	/** Вариант отображения стримящихся tool call: 1..4. */
	toolDisplayVariant: ToolDisplayVariant;
};

export const DEFAULT_SETTINGS: ManagementSettings = {
	theme: "claude-dark",
	animationSpeed: DEFAULT_ANIMATION_SPEED,
	terminalTitlePreset: DEFAULT_TERMINAL_TITLE_PRESET,
	terminalTitleSpeed: DEFAULT_TERMINAL_TITLE_SPEED,
	autoCompaction: true,
	autoRetry: true,
	hideThinking: false,
	collapseThinking: true,
	showHeader: true,
	showTools: true,
	keepMenusOpen: false,
	collapseLongTurns: true,
	cancelWithEsc: false,
	toolDisplayVariant: DEFAULT_TOOL_DISPLAY_VARIANT,
};

export type SettingsStorage = {
	load(): Partial<ManagementSettings> | undefined;
	save(settings: ManagementSettings): void;
};

export type SettingsChange = Partial<ManagementSettings>;

/** Маленький стор с подпиской; без записи на диск, если не передан storage. */
export class SettingsStore {
	private value: ManagementSettings;
	private readonly listeners = new Set<(settings: ManagementSettings, changed: SettingsChange) => void>();
	private readonly storage?: SettingsStorage;

	constructor(initial: Partial<ManagementSettings> = {}, storage?: SettingsStorage) {
		let fromDisk: Partial<ManagementSettings> = {};
		try {
			fromDisk = storage?.load() ?? {};
		} catch {
			// битый файл настроек не должен ломать старт
		}
		this.storage = storage;
		this.value = { ...DEFAULT_SETTINGS, ...fromDisk, ...initial };
		this.value.animationSpeed = normalizeAnimationSpeed(this.value.animationSpeed);
		this.value.terminalTitlePreset = normalizeTerminalTitlePreset(this.value.terminalTitlePreset);
		this.value.terminalTitleSpeed = normalizeTerminalTitleSpeed(this.value.terminalTitleSpeed);
		this.value.toolDisplayVariant = normalizeToolDisplayVariant(this.value.toolDisplayVariant);
	}

	get current(): ManagementSettings {
		return this.value;
	}

	set(changed: SettingsChange): ManagementSettings {
		const next = { ...this.value, ...changed };
		const diff: SettingsChange = {};
		for (const key of Object.keys(changed) as Array<keyof ManagementSettings>) {
			if (next[key] !== this.value[key]) diff[key] = next[key] as never;
		}
		this.value = next;
		if (Object.keys(diff).length > 0) {
			try {
				this.storage?.save(next);
			} catch {
				// настройки уже применены в памяти
			}
			for (const listener of this.listeners) listener(next, diff);
		}
		return next;
	}

	toggle(key: BooleanSettingKey): ManagementSettings {
		return this.set({ [key]: !this.value[key] } as SettingsChange);
	}

	subscribe(listener: (settings: ManagementSettings, changed: SettingsChange) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
}

export type BooleanSettingKey = {
	[K in keyof ManagementSettings]: ManagementSettings[K] extends boolean ? K : never;
}[keyof ManagementSettings];

export const SETTING_ROWS: ReadonlyArray<{
	key: keyof ManagementSettings;
	label: string;
	hint: string;
	kind: "boolean" | "theme" | "speed" | "titlePreset" | "titleSpeed" | "toolDisplay";
}> = [
	{ key: "theme", label: "Theme", hint: "←/→ change theme", kind: "theme" },
	{ key: "animationSpeed", label: "Animation speed", hint: "←/→ change speed", kind: "speed" },
	{ key: "terminalTitlePreset", label: "Title preset", hint: "←/→ cycle 1–6 (default 2)", kind: "titlePreset" },
	{ key: "terminalTitleSpeed", label: "Title speed", hint: "←/→ cycle speed (default 0.60x)", kind: "titleSpeed" },
	{ key: "toolDisplayVariant", label: "Tool display", hint: "←/→ cycle streaming tool variants (default 2)", kind: "toolDisplay" },
	{ key: "autoCompaction", label: "Auto-compaction", hint: "set_auto_compaction", kind: "boolean" },
	{ key: "autoRetry", label: "Auto-retry", hint: "set_auto_retry", kind: "boolean" },
	{ key: "keepMenusOpen", label: "Keep menus open", hint: "stay open after choosing", kind: "boolean" },
	{ key: "collapseLongTurns", label: "Collapse long turns", hint: "Ctrl+H toggles, Ctrl+O expands all", kind: "boolean" },
	{ key: "cancelWithEsc", label: "Cancel generation with Esc", hint: "off: Shift+Esc cancels generation", kind: "boolean" },
];

/** Строки для SettingsModal. */
export function describeSettings(settings: ManagementSettings): SettingRow[] {
	return SETTING_ROWS.map((row) => {
		const value = settings[row.key];
		return {
			key: row.key,
			label: row.label,
			value:
				row.kind === "speed"
					? formatAnimationSpeed(Number(value))
					: row.kind === "titlePreset"
						? terminalTitlePresetLabel(value)
						: row.kind === "titleSpeed"
							? formatTerminalTitleSpeed(Number(value))
							: row.kind === "toolDisplay"
								? toolDisplayVariantLabel(normalizeToolDisplayVariant(value))
								: typeof value === "boolean"
									? value ? "on" : "off"
									: String(value),
			hint: row.hint,
		};
	});
}

/** Циклическая смена темы по списку. */
export function cycleTheme(settings: ManagementSettings, themes: readonly string[], direction = 1): string {
	if (themes.length === 0) return settings.theme;
	const index = themes.indexOf(settings.theme);
	if (index < 0) return themes[0]!;
	return themes[(index + direction + themes.length) % themes.length]!;
}
