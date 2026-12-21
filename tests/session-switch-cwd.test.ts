import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sleep, startPty } from "./harness/pty.ts";
import { restartOnSameSession } from "../src/features/resilience/rpc-watchdog.ts";
import type { RpcFrame, RpcTransport, RpcWorker } from "../src/features/resilience/types.ts";
import { encodeSessionCwd, shouldRestartForCwd } from "../src/features/management/services/session-store.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));
const OMP = process.env.OMP_BIN ?? join(homedir(), ".local", "bin", "omp");

function fakeWorker(sessionFile: string | undefined) {
	const commands: Array<Record<string, unknown>> = [];
	const listeners = new Set<(frame: RpcFrame) => void>();
	let stopped = false;
	const emit = (frame: RpcFrame) => {
		for (const listener of listeners) listener(frame);
	};
	const transport: RpcTransport = {
		send(command) {
			commands.push(command as Record<string, unknown>);
			queueMicrotask(() => {
				if (command.type === "open_session") {
					emit({ type: "response", id: command.id, command: "open_session", success: true, data: { sessionFile: "/other/not-target.jsonl" } });
				} else if (command.type === "switch_session") {
					emit({ type: "response", id: command.id, command: "switch_session", success: true, data: {} });
				}
			});
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
	const worker: RpcWorker = {
		transport,
		sessionFile,
		whenReady: Promise.resolve(),
		async stop() {
			stopped = true;
		},
	};
	return { worker, commands, wasStopped: () => stopped };
}

test("shouldRestartForCwd: разные cwd требуют рестарта, одинаковые с симлинком — нет", () => {
	assert.equal(shouldRestartForCwd("/a/project", "/a/project/"), false);
	assert.equal(shouldRestartForCwd("/a/project", "/b/project"), true);
});

test("restartOnSameSession: пересоздаёт backend и шлёт open/switch_session с fallback-моделью", async () => {
	const old = fakeWorker("/old/session.jsonl");
	const next = fakeWorker(undefined);
	let started = 0;
	const report = await restartOnSameSession({
		current: old.worker,
		start: () => {
			started += 1;
			return next.worker;
		},
		sessionFile: "/target/proj/session.jsonl",
		provider: "demo",
		modelId: "fallback",
		log: undefined,
	});
	assert.equal(report.ok, true);
	assert.equal(report.sessionRestored, true);
	assert.equal(started, 1);
	assert.equal(old.wasStopped(), true);
	const open = next.commands.find((command) => command.type === "open_session");
	const sw = next.commands.find((command) => command.type === "switch_session");
	assert.equal(open?.sessionDir, dirname("/target/proj/session.jsonl"));
	assert.equal(open?.provider, "demo");
	assert.equal(open?.modelId, "fallback");
	assert.equal(sw?.sessionPath, "/target/proj/session.jsonl");
	assert.equal(sw?.provider, "demo");
	assert.equal(sw?.modelId, "fallback");
});

test("restartOnSameSession: restoreSession=false не шлёт open/switch_session", async () => {
	const old = fakeWorker(undefined);
	const next = fakeWorker(undefined);
	const report = await restartOnSameSession({
		current: old.worker,
		start: () => next.worker,
		restoreSession: false,
	});
	assert.equal(report.ok, true);
	assert.equal(report.sessionRestored, false);
	assert.deepEqual(next.commands, []);
});

function writeOmpSession(agent: string, cwd: string, id: string, at: string, prompt: string): string {
	const dir = join(agent, "sessions", encodeSessionCwd(cwd));
	mkdirSync(dir, { recursive: true });
	const path = join(dir, `2026-12-20T10-00-00-000Z_${id}.jsonl`);
	const lines = [
		JSON.stringify({ type: "session", version: 3, id, timestamp: at, cwd }),
		JSON.stringify({
			type: "model_change",
			id: "m1",
			parentId: null,
			timestamp: at,
			runtime: { version: "19.6.1" },
			model: "testprov/test-model",
			resolvedModelIsFallback: false,
		}),
		JSON.stringify({ type: "message", id: "u1", parentId: "m1", timestamp: at, message: { role: "user", content: [{ type: "text", text: prompt }], timestamp: 1 } }),
		JSON.stringify({
			type: "message",
			id: "a1",
			parentId: "u1",
			timestamp: at,
			message: { role: "assistant", content: [{ type: "text", text: `${prompt} reply` }], model: "testprov/test-model", timestamp: 2 },
		}),
	];
	writeFileSync(path, `${lines.join("\n")}\n`);
	return path;
}

test(
	"sessions PTY (real omp): switching to a session from another cwd restarts backend and loads it",
	{ timeout: 120_000, skip: !existsSync(OMP) && "omp not installed" },
	async () => {
		const root = mkdtempSync(join(tmpdir(), "shigma-omp-cross-"));
		const agent = join(root, "agent");
		mkdirSync(agent, { recursive: true });
		writeFileSync(join(agent, "config.yml"), "startup:\n  setupWizard: false\n");
		writeFileSync(
			join(agent, "models.yml"),
			`providers:
  testprov:
    name: testprov
    baseUrl: http://127.0.0.1:1/v1
    api: openai-completions
    apiKey: test-key
    models:
      - id: test-model
        name: test-model
        contextWindow: 128000
`,
		);
		const projA = join(root, "proj-a");
		const projB = join(root, "proj-b");
		mkdirSync(projA, { recursive: true });
		mkdirSync(projB, { recursive: true });
		writeOmpSession(agent, projA, "11111111-1111-4111-8111-111111111111", "2026-12-20T10:00:00.000Z", "Same cwd session");
		writeOmpSession(agent, projB, "22222222-2222-4222-8222-222222222222", "2026-12-20T12:00:00.000Z", "Cross cwd session");
		const app = startPty({
			cols: 120,
			rows: 36,
			cwd: CWD,
			args: ["--cwd", projA],
			delayScale: 0.1,
			mock: false,
			extraEnv: { PI_CODING_AGENT_DIR: agent },
		});
		try {
			await app.waitForText("MCP:", 30_000);
			await app.type("/sessions");
			await app.key("enter");
			await app.waitForText("Cross cwd session", 20_000);
			await app.key("enter");
			const screen = await app.waitFor(
				(lines) =>
					lines.some((line) => line.includes("Cross cwd session reply")) &&
					lines.some((line) => line.includes("MCP:") && line.includes(projB)),
				30_000,
			);
			const text = screen.join("\n");
			assert.ok(!text.includes("switch cancelled"), text);
			const info = screen.find((line) => line.includes("MCP:"));
			assert.ok(info?.includes(projB), text);

			// /new после cross-cwd должен создать сессию в новом cwd (proj-b).
			await app.key("escape");
			await app.type("/new");
			await app.key("enter");
			await app.waitForText("New session started", 20_000);
			const bucketB = join(agent, "sessions", encodeSessionCwd(projB));
			for (let attempt = 0; attempt < 50; attempt += 1) {
				const files = existsSync(bucketB) ? readdirSync(bucketB) : [];
				if (files.some((file) => !file.includes("22222222-2222-4222-8222-222222222222"))) break;
				if (attempt === 49) assert.fail(`no new session file in ${bucketB}`);
				await sleep(100);
			}
		} finally {
			await app.close();
			rmSync(root, { recursive: true, force: true });
		}
	},
);

test("sessions PTY cross-cwd: mock path still opens the session", { timeout: 90_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-cross-mock-"));
	writeFileSync(join(root, "placeholder"), "");
	const projB = join(root, "mock-other");
	mkdirSync(projB, { recursive: true });
	const dir = join(root, "sessions", encodeSessionCwd(CWD));
	mkdirSync(dir, { recursive: true });
	const t = "2026-12-02T12:00:00.000Z";
	writeFileSync(
		join(dir, "cross-mock.jsonl"),
		`${[
			JSON.stringify({ type: "session", version: 3, id: "cross-mock", timestamp: t, cwd: projB, title: "Cross mock session" }),
			JSON.stringify({ type: "message", id: "u1", timestamp: t, message: { role: "user", content: [{ type: "text", text: "Cross mock session" }] } }),
			JSON.stringify({ type: "message", id: "a1", timestamp: t, message: { role: "assistant", content: [{ type: "text", text: "Cross mock reply" }], model: "demo/demo-model" } }),
		].join("\n")}\n`,
	);
		const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1, extraEnv: { PI_CODING_AGENT_DIR: root } });
		try {
			await app.waitForText("MCP:", 20_000);
			await app.type("/sessions");
			await app.key("enter");
			await app.waitForText("Cross mock session", 20_000);
			await app.key("enter");
			const screen = await app.waitForText("Loaded session history", 20_000);
			assert.ok(screen.some((line) => line.includes("MCP:")) && screen.some((line) => line.includes(projB)), screen.join("\n"));
			assert.ok(!screen.join("\n").includes("switch cancelled"));
			assert.ok(!screen.join("\n").includes("cancelled by extension"));
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});
