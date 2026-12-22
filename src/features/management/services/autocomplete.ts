/**
 * Автокомплит композера: `/` — команды и скиллы omp, `@` — файлы рабочей
 * директории с учётом `.gitignore`, без `node_modules` и `.git`.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { PickerItem, SlashCommandInfo } from "../types.ts";
import { fuzzyRank, fuzzyScore } from "./fuzzy.ts";

// ── каталог команд ──────────────────────────────────────────────────────────

/** Встроенные команды omp, которые имеет смысл показывать в `/`. */
export const BUILTIN_COMMANDS: readonly SlashCommandInfo[] = [
	{ name: "model", source: "builtin", aliases: ["switch"], description: "select model and thinking level (Alt+P)" },
	{ name: "plan", source: "builtin", description: "toggle plan mode (agent plans before executing)" },
	{ name: "vibe", source: "builtin", description: "toggle vibe mode (use tools directly or delegate work to worker subagents)" },
	{ name: "precise", source: "builtin", description: "toggle precise mode (rigorous, verified answers)" },
	{ name: "loop", source: "builtin", description: "repeat a prompt until a count, duration, or condition" },
	{ name: "fresh", source: "builtin", description: "reset provider stream state without clearing the transcript" },
	{ name: "goal", source: "builtin", description: "toggle goal mode (persistent autonomous objective for this session)" },
	{ name: "guided-goal", source: "builtin", description: "Have the agent interview you in chat, then set up goal mode" },
	{ name: "btw", source: "builtin", description: "ask a side question, or browse this session's BTW history" },
	{ name: "sessions", source: "builtin", aliases: ["resume"], description: "list and switch sessions" },
	{ name: "tree", source: "builtin", description: "conversation branch tree" },
	{ name: "mcp", source: "builtin", description: "MCP servers: toggle and reconnect" },
	{ name: "agents", source: "builtin", aliases: ["subagents"], description: "live subagent hub (Alt+A)" },
	{ name: "settings", source: "builtin", description: "theme, compaction, thinking, display" },
	{ name: "new", source: "builtin", description: "new session" },
	{ name: "fork", source: "builtin", description: "fork current session" },
	{ name: "compact", source: "builtin", description: "compact context" },
	{ name: "clear", source: "builtin", description: "clear context in place" },
	{ name: "handoff", source: "builtin", description: "hand off to a new session" },
	{ name: "export", source: "builtin", description: "export session to HTML" },
	{ name: "name", source: "builtin", description: "rename session" },
	{ name: "theme", source: "builtin", description: "switch theme" },
	{ name: "title", source: "builtin", description: "terminal title preset and speed" },
	{ name: "image", source: "builtin", aliases: ["attach"], description: "attach image files to the next prompt" },
	{ name: "help", source: "builtin", description: "help" },
	{ name: "quit", source: "builtin", aliases: ["q", "exit"], description: "quit" },
];

export type CommandIndex = {
	commands: SlashCommandInfo[];
	/** Для пустого `/`: только канонические команды, без строк-алиасов. */
	primary: SlashCommandInfo[];
	/** Индекс для fuzzy: имя, алиасы и описание. */
	searchText(command: SlashCommandInfo): string;
};

function normalizeCommand(command: SlashCommandInfo): SlashCommandInfo {
	return { ...command, aliases: command.aliases ? [...new Set(command.aliases)] : undefined };
}

/** TUI-команды omp, которые в этом клиенте не исполняются. */
const DEAD_TUI_COMMANDS = new Set([
	// TUI-only/интерактивные команды, которых нет в RPC-каталоге omp 19.4.
	"app",
	"auth",
	"config",
	"editor",
	"login",
	"logout",
	"themes",
	"update",
	"upgrade",
]);

/** Порядок встроенных команд shigma-code при пустом query. */
const BUILTIN_ORDER = [
	"model",
	"image",
	"sessions",
	"goal",
	"guided-goal",
	"btw",
	"vibe",
	"precise",
	"loop",
	"fresh",
	"thinking",
	"mcp",
	"agents",
	"prompts",
	"tree",
	"theme",
	"settings",
	"logs",
	"clear",
	"copy",
	"find",
	"new",
	"quit",
] as const;

/** Алиасы встроенных команд: держим рядом с каноническим именем. */
const BUILTIN_ALIAS_TARGETS: Readonly<Record<string, string>> = {
	attach: "image",
	exit: "quit",
	models: "model",
	q: "quit",
	resume: "sessions",
	rewind: "prompts",
	subagents: "agents",
	switch: "model",
};

const BUILTIN_ORDER_INDEX = new Map<string, number>(
	BUILTIN_ORDER.map((name, index) => [name, index] as const),
);
const BUILTIN_CANONICAL_NAMES = new Set<string>([
	...BUILTIN_ORDER,
	...BUILTIN_COMMANDS.map((command) => command.name),
]);

function isBuiltinCommand(command: SlashCommandInfo): boolean {
	return (
		command.source === "builtin" ||
		BUILTIN_CANONICAL_NAMES.has(command.name) ||
		BUILTIN_ALIAS_TARGETS[command.name] !== undefined
	);
}

/**
 * Разложить команды для пустого `/`: сначала канонические builtins в заданном
 * порядке, затем остальные builtins, затем skill/mcp/file-команды по алфавиту.
 * Алиасы (в том числе отдельными записями каталога) идут сразу за canonical.
 */
function orderCommands(commands: readonly SlashCommandInfo[]): { commands: SlashCommandInfo[]; primary: SlashCommandInfo[] } {
	const aliasTargets = new Map<string, string>(Object.entries(BUILTIN_ALIAS_TARGETS));
	for (const command of commands) {
		for (const alias of command.aliases ?? []) {
			if (alias === command.name || BUILTIN_CANONICAL_NAMES.has(alias)) continue;
			if (!aliasTargets.has(alias)) aliasTargets.set(alias, command.name);
		}
	}

	const groups = new Map<string, SlashCommandInfo[]>();
	for (const command of commands) {
		const key = aliasTargets.get(command.name) ?? command.name;
		const group = groups.get(key);
		if (group) group.push(command);
		else groups.set(key, [command]);
	}

	const ordered = [...groups.entries()].sort(([keyA, groupA], [keyB, groupB]) => {
		const builtinA = groupA.some(isBuiltinCommand);
		const builtinB = groupB.some(isBuiltinCommand);
		if (builtinA !== builtinB) return builtinA ? -1 : 1;
		if (builtinA) {
			const rankA = BUILTIN_ORDER_INDEX.get(keyA);
			const rankB = BUILTIN_ORDER_INDEX.get(keyB);
			if (rankA !== rankB) {
				if (rankA === undefined) return 1;
				if (rankB === undefined) return -1;
				return rankA - rankB;
			}
		}
		return keyA.localeCompare(keyB);
	});

	const result: SlashCommandInfo[] = [];
	const primary: SlashCommandInfo[] = [];
	for (const [key, group] of ordered) {
		group.sort((a, b) => {
			if (a.name === key) return -1;
			if (b.name === key) return 1;
			return a.name.localeCompare(b.name);
		});
		// В пустом `/` показываем одну строку на группу: `/model` + его
		// алиасы `/models`/`/switch` не должны занимать три места. В макете
		// видимая точка входа — `/models`.
		const preferred = key === "model" ? "models" : key;
		const representative = group.find((command) => command.name === preferred) ?? group.find((command) => command.name === key) ?? group[0];
		if (representative) primary.push(representative);
		result.push(...group);
	}
	// `/models` — главная видимая точка входа в каталог, ставим её первой.
	for (const list of [result, primary]) {
		const modelsIndex = list.findIndex((command) => command.name === "models");
		if (modelsIndex > 0) {
			const [models] = list.splice(modelsIndex, 1);
			if (models) list.unshift(models);
		}
	}
	return { commands: result, primary };
}

/** Слить встроенные и серверный каталог; серверные записи побеждают по имени. */
export function buildCommandIndex(catalog: readonly SlashCommandInfo[] = []): CommandIndex {
	const byName = new Map<string, SlashCommandInfo>();
	for (const command of BUILTIN_COMMANDS) byName.set(command.name, normalizeCommand(command));
	for (const command of catalog) {
		const name = command.name.replace(/^\//, "").replace(/:$/, "");
		if (!name || DEAD_TUI_COMMANDS.has(name)) continue;
		byName.set(name, normalizeCommand({ ...command, name }));
	}
	const ordered = orderCommands([...byName.values()]);
	return {
		commands: ordered.commands,
		primary: ordered.primary,
		searchText(command) {
			return [command.name, ...(command.aliases ?? []), command.description ?? "", command.source].filter(Boolean).join(" ");
		},
	};
}

/** Поиск команд по query без ведущего `/`; без limit возвращает все совпадения. */
export function searchCommands(index: CommandIndex, query: string, limit?: number): SlashCommandInfo[] {
	const clean = query.replace(/^\//, "");
	if (!clean.trim()) {
		return limit === undefined ? index.primary : index.primary.slice(0, limit);
	}
	const exact = clean.toLowerCase();
	const ranked = fuzzyRank(index.commands, clean, (command) => index.searchText(command));
	// Точное имя/алиас всегда выше более длинного fuzzy-совпадения: иначе
	// динамическая /modelpreset обгоняет каноническую /model по описанию.
	ranked.sort((a, b) => {
		const aExact = a.item.name.toLowerCase() === exact || (a.item.aliases ?? []).some((alias) => alias.toLowerCase() === exact);
		const bExact = b.item.name.toLowerCase() === exact || (b.item.aliases ?? []).some((alias) => alias.toLowerCase() === exact);
		if (aExact !== bExact) return aExact ? -1 : 1;
		return b.score - a.score;
	});
	const items = ranked.map((result) => result.item);
	return limit === undefined ? items : items.slice(0, limit);
}

/** Пункты popup для `/`; без limit список не обрезается и счётчик показывает реальное число. */
export function commandItems(index: CommandIndex, query: string, limit?: number): PickerItem[] {
	return searchCommands(index, query, limit).map((command) => ({
		id: `cmd:${command.name}`,
		title: `/${command.name}`,
		description: command.description,
		badge: command.source,
		payload: command,
	}));
}

// ── файлы ───────────────────────────────────────────────────────────────────

export type FileEntry = {
	/** Абсолютный путь. */
	path: string;
	/** Относительно cwd, всегда через `/`. */
	relative: string;
	name: string;
	isDir: boolean;
};

type IgnoreRule = {
	base: string;
	negated: boolean;
	dirOnly: boolean;
	anchored: boolean;
	regex: RegExp;
	segmentOnly: boolean;
};

const DEFAULT_IGNORES = new Set([".git", "node_modules", ".pnpm-store", ".DS_Store"]);

function globToRegex(pattern: string): string {
	let out = "";
	for (let i = 0; i < pattern.length; i += 1) {
		const char = pattern[i]!;
		if (char === "*") {
			if (pattern[i + 1] === "*") {
				const afterSlash = pattern[i + 2] === "/";
				out += afterSlash ? "(?:.*/)?" : ".*";
				i += afterSlash ? 2 : 1;
			} else {
				out += "[^/]*";
			}
		} else if (char === "?") out += "[^/]";
		else if ("\\^$+.()|{}[]".includes(char)) out += `\\${char}`;
		else out += char;
	}
	return out;
}

function parseGitignore(content: string, base: string): IgnoreRule[] {
	const rules: IgnoreRule[] = [];
	for (const raw of content.split(/\r?\n/)) {
		let line = raw.trim();
		if (!line || line.startsWith("#")) continue;
		const negated = line.startsWith("!");
		if (negated) line = line.slice(1);
		if (!line) continue;
		const dirOnly = line.endsWith("/");
		if (dirOnly) line = line.slice(0, -1);
		const anchored = line.startsWith("/");
		if (anchored) line = line.slice(1);
		const segmentOnly = !line.includes("/");
		rules.push({
			base,
			negated,
			dirOnly,
			anchored,
			segmentOnly,
			regex: new RegExp(`^${globToRegex(line)}$`),
		});
	}
	return rules;
}

function matchesRule(rule: IgnoreRule, path: string, isDir: boolean): boolean {
	if (rule.dirOnly && !isDir) return false;
	const rel = rule.base ? path.slice(rule.base.length + 1) : path;
	if (!rel) return false;
	if (rule.segmentOnly) {
		const segments = rel.split("/");
		return segments.some((segment) => rule.regex.test(segment));
	}
	if (rule.anchored) return rule.regex.test(rel);
	return rule.regex.test(rel) || rule.regex.test(rel.slice(rel.lastIndexOf("/") + 1));
}

/** true, если относительный путь игнорируется (правила применяются по порядку). */
export function isIgnored(relativePath: string, isDir: boolean, rules: readonly IgnoreRule[]): boolean {
	const path = relativePath.replace(/\\/g, "/");
	let ignored = false;
	for (const rule of rules) {
		if (matchesRule(rule, path, isDir)) ignored = !rule.negated;
	}
	return ignored;
}

export type FileIndexOptions = {
	cwd: string;
	maxFiles?: number;
	maxDepth?: number;
	/** Дополнительные имена, которые не обходим. */
	extraIgnores?: readonly string[];
};

/** Построить индекс файлов синхронно. Симлинки не разворачиваем — защита от циклов. */
export function buildFileIndex(options: FileIndexOptions): FileEntry[] {
	const cwd = options.cwd;
	const maxFiles = options.maxFiles ?? 4000;
	const maxDepth = options.maxDepth ?? 12;
	const extra = new Set([...DEFAULT_IGNORES, ...(options.extraIgnores ?? [])]);
	const files: FileEntry[] = [];
	const rules: IgnoreRule[] = [];

	const loadGitignore = (dir: string, relBase: string) => {
		const path = join(dir, ".gitignore");
		if (!existsSync(path)) return;
		try {
			rules.push(...parseGitignore(readFileSync(path, "utf8"), relBase));
		} catch {
			// нечитаемый .gitignore пропускаем
		}
	};

	const walk = (dir: string, relBase: string, depth: number) => {
		if (files.length >= maxFiles || depth > maxDepth) return;
		loadGitignore(dir, relBase);
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
			const isDir = entry.isDirectory();
			if (extra.has(entry.name)) continue;
			if (isIgnored(rel, isDir, rules)) continue;
			const full = join(dir, entry.name);
			let stat;
			try {
				stat = statSync(full);
			} catch {
				continue;
			}
			if (stat.isSymbolicLink()) continue;
			if (entry.isDirectory()) {
				walk(full, rel, depth + 1);
			} else if (entry.isFile()) {
				files.push({ path: full, relative: rel, name: entry.name, isDir: false });
				if (files.length >= maxFiles) return;
			}
		}
	};
	walk(cwd, "", 0);
	return files;
}

export type FileSearchResult = { entry: FileEntry; score: number };

/** Поиск файлов: при пустом query — файлы в стабильном порядке; без limit — все. */
export function searchFiles(files: readonly FileEntry[], query: string, limit?: number): FileSearchResult[] {
	const clean = query.trim();
	if (!clean) {
		const sorted = [...files]
			.sort((a, b) => {
				const depthA = a.relative.split("/").length;
				const depthB = b.relative.split("/").length;
				if (depthA !== depthB) return depthA - depthB;
				return a.relative.localeCompare(b.relative);
			})
			.map((entry) => ({ entry, score: 0 }));
		return limit === undefined ? sorted : sorted.slice(0, limit);
	}
	const scored: FileSearchResult[] = [];
	for (const entry of files) {
		const nameScore = fuzzyScore(clean, entry.name);
		const pathScore = fuzzyScore(clean, entry.relative);
		const score = Math.max(nameScore === null ? -Infinity : nameScore + 30, pathScore === null ? -Infinity : pathScore);
		if (!Number.isFinite(score)) continue;
		scored.push({ entry, score });
	}
	scored.sort((a, b) => b.score - a.score || a.entry.relative.length - b.entry.relative.length);
	return limit === undefined ? scored : scored.slice(0, limit);
}

/** Пункты popup для `@`; без limit список не обрезается. */
export function fileItems(files: readonly FileEntry[], query: string, limit?: number): PickerItem[] {
	return searchFiles(files, query, limit).map(({ entry }) => ({
		id: `file:${entry.relative}`,
		title: entry.relative,
		description: entry.isDir ? "directory" : undefined,
		badge: entry.name,
		payload: entry,
	}));
}

// ── триггеры ────────────────────────────────────────────────────────────────

export type AutocompleteTrigger = {
	kind: "slash" | "mention";
	/** Текст после `/` или `@`, без пробелов. */
	query: string;
	/** Индекс символа-триггера. */
	start: number;
	/** Курсор (конец токена). */
	end: number;
};

/** Определить, открыт ли автокомплит в позиции курсора. */
export function detectTrigger(text: string, cursor = text.length): AutocompleteTrigger | null {
	const safeCursor = Math.max(0, Math.min(cursor, text.length));
	const before = text.slice(0, safeCursor);
	const match = /(^|[\s([{'"`])([/@])([^\s]*)$/.exec(before);
	if (!match) return null;
	const marker = match[2]!;
	const query = match[3] ?? "";
	const start = safeCursor - query.length - 1;
	if (marker === "/" && start !== 0) {
		// Слэш внутри пути (`@src/feat`) — не команда: оставляем активным mention.
		const at = before.lastIndexOf("@");
		if (at >= 0 && !/\s/.test(before.slice(at + 1))) {
			return { kind: "mention", query: before.slice(at + 1), start: at, end: safeCursor };
		}
		return null;
	}
	return { kind: marker === "/" ? "slash" : "mention", query, start, end: safeCursor };
}

/** Заменить триггер выбранным значением и поставить курсор после пробела. */
export function applyCompletion(
	text: string,
	trigger: AutocompleteTrigger,
	value: string,
): { text: string; cursor: number } {
	const prefix = text.slice(0, trigger.start);
	const suffix = text.slice(trigger.end);
	const inserted = `${trigger.kind === "slash" ? "/" : "@"}${value}`;
	const next = `${prefix}${inserted} ${suffix}`;
	return { text: next, cursor: prefix.length + inserted.length + 1 };
}

// ── контроллер popup ────────────────────────────────────────────────────────

export type AutocompleteState = {
	trigger: AutocompleteTrigger;
	items: PickerItem[];
	selectedIndex: number;
};

export type AutocompleteWindow = {
	/** Абсолютный индекс первого видимого пункта. */
	start: number;
	/** Абсолютный индекс за последним видимым пунктом (не включается). */
	end: number;
	/** Выбранный индекс, зажатый в границы списка. */
	selected: number;
};

/**
 * Скользящее окно для popup: выбранный пункт всегда виден, а список
 * прокручивается только когда выделение выходит за пределы `maxVisible`.
 */
export function autocompleteWindow(total: number, selectedIndex: number, maxVisible: number): AutocompleteWindow {
	const count = Math.max(0, Math.floor(total));
	const limit = Math.max(1, Math.floor(maxVisible));
	if (count === 0) return { start: 0, end: 0, selected: 0 };
	const selected = Math.max(0, Math.min(Math.floor(selectedIndex), count - 1));
	const start = Math.max(0, Math.min(selected - limit + 1, count - limit));
	const end = Math.min(count, start + limit);
	return { start, end, selected };
}

export type AutocompleteOptions = {
	catalog?: readonly SlashCommandInfo[];
	/** Уже построенный индекс файлов (может быть ленивым). */
	files?: readonly FileEntry[];
	cwd?: string;
	limit?: number;
};

/** Состояние popup: обновляется на каждое изменение текста. */
export class AutocompleteController {
	private index: CommandIndex;
	private fileList: readonly FileEntry[];
	private cwd?: string;
	/** Явный лимит для popup; по умолчанию не обрезаем — счётчик должен быть точным. */
	private readonly limit?: number;
	private trigger: AutocompleteTrigger | null = null;
	private items: PickerItem[] = [];
	private selected = 0;

	constructor(options: AutocompleteOptions = {}) {
		this.index = buildCommandIndex(options.catalog ?? []);
		this.fileList = options.files ?? [];
		this.cwd = options.cwd;
		this.limit = options.limit;
	}

	/** Добавить/заменить каталог команд (из `available_commands_update`). */
	setCatalog(catalog: readonly SlashCommandInfo[]): void {
		const current = this.trigger;
		this.index = buildCommandIndex(catalog);
		if (current) this.recompute(current);
	}

	setFiles(files: readonly FileEntry[]): void {
		this.fileList = files;
		if (this.trigger) this.recompute(this.trigger);
	}

	/** Индекс файлов лениво строится из cwd. */
	ensureFiles(cwd = this.cwd ?? process.cwd()): void {
		if (this.fileList.length > 0) return;
		this.fileList = buildFileIndex({ cwd });
	}

	/** Сменить cwd: сбросить индекс файлов и пересчитать открытый `@`-триггер. */
	setCwd(cwd: string): void {
		this.cwd = cwd;
		this.fileList = [];
		const current = this.trigger;
		if (current?.kind === "mention") {
			this.fileList = buildFileIndex({ cwd });
			this.recompute(current);
		}
	}

	/** Триггер в позиции курсора (без учёта списка). */
	detect(text: string, cursor = text.length): AutocompleteTrigger | null {
		return detectTrigger(text, cursor);
	}

	get state(): AutocompleteState | null {
		if (!this.trigger || this.items.length === 0) return null;
		return { trigger: this.trigger, items: this.items, selectedIndex: this.selected };
	}

	update(text: string, cursor = text.length): AutocompleteState | null {
		const trigger = detectTrigger(text, cursor);
		if (!trigger) {
			this.trigger = null;
			this.items = [];
			this.selected = 0;
			return null;
		}
		this.recompute(trigger);
		return this.state;
	}

	/** Выбрать пункт по id (клик мышью). */
	selectById(id: string): boolean {
		const index = this.items.findIndex((item) => item.id === id);
		if (index < 0) return false;
		this.selected = index;
		return true;
	}

	move(delta: number): AutocompleteState | null {
		if (this.items.length === 0) return null;
		this.selected = (this.selected + delta + this.items.length) % this.items.length;
		return this.state;
	}

	/** Принять выбранный пункт. Возвращает новый текст или null. */
	accept(text: string): { text: string; cursor: number } | null {
		const trigger = this.trigger;
		const item = this.items[this.selected];
		if (!trigger || !item) return null;
		const payload = item.payload as { isDir?: boolean } | undefined;
		const base = trigger.kind === "slash" ? item.title.replace(/^\//, "") : item.title;
		// Каталог: сохраняем хвостовой слэш, чтобы можно было продолжать путь.
		const value = payload?.isDir && !base.endsWith("/") ? `${base}/` : base;
		return applyCompletion(text, trigger, value);
	}

	close(): void {
		this.trigger = null;
		this.items = [];
		this.selected = 0;
	}

	private recompute(trigger: AutocompleteTrigger): void {
		this.trigger = trigger;
		this.items = trigger.kind === "slash" ? commandItems(this.index, trigger.query, this.limit) : fileItems(this.fileList, trigger.query, this.limit);
		this.selected = Math.min(this.selected, Math.max(0, this.items.length - 1));
	}
}
