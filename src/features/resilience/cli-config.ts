/**
 * CLI-флаги `shigma-code` и лёгкий персистентный конфиг.
 * Запись конфига никогда не роняет приложение: ошибка возвращается warning'ом
 * для `/logs`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
	DEFAULT_TERMINAL_TITLE_PRESET,
	DEFAULT_TERMINAL_TITLE_SPEED,
	normalizeTerminalTitlePreset,
	normalizeTerminalTitleSpeed,
	type TerminalTitlePresetId,
} from "../../terminal/title.ts";
import {
	DEFAULT_TOOL_DISPLAY_VARIANT,
	normalizeToolDisplayVariant,
	type ToolDisplayVariant,
} from "../../format/tool-display.ts";

export type CliOptions = {
	/** -c, --continue */
	continue: boolean;
	/** -r <id>, --resume <id> */
	resume?: string;
	/** -m <provider/model>, --model <...> */
	model?: string;
	/** -p <prompt>, --print <prompt> */
	print?: string;
	theme?: string;
	mock: boolean;
	configPath?: string;
	help: boolean;
	version: boolean;
	/** Позиционные аргументы (например, первый промпт). */
	positional: string[];
	errors: string[];
};

export const HELP_TEXT = [
	"shigma code — TUI over omp",
	"",
	"Usage: shigma [options] [prompt]   (alias: shigma-code)",
	"",
	"  -c, --continue            continue the latest session in this directory",
	"  -r, --resume <id>         open a session by id or path",
	"  -m, --model <provider/id> starting model",
	"  -p, --print <prompt>      one-shot prompt (print mode)",
	"      --theme <id>          color theme",
	"      --mock                deterministic mock backend",
	"      --config <path>       config.json path",
	"  -h, --help                show this help",
	"  -v, --version             print version",
].join("\n");

function valueOf(arg: string): { key: string; value?: string } {
	const eq = arg.indexOf("=");
	if (eq > 0) return { key: arg.slice(0, eq), value: arg.slice(eq + 1) };
	return { key: arg };
}

/** Разобрать argv (без node/script). */
export function parseCliArgs(argv: readonly string[]): CliOptions {
	const options: CliOptions = {
		continue: false,
		mock: false,
		help: false,
		version: false,
		positional: [],
		errors: [],
	};
	const takeValue = (index: number, flag: string, inline?: string): { value?: string; next: number } => {
		if (inline !== undefined) return { value: inline, next: index };
		const candidate = argv[index + 1];
		if (candidate === undefined || candidate.startsWith("-")) {
			options.errors.push(`${flag} requires a value`);
			return { next: index };
		}
		return { value: candidate, next: index + 1 };
	};

	for (let index = 0; index < argv.length; index += 1) {
		const raw = argv[index]!;
		const { key, value: inline } = valueOf(raw);
		switch (key) {
			case "-c":
			case "--continue":
				options.continue = true;
				break;
			case "-r":
			case "--resume": {
				const result = takeValue(index, key, inline);
				if (result.value !== undefined) options.resume = result.value;
				index = result.next;
				break;
			}
			case "-m":
			case "--model": {
				const result = takeValue(index, key, inline);
				if (result.value !== undefined) options.model = result.value;
				index = result.next;
				break;
			}
			case "-p":
			case "--print": {
				const result = takeValue(index, key, inline);
				if (result.value !== undefined) options.print = result.value;
				index = result.next;
				break;
			}
			case "--theme": {
				const result = takeValue(index, key, inline);
				if (result.value !== undefined) options.theme = result.value;
				index = result.next;
				break;
			}
			case "--config": {
				const result = takeValue(index, key, inline);
				if (result.value !== undefined) options.configPath = result.value;
				index = result.next;
				break;
			}
			case "--mock":
				options.mock = true;
				break;
			case "-h":
			case "--help":
				options.help = true;
				break;
			case "-v":
			case "--version":
				options.version = true;
				break;
			default:
				if (raw.startsWith("-")) options.errors.push(`unknown flag ${raw}`);
				else options.positional.push(raw);
		}
	}
	return options;
}

// ── конфиг ──────────────────────────────────────────────────────────────────

export type PermissionMode = "default" | "plan mode";

export type ShigmaConfig = {
	theme?: string;
	permissionMode?: PermissionMode;
	/** Скорость анимаций: 1.00x = 50ms тик, 0.60x ≈ 83ms. */
	animationSpeed: number;
	/** Пресет заголовка терминала: 1..6 или id из terminal/title.ts. */
	terminalTitlePreset: TerminalTitlePresetId;
	/** Скорость анимации заголовка терминала: 0.25x..2.00x, по умолчанию 0.60x. */
	terminalTitleSpeed: number;
	hideThinking: boolean;
	autoCollapseThinking: boolean;
	copyOnSelect: boolean;
	dockExpanded: boolean;
	keepMenusOpen: boolean;
	collapseLongTurns: boolean;
	/** `true` — обычный Esc отменяет генерацию; `false` — только Shift+Esc. */
	cancelWithEsc: boolean;
	/** Вариант отображения стримящихся tool call: 1..4 (по умолчанию 2). */
	toolDisplayVariant: ToolDisplayVariant;
};

export const DEFAULT_CONFIG: ShigmaConfig = {
	animationSpeed: 0.6,
	terminalTitlePreset: DEFAULT_TERMINAL_TITLE_PRESET,
	terminalTitleSpeed: DEFAULT_TERMINAL_TITLE_SPEED,
	hideThinking: false,
	autoCollapseThinking: true,
	copyOnSelect: false,
	dockExpanded: false,
	keepMenusOpen: false,
	collapseLongTurns: true,
	cancelWithEsc: false,
	toolDisplayVariant: DEFAULT_TOOL_DISPLAY_VARIANT,
};

export type ConfigIO = {
	readFile(path: string): string | undefined;
	writeFile(path: string, data: string): void;
	mkdir(path: string): void;
};

export const nodeConfigIO: ConfigIO = {
	readFile(path) {
		if (!existsSync(path)) return undefined;
		return readFileSync(path, "utf8");
	},
	writeFile(path, data) {
		writeFileSync(path, data, "utf8");
	},
	mkdir(path) {
		mkdirSync(path, { recursive: true });
	},
};

/** `$XDG_CONFIG_HOME/shigma-code/config.json` или `~/.config/shigma-code/config.json`. */
export function configPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
	const base = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() ? env.XDG_CONFIG_HOME : join(home, ".config");
	return join(base, "shigma-code", "config.json");
}

const PERMISSION_MODES = new Set(["default", "plan mode"]);

function sanitize(raw: unknown): Partial<ShigmaConfig> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const record = raw as Record<string, unknown>;
	const out: Partial<ShigmaConfig> = {};
	if (typeof record.theme === "string" && record.theme.trim()) out.theme = record.theme.trim();
	if (typeof record.permissionMode === "string" && PERMISSION_MODES.has(record.permissionMode)) {
		out.permissionMode = record.permissionMode as PermissionMode;
	}
	if (typeof record.animationSpeed === "number" && Number.isFinite(record.animationSpeed)) {
		const clamped = Math.max(0.2, Math.min(2, record.animationSpeed));
		out.animationSpeed = Number(clamped.toFixed(2));
	}
	if (typeof record.terminalTitlePreset === "string" || typeof record.terminalTitlePreset === "number") {
		out.terminalTitlePreset = normalizeTerminalTitlePreset(record.terminalTitlePreset);
	}
	if (typeof record.terminalTitleSpeed === "number" && Number.isFinite(record.terminalTitleSpeed)) {
		out.terminalTitleSpeed = normalizeTerminalTitleSpeed(record.terminalTitleSpeed);
	}
	for (const key of ["hideThinking", "autoCollapseThinking", "copyOnSelect", "dockExpanded", "keepMenusOpen", "collapseLongTurns", "cancelWithEsc"] as const) {
		if (typeof record[key] === "boolean") out[key] = record[key] as boolean;
	}
	if (record.toolDisplayVariant !== undefined) {
		out.toolDisplayVariant = normalizeToolDisplayVariant(record.toolDisplayVariant);
	}
	return out;
}

export type LoadConfigResult = { config: ShigmaConfig; path: string; warning?: string; exists: boolean };
export type SaveConfigResult = { ok: boolean; config: ShigmaConfig; path: string; warning?: string };

/** Загрузить конфиг; битый JSON → default + warning (не throw). */
export function loadConfig(path = configPath(), io: ConfigIO = nodeConfigIO): LoadConfigResult {
	let raw: string | undefined;
	try {
		raw = io.readFile(path);
	} catch (error) {
		return { config: { ...DEFAULT_CONFIG }, path, warning: `config read failed: ${message(error)}`, exists: false };
	}
	if (raw === undefined) return { config: { ...DEFAULT_CONFIG }, path, exists: false };
	try {
		const parsed = JSON.parse(raw) as unknown;
		return { config: { ...DEFAULT_CONFIG, ...sanitize(parsed) }, path, exists: true };
	} catch (error) {
		return { config: { ...DEFAULT_CONFIG }, path, warning: `config parse failed: ${message(error)}`, exists: true };
	}
}

/** Сохранить частичный патч; ошибка записи → warning, приложение живо. */
export function saveConfig(current: ShigmaConfig, patch: Partial<ShigmaConfig>, path = configPath(), io: ConfigIO = nodeConfigIO): SaveConfigResult {
	const config = { ...current, ...sanitize(patch) };
	try {
		io.mkdir(dirname(path));
		io.writeFile(path, `${JSON.stringify(config, null, "\t")}\n`);
		return { ok: true, config, path };
	} catch (error) {
		return {
			ok: false,
			config,
			path,
			warning: `config write failed (${path}): ${message(error)}`,
		};
	}
}

/** Удобный стор для App: in-memory всегда актуален, диск — best-effort. */
export class ConfigStore {
	readonly path: string;
	private value: ShigmaConfig;
	private readonly io: ConfigIO;
	readonly loadWarning?: string;

	constructor(options: { path?: string; io?: ConfigIO } = {}) {
		this.path = options.path ?? configPath();
		this.io = options.io ?? nodeConfigIO;
		const loaded = loadConfig(this.path, this.io);
		this.value = loaded.config;
		this.loadWarning = loaded.warning;
	}

	get config(): ShigmaConfig {
		return this.value;
	}

	set(patch: Partial<ShigmaConfig>): SaveConfigResult {
		const result = saveConfig(this.value, patch, this.path, this.io);
		this.value = result.config;
		return result;
	}
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
