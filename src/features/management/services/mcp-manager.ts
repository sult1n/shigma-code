/**
 * MCP-конфиги omp и перезапуск RPC-воркера.
 *
 * Правила omp (docs/mcp-config.md):
 * - project `.omp/mcp.json` → `.omp/.mcp.json` → user `<agent>/mcp.json` →
 *   `<agent>/.mcp.json` → root `mcp.json` → root `.mcp.json`;
 * - `disabledServers` — user-denylist, главнее всего;
 * - `enabledServers` — user-allowlist, включает запись с `enabled: false`;
 * - первое определение по имени побеждает, записи не мержатся.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { RpcTransport } from "../types.ts";
import { createRpcActions, type RpcActions } from "./rpc-actions.ts";
import { sessionDirForCwd } from "./session-store.ts";

export type McpScope = "project" | "user";
export type McpSource = "primary" | "compat" | "fallback";

export type McpConfigPaths = {
	user: string;
	userCompat: string;
	project: string;
	projectCompat: string;
	root: string;
	rootDot: string;
};

export type McpConfigFile = {
	path: string;
	scope: McpScope;
	source: McpSource;
	/** OMP имеет право писать в этот файл (`/mcp enable`). */
	writable: boolean;
	exists: boolean;
	servers: Record<string, Record<string, unknown>>;
	enabledServers: string[];
	disabledServers: string[];
	error?: string;
};

export type McpEffectiveServer = {
	name: string;
	config: Record<string, unknown>;
	enabled: boolean;
	status: "active" | "disabled";
	scope: McpScope;
	source: McpSource;
	sourcePath: string;
	/** Почему выключен/включён. */
	reason: "default" | "entry-disabled" | "user-disabled" | "user-enabled";
	/** Определение перекрыто более приоритетным файлом. */
	shadowed?: string;
};

export type McpSnapshot = {
	servers: McpEffectiveServer[];
	activeCount: number;
	disabledCount: number;
	/** user-списки, которые реально применены. */
	enabledServers: string[];
	disabledServers: string[];
	layers: McpConfigFile[];
	paths: McpConfigPaths;
	warnings: string[];
};

export type McpPathOptions = {
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	home?: string;
	profile?: string;
};

/** Пути MCP-конфигов с учётом профиля и `PI_CODING_AGENT_DIR`. */
export function resolveMcpPaths(options: McpPathOptions = {}): McpConfigPaths {
	const env = options.env ?? process.env;
	const home = options.home ?? homedir();
	const cwd = options.cwd ?? process.cwd();
	const profile = options.profile ?? env.OMP_PROFILE ?? env.PI_PROFILE;
	let agentDir: string;
	if (env.PI_CODING_AGENT_DIR) agentDir = env.PI_CODING_AGENT_DIR;
	else if (profile) agentDir = join(home, ".omp", "profiles", profile, "agent");
	else agentDir = join(home, ".omp", "agent");
	return {
		user: join(agentDir, "mcp.json"),
		userCompat: join(agentDir, ".mcp.json"),
		project: join(cwd, ".omp", "mcp.json"),
		projectCompat: join(cwd, ".omp", ".mcp.json"),
		root: join(cwd, "mcp.json"),
		rootDot: join(cwd, ".mcp.json"),
	};
}

function stringList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const out: string[] = [];
	for (const item of value) {
		if (typeof item === "string" && item.trim()) out.push(item.trim());
	}
	return [...new Set(out)];
}

/** Прочитать один mcp.json. Ошибки не фатальны — попадают в `error`. */
export function readMcpConfigFile(path: string, scope: McpScope, source: McpSource, writable: boolean): McpConfigFile {
	const base: McpConfigFile = {
		path,
		scope,
		source,
		writable,
		exists: existsSync(path),
		servers: {},
		enabledServers: [],
		disabledServers: [],
	};
	if (!base.exists) return base;
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		base.error = error instanceof Error ? error.message : String(error);
		return base;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		base.error = "корень mcp.json должен быть объектом";
		return base;
	}
	const record = parsed as Record<string, unknown>;
	const servers = record.mcpServers;
	if (servers && typeof servers === "object" && !Array.isArray(servers)) {
		for (const [name, value] of Object.entries(servers)) {
			if (value && typeof value === "object" && !Array.isArray(value)) {
				base.servers[name] = value as Record<string, unknown>;
			}
		}
	} else if (servers !== undefined) {
		base.error = "mcpServers должен быть объектом";
	}
	base.enabledServers = stringList(record.enabledServers);
	base.disabledServers = stringList(record.disabledServers);
	return base;
}

/** Слои в порядке приоритета omp. */
export function loadMcpLayers(paths: McpConfigPaths): McpConfigFile[] {
	return [
		readMcpConfigFile(paths.project, "project", "primary", true),
		readMcpConfigFile(paths.projectCompat, "project", "compat", true),
		readMcpConfigFile(paths.user, "user", "primary", true),
		readMcpConfigFile(paths.userCompat, "user", "compat", true),
		readMcpConfigFile(paths.root, "project", "fallback", false),
		readMcpConfigFile(paths.rootDot, "project", "fallback", false),
	];
}

/**
 * Применить правила allowlist/denylist к слоям.
 * Чистая функция — покрыта unit-тестами.
 */
export function effectiveMcpServers(layers: readonly McpConfigFile[]): {
	servers: McpEffectiveServer[];
	enabledServers: string[];
	disabledServers: string[];
	warnings: string[];
} {
	const warnings: string[] = [];
	for (const layer of layers) {
		if (layer.error) warnings.push(`${layer.path}: ${layer.error}`);
	}
	// Списки берём только из user primary (active profile), как omp.
	const userPrimary = layers.find((layer) => layer.scope === "user" && layer.source === "primary");
	const enabledServers = userPrimary?.enabledServers ?? [];
	const disabledServers = userPrimary?.disabledServers ?? [];
	const disabled = new Set(disabledServers);
	const enabled = new Set(enabledServers);

	const byName = new Map<string, { def: McpEffectiveServer; shadowed: string[] }>();
	for (const layer of layers) {
		for (const [name, config] of Object.entries(layer.servers)) {
			const existing = byName.get(name);
			if (existing) {
				existing.shadowed.push(layer.path);
				continue;
			}
			byName.set(name, {
				def: {
					name,
					config,
					enabled: true,
					status: "active",
					scope: layer.scope,
					source: layer.source,
					sourcePath: layer.path,
					reason: "default",
				},
				shadowed: [],
			});
		}
	}

	const servers: McpEffectiveServer[] = [];
	for (const { def, shadowed } of byName.values()) {
		if (disabled.has(def.name)) {
			def.enabled = false;
			def.status = "disabled";
			def.reason = "user-disabled";
		} else if (enabled.has(def.name)) {
			def.enabled = true;
			def.status = "active";
			def.reason = "user-enabled";
		} else if (def.config.enabled === false) {
			def.enabled = false;
			def.status = "disabled";
			def.reason = "entry-disabled";
		}
		if (shadowed.length > 0) def.shadowed = shadowed[0];
		servers.push(def);
	}
	servers.sort((a, b) => a.name.localeCompare(b.name));
	return { servers, enabledServers, disabledServers, warnings };
}

/** Полный снимок MCP для UI. */
export function readMcpSnapshot(paths: McpConfigPaths = resolveMcpPaths()): McpSnapshot {
	const layers = loadMcpLayers(paths);
	const applied = effectiveMcpServers(layers);
	const activeCount = applied.servers.filter((server) => server.enabled).length;
	return {
		servers: applied.servers,
		activeCount,
		disabledCount: applied.servers.length - activeCount,
		enabledServers: applied.enabledServers,
		disabledServers: applied.disabledServers,
		layers,
		paths,
		warnings: applied.warnings,
	};
}

// ── запись ──────────────────────────────────────────────────────────────────

function readJsonObject(path: string): Record<string, unknown> {
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8"));
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
	} catch {
		// создаём новый файл
	}
	return {};
}

/** Атомарная запись JSON: tmp + rename, чтобы не порвать конфиг при сбое. */
export function writeJsonAtomic(path: string, value: unknown): void {
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
	try {
		writeFileSync(tmp, `${JSON.stringify(value, null, "\t")}\n`, "utf8");
		renameSync(tmp, path);
	} catch (error) {
		try {
			unlinkSync(tmp);
		} catch {
			// tmp мог не создаться
		}
		throw error;
	}
}

function ensureServers(record: Record<string, unknown>): Record<string, Record<string, unknown>> {
	const raw = record.mcpServers;
	if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, Record<string, unknown>>;
	const created: Record<string, Record<string, unknown>> = {};
	record.mcpServers = created;
	return created;
}

function ensureStringArray(record: Record<string, unknown>, key: string): string[] {
	const raw = record[key];
	if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === "string");
	const created: string[] = [];
	record[key] = created;
	return created;
}

/** Убрать имя из user allow/deny списков, если файл существует и списки изменились. */
function removeUserListOverride(userPath: string, name: string): void {
	if (!existsSync(userPath)) return;
	const record = readJsonObject(userPath);
	const enabled = Array.isArray(record.enabledServers) ? (record.enabledServers as unknown[]) : [];
	const disabled = Array.isArray(record.disabledServers) ? (record.disabledServers as unknown[]) : [];
	const nextEnabled = enabled.filter((item) => item !== name);
	const nextDisabled = disabled.filter((item) => item !== name);
	if (nextEnabled.length === enabled.length && nextDisabled.length === disabled.length) return;
	record.enabledServers = nextEnabled;
	record.disabledServers = nextDisabled;
	writeJsonAtomic(userPath, record);
}

export type SetMcpEnabledOptions = {
	name: string;
	enabled: boolean;
	paths?: McpConfigPaths;
};

export type SetMcpEnabledResult = {
	snapshot: McpSnapshot;
	writtenTo: string;
	mode: "entry" | "user-list";
};

/**
 * Включить/выключить сервер так же, как `/mcp enable|disable`:
 * OMP-owned primary-файл → правим `enabled`; чужой источник → user-списки
 * (`enabledServers` / `disabledServers`) и чистим конфликтующий override.
 */export function setMcpServerEnabled(options: SetMcpEnabledOptions): SetMcpEnabledResult {
	const paths = options.paths ?? resolveMcpPaths();
	const before = readMcpSnapshot(paths);
	const target = before.servers.find((server) => server.name === options.name);
	if (!target) throw new Error(`MCP-сервер не найден: ${options.name}`);

	const owned = target.source === "primary" && target.sourcePath === (target.scope === "user" ? paths.user : paths.project);
	if (owned) {
		const record = readJsonObject(target.sourcePath);
		const servers = ensureServers(record);
		const config = servers[options.name];
		if (!config) throw new Error(`MCP-сервер не найден в ${target.sourcePath}: ${options.name}`);
		config.enabled = options.enabled;
		writeJsonAtomic(target.sourcePath, record);
		// Убираем устаревший user- override, иначе он перебьёт прямое значение.
		removeUserListOverride(paths.user, options.name);
		return { snapshot: readMcpSnapshot(paths), writtenTo: target.sourcePath, mode: "entry" };
	}

	// Чужой/fallback-источник: только user-списки.
	const userPath = paths.user;
	const record = readJsonObject(userPath);
	const enabledList = ensureStringArray(record, "enabledServers").filter((name) => name !== options.name);
	const disabledList = ensureStringArray(record, "disabledServers").filter((name) => name !== options.name);
	if (options.enabled) {
		enabledList.push(options.name);
		record.enabledServers = enabledList;
		record.disabledServers = disabledList;
	} else {
		disabledList.push(options.name);
		record.enabledServers = enabledList;
		record.disabledServers = disabledList;
	}
	if (record.mcpServers === undefined) record.mcpServers = {};
	if (typeof record.$schema !== "string") {
		record.$schema = "https://raw.githubusercontent.com/can1357/oh-my-pi/main/packages/coding-agent/src/config/mcp-schema.json";
	}
	writeJsonAtomic(userPath, record);
	return { snapshot: readMcpSnapshot(paths), writtenTo: userPath, mode: "user-list" };
}

// ── перезапуск воркера ──────────────────────────────────────────────────────

/** Абстракция RPC-воркера: процесс создаёт интеграция, не модуль. */
export type ManagedRpcWorker = {
	transport: RpcTransport;
	/** Резолвится после `ready`; иначе модуль сам ждёт `waitForReady`. */
	whenReady?: Promise<void>;
	sessionFile?: string;
	stop(timeoutMs?: number): Promise<void>;
};

export type McpRestartOptions = {
	paths?: McpConfigPaths;
	current: ManagedRpcWorker;
	start: () => Promise<ManagedRpcWorker> | ManagedRpcWorker;
	/** Явный sessionFile; иначе берём из `getState` старого воркера. */
	sessionFile?: string;
	/** cwd для `open_session`, если файла нет. */
	cwd?: string;
	timeoutMs?: number;
	readyTimeoutMs?: number;
	log?: (message: string) => void;
};

export type McpRestartResult = {
	snapshot: McpSnapshot;
	activeCount: number;
	worker: ManagedRpcWorker;
	actions: RpcActions;
	sessionFile?: string;
	sessionRestored: boolean;
	durationMs: number;
};

/**
 * Бесшовный рестарт: сохранить sessionFile, погасить старый воркер, поднять
 * новый, вернуть его на ту же сессию через `open_session` (с exact-fallback
 * `switch_session`, если в директории открылась не та сессия).
 */
export async function applyMcpAndRestart(options: McpRestartOptions): Promise<McpRestartResult> {
	const startedAt = Date.now();
	const paths = options.paths ?? resolveMcpPaths({ cwd: options.cwd });
	const timeoutMs = options.timeoutMs ?? 5_000;

	let sessionFile = options.sessionFile ?? options.current.sessionFile;
	if (!sessionFile) {
		const oldActions = createRpcActions(options.current.transport, { timeoutMs });
		try {
			await oldActions.waitForReady(options.readyTimeoutMs ?? 10_000);
			sessionFile = (await oldActions.getState()).sessionFile;
		} catch (error) {
			options.log?.(`не удалось прочитать sessionFile: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			oldActions.dispose();
		}
	}

	options.log?.("останавливаю RPC-воркер");
	await options.current.stop(timeoutMs);

	const worker = await options.start();
	const actions = createRpcActions(worker.transport, { timeoutMs: options.readyTimeoutMs ?? 20_000 });
	await (worker.whenReady ?? Promise.resolve());
	await actions.waitForReady(options.readyTimeoutMs ?? 20_000);

	let restored = false;
	if (sessionFile) {
		const dir = dirname(sessionFile);
		try {
			await actions.openSession(dir);
			const state = await actions.getState();
			restored = state.sessionFile === sessionFile;
			if (!restored) {
				// В директории могла оказаться более новая сессия — фиксируем нужную.
				await actions.switchSession(sessionFile);
				restored = true;
			}
		} catch (error) {
			options.log?.(`open_session не удался, пробую switch_session: ${error instanceof Error ? error.message : String(error)}`);
			await actions.switchSession(sessionFile);
			restored = true;
		}
	} else if (options.cwd) {
		await actions.openSession(sessionDirForCwd(options.cwd));
	}

	const snapshot = readMcpSnapshot(paths);
	options.log?.(`MCP: активно ${snapshot.activeCount} из ${snapshot.servers.length}`);
	return {
		snapshot,
		activeCount: snapshot.activeCount,
		worker,
		actions,
		sessionFile,
		sessionRestored: restored,
		durationMs: Date.now() - startedAt,
	};
}

/** Посчитать активные серверы (для инфобара). */
export function countActiveMcpServers(paths?: McpConfigPaths): number {
	return readMcpSnapshot(paths).activeCount;
}
