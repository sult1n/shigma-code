import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
	applyMcpAndRestart,
	effectiveMcpServers,
	readMcpConfigFile,
	readMcpSnapshot,
	resolveMcpPaths,
	setMcpServerEnabled,
	type McpConfigFile,
	type ManagedRpcWorker,
} from "../services/mcp-manager.ts";
import { FakeTransport, autoRespond } from "./fakes.ts";

function layer(options: Partial<McpConfigFile> & { path: string; scope: "project" | "user"; source: "primary" | "compat" | "fallback" }): McpConfigFile {
	return {
		path: options.path,
		scope: options.scope,
		source: options.source,
		writable: options.writable ?? true,
		exists: true,
		servers: options.servers ?? {},
		enabledServers: options.enabledServers ?? [],
		disabledServers: options.disabledServers ?? [],
	};
}

function tempPaths() {
	const root = mkdtempSync(join(tmpdir(), "shigma-mcp-"));
	const paths = {
		user: join(root, "agent", "mcp.json"),
		userCompat: join(root, "agent", ".mcp.json"),
		project: join(root, "project", ".omp", "mcp.json"),
		projectCompat: join(root, "project", ".omp", ".mcp.json"),
		root: join(root, "project", "mcp.json"),
		rootDot: join(root, "project", ".mcp.json"),
	};
	return { root, paths };
}

test("mcp: denylist главнее allowlist и entry.enabled", () => {
	const layers = [
		layer({
			path: "/project/.omp/mcp.json",
			scope: "project",
			source: "primary",
			servers: { alpha: { enabled: true } },
		}),
		layer({
			path: "/agent/mcp.json",
			scope: "user",
			source: "primary",
			enabledServers: ["alpha"],
			disabledServers: ["alpha"],
		}),
	];
	const result = effectiveMcpServers(layers);
	assert.equal(result.servers[0]?.enabled, false);
	assert.equal(result.servers[0]?.reason, "user-disabled");
});

test("mcp: enabledServers включает запись с enabled:false", () => {
	const layers = [
		layer({
			path: "/project/.omp/mcp.json",
			scope: "project",
			source: "primary",
			servers: { forced: { enabled: false } },
		}),
		layer({
			path: "/agent/mcp.json",
			scope: "user",
			source: "primary",
			enabledServers: ["forced"],
		}),
	];
	const [server] = effectiveMcpServers(layers).servers;
	assert.equal(server?.enabled, true);
	assert.equal(server?.reason, "user-enabled");
});

test("mcp: первое определение побеждает, перекрытые помечаются", () => {
	const layers = [
		layer({ path: "/project/.omp/mcp.json", scope: "project", source: "primary", servers: { s: { command: "project" } } }),
		layer({ path: "/agent/mcp.json", scope: "user", source: "primary", servers: { s: { command: "user" } } }),
		layer({ path: "/project/mcp.json", scope: "project", source: "fallback", servers: { s: { command: "root" }, only: {} } }),
	];
	const result = effectiveMcpServers(layers);
	const s = result.servers.find((server) => server.name === "s")!;
	assert.equal(s.config.command, "project");
	assert.equal(s.sourcePath, "/project/.omp/mcp.json");
	assert.equal(s.shadowed, "/agent/mcp.json");
	assert.equal(result.servers.find((server) => server.name === "only")?.source, "fallback");
});

test("mcp: запись в primary-файл правит enabled и чистит user-списки", () => {
	const { root, paths } = tempPaths();
	try {
		mkdirSync(join(root, "project", ".omp"), { recursive: true });
		mkdirSync(join(root, "agent"), { recursive: true });
		writeFileSync(paths.project, JSON.stringify({ mcpServers: { alpha: { command: "a" } } }));
		writeFileSync(paths.user, JSON.stringify({ mcpServers: {}, enabledServers: ["alpha"], disabledServers: [] }), "utf8");
		const result = setMcpServerEnabled({ name: "alpha", enabled: false, paths });
		const written = JSON.parse(readFileSync(paths.project, "utf8")) as {
			mcpServers: { alpha: { enabled: boolean } };
			enabledServers?: string[];
		};
		assert.equal(written.mcpServers.alpha.enabled, false);
		assert.deepEqual(written.enabledServers ?? [], []);
		assert.equal(result.mode, "entry");
		assert.equal(result.snapshot.servers[0]?.enabled, false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("mcp: чужой fallback-источник → user allow/deny списки", () => {
	const { root, paths } = tempPaths();
	try {
		mkdirSync(join(root, "project"), { recursive: true });
		writeFileSync(paths.root, JSON.stringify({ mcpServers: { foreign: { command: "f" } } }));
		const disabled = setMcpServerEnabled({ name: "foreign", enabled: false, paths });
		assert.equal(disabled.mode, "user-list");
		assert.deepEqual(disabled.snapshot.disabledServers, ["foreign"]);
		assert.equal(disabled.snapshot.servers[0]?.enabled, false);

		const enabled = setMcpServerEnabled({ name: "foreign", enabled: true, paths });
		assert.deepEqual(enabled.snapshot.disabledServers, []);
		assert.deepEqual(enabled.snapshot.enabledServers, ["foreign"]);
		assert.equal(enabled.snapshot.servers[0]?.enabled, true);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("mcp: resolveMcpPaths учитывает профиль и PI_CODING_AGENT_DIR", () => {
	const a = resolveMcpPaths({ cwd: "/w", home: "/home/u", env: { OMP_PROFILE: "work" } as NodeJS.ProcessEnv });
	assert.equal(a.user, "/home/u/.omp/profiles/work/agent/mcp.json");
	assert.equal(a.project, "/w/.omp/mcp.json");
	const b = resolveMcpPaths({ cwd: "/w", home: "/home/u", env: { PI_CODING_AGENT_DIR: "/custom/agent" } as NodeJS.ProcessEnv });
	assert.equal(b.user, "/custom/agent/mcp.json");
});

test("mcp: applyMcpAndRestart гасит старый воркер и открывает ту же сессию", async () => {
	const { root, paths } = tempPaths();
	try {
		mkdirSync(join(root, "agent"), { recursive: true });
		writeFileSync(
			paths.user,
			JSON.stringify({
				mcpServers: { alpha: { command: "a" }, disabled: { command: "d", enabled: false } },
			}),
		);
		const oldTransport = new FakeTransport();
		autoRespond(oldTransport, { get_state: { sessionFile: "/sessions/project/a.jsonl" } });
		let stopped = 0;
		const oldWorker: ManagedRpcWorker = {
			transport: oldTransport,
			sessionFile: "/sessions/project/a.jsonl",
			async stop() {
				stopped += 1;
			},
		};
		const newTransport = new FakeTransport();
		autoRespond(newTransport, {
			open_session: { cancelled: false, resumed: true, sessionFile: "/sessions/project/a.jsonl" },
			get_state: { sessionFile: "/sessions/project/a.jsonl" },
		});
		const newWorker: ManagedRpcWorker = {
			transport: newTransport,
			sessionFile: "/sessions/project/a.jsonl",
			async stop() {},
		};
		let started = 0;
		const result = await applyMcpAndRestart({
			current: oldWorker,
			start: () => {
				started += 1;
				return newWorker;
			},
			paths,
			timeoutMs: 100,
			readyTimeoutMs: 500,
		});
		assert.equal(stopped, 1);
		assert.equal(started, 1);
		assert.equal(result.sessionFile, "/sessions/project/a.jsonl");
		assert.equal(result.sessionRestored, true);
		assert.equal(result.activeCount, 1);
		assert.equal(newTransport.last("open_session")?.sessionDir, "/sessions/project");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
