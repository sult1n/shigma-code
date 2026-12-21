import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
	encodeSessionCwd,
	encodeSessionCwdRaw,
	indexSessions,
	openSessionSafely,
	readSessionMessages,
	readSessionSummary,
	sameCwd,
	sessionDirForCwd,
	shouldRestartForCwd,
	splitModelRef,
} from "../services/session-store.ts";
import { RpcError } from "../types.ts";
import { RpcActions } from "../services/rpc-actions.ts";
import { FakeTransport, autoRespond } from "./fakes.ts";

function temp(prefix: string): string {
	return mkdtempSync(join(tmpdir(), `${prefix}-`));
}

function sessionLines(options: {
	id: string;
	cwd: string;
	title?: string;
	prompt?: string;
	model?: string;
	withSlot?: boolean;
}): string {
	const t = "2026-12-01T10:00:00.000Z";
	const lines: string[] = [];
	if (options.withSlot) {
		lines.push(
			JSON.stringify({
				type: "title",
				v: 1,
				title: options.title ?? "",
				updatedAt: t,
				pad: " ".repeat(Math.max(0, 180 - (options.title?.length ?? 0))),
			}),
		);
	}
	lines.push(JSON.stringify({ type: "session", version: 3, id: options.id, timestamp: t, cwd: options.cwd, ...(options.title && !options.withSlot ? { title: options.title } : {}) }));
	lines.push(JSON.stringify({ type: "model_change", id: "m1", parentId: null, timestamp: t, model: options.model ?? "p/m" }));
	lines.push(
		JSON.stringify({
			type: "message",
			id: "u1",
			parentId: "m1",
			timestamp: t,
			message: { role: "user", content: [{ type: "text", text: options.prompt ?? "привет" }], timestamp: 1 },
		}),
	);
	lines.push(
		JSON.stringify({
			type: "message",
			id: "a1",
			parentId: "u1",
			timestamp: t,
			message: { role: "assistant", content: [{ type: "text", text: "ответ" }], model: options.model ?? "p/m", timestamp: 2 },
		}),
	);
	return `${lines.join("\n")}\n`;
}

test("sessions: кодирование cwd по правилам omp", () => {
	assert.equal(encodeSessionCwd("/home/u/proj", "/home/u", "/tmp"), "-proj");
	assert.equal(encodeSessionCwd("/home/u/a/b", "/home/u", "/tmp"), "-a-b");
	assert.equal(encodeSessionCwd("/tmp/work/x", "/home/u", "/tmp"), "-tmp-work-x");
	assert.equal(encodeSessionCwd("/var/www", "/home/u", "/tmp"), "--var-www--");
});

test("sessions: индекс JSONL — title slot, legacy header, превью, модель, счётчик", () => {
	const root = temp("shigma-sessions");
	try {
		const cwd = "/home/u/project";
		const dir = sessionDirForCwd(cwd, root, "/home/u");
		mkdirSync(dir, { recursive: true });
		const first = join(dir, "2026-12-01T10-00-00-000Z_a.jsonl");
		const second = join(dir, "2026-12-01T11-00-00-000Z_b.jsonl");
		writeFileSync(first, sessionLines({ id: "a", cwd, title: "Из слота", prompt: "первый промпт", model: "p/m", withSlot: true }));
		writeFileSync(second, sessionLines({ id: "b", cwd, title: "Legacy title", prompt: "второй промпт", model: "x/y" }));

		const summary = readSessionSummary(first)!;
		assert.equal(summary.id, "a");
		assert.equal(summary.cwd, cwd);
		assert.equal(summary.title, "Из слота");
		assert.equal(summary.model, "p/m");
		assert.equal(summary.messageCount, 2);
		assert.equal(summary.preview, "первый промпт");
		assert.equal(summary.hasTitleSlot, true);

		const bucket = indexSessions({ sessionsRoot: root, all: true });
		assert.equal(bucket.length, 2);
		assert.deepEqual(bucket.map((item) => item.id).sort(), ["a", "b"]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("sessions: shouldRestartForCwd нормализует путь, хвостовой слэш и симлинк", () => {
	const root = temp("shigma-cwd");
	try {
		const real = join(root, "real-project");
		const link = join(root, "link-project");
		mkdirSync(real, { recursive: true });
		symlinkSync(real, link, "dir");
		assert.equal(sameCwd(real, link), true);
		assert.equal(shouldRestartForCwd(real, `${link}/`), false);
		assert.equal(shouldRestartForCwd(join(root, "a", "..", "real-project"), real), false);
		assert.equal(shouldRestartForCwd(real, join(root, "other")), true);
		assert.equal(shouldRestartForCwd(real, undefined), false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("sessions: splitModelRef", () => {
	assert.deepEqual(splitModelRef("anthropic/claude"), { provider: "anthropic", modelId: "claude" });
	assert.deepEqual(splitModelRef("openrouter/meta/llama"), { provider: "openrouter", modelId: "meta/llama" });
	assert.equal(splitModelRef("nomodel"), undefined);
});

function actionsFor(open: (command: Record<string, unknown>) => Promise<unknown>): Pick<RpcActions, "waitForReady" | "openSession" | "switchSession"> {
	return {
		waitForReady: async () => ({ type: "ready" }),
		openSession: (async (dir: string, provider?: string, modelId?: string) =>
			open({ type: "open_session", sessionDir: dir, provider, modelId })) as never,
		switchSession: (async (path: string, provider?: string, modelId?: string) =>
			open({ type: "switch_session", sessionPath: path, provider, modelId })) as never,
	};
}

test("sessions: openSessionSafely зовёт open_session после ready", async () => {
	const calls: Record<string, unknown>[] = [];
	const outcome = await openSessionSafely(
		{ sessionDir: "/sessions/x" },
		{
			actions: actionsFor(async (command) => {
				calls.push(command);
				return { cancelled: false, resumed: true, sessionFile: "/sessions/x/a.jsonl" };
			}),
		},
	);
	assert.equal(outcome.status, "opened");
	assert.equal(calls[0]?.type, "open_session");
	assert.equal(calls[0]?.sessionDir, "/sessions/x");
});

test("sessions: missing model → специальный статус и рабочий fallback", async () => {
	let attempts = 0;
	const outcome = await openSessionSafely(
		{ sessionFile: "/sessions/x/a.jsonl" },
		{
			actions: actionsFor(async (command) => {
				attempts += 1;
				if (attempts === 1) throw new RpcError("switch_session", "Could not restore model ghost/model");
				assert.equal(command.provider, "demo");
				assert.equal(command.modelId, "fallback");
				return { cancelled: false };
			}),
		},
	);
	assert.equal(outcome.status, "model_unavailable");
	if (outcome.status !== "model_unavailable") return;
	assert.equal(outcome.requestedModel, "ghost/model");
	const fallback = await outcome.chooseFallback("demo", "fallback");
	assert.equal(fallback.status, "opened");
	assert.equal(attempts, 2);
});

test("sessions: switch_session отменён расширением", async () => {
	const outcome = await openSessionSafely(
		{ sessionFile: "/sessions/x/a.jsonl" },
		{ actions: actionsFor(async () => ({ cancelled: true })) },
	);
	assert.equal(outcome.status, "cancelled");
});

test("sessions: RPC-клиент с fake-транспортом открывает open_session", async () => {
	const transport = new FakeTransport();
	autoRespond(transport, { open_session: { cancelled: false, resumed: true, sessionFile: "/s/a.jsonl" } });
	const actions = new RpcActions(transport);
	const outcome = await openSessionSafely({ sessionDir: "/s" }, { actions });
	assert.equal(outcome.status, "opened");
	assert.equal(transport.last("open_session")?.sessionDir, "/s");
	actions.dispose();
});

test("sessions: readSessionMessages читает длинную историю > 3 MiB", () => {
	const root = temp("history-large");
	try {
		const path = join(root, "large.jsonl");
		const long = "x".repeat(9_000);
		const lines: string[] = [];
		for (let index = 0; index < 350; index += 1) {
			lines.push(
				JSON.stringify({
					type: "message",
					id: `m-${index}`,
					timestamp: "2026-12-01T10:00:00.000Z",
					message: {
						role: index % 2 === 0 ? "user" : "assistant",
						content: [{ type: "text", text: `message ${index} ${long}` }],
					},
				}),
			);
		}
		lines.push("{broken json");
		writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
		assert.ok(statSync(path).size > 3 * 1024 * 1024);
		const history = readSessionMessages(path);
		assert.equal(history.total, 350);
		assert.equal(history.messages.length, 350);
		assert.equal((history.messages[0] as { role?: string }).role, "user");
		assert.equal((history.messages[349] as { role?: string }).role, "assistant");
		assert.ok(history.warnings.some((warning) => warning.includes("malformed")));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("indexSessions находит сессию из bucket симлинка, а не только realpath", () => {
	const root = temp("shigma-symlink");
	try {
		const real = join(root, "real-project");
		const link = join(root, "link-project");
		mkdirSync(real, { recursive: true });
		symlinkSync(real, link, "dir");
		const sessionsRoot = join(root, "sessions");
		// omp запущен из симлинка и пишет в «сырой» bucket.
		const rawBucket = join(sessionsRoot, encodeSessionCwdRaw(link));
		mkdirSync(rawBucket, { recursive: true });
		writeFileSync(
			join(rawBucket, "s1.jsonl"),
			sessionLines({ id: "s1", cwd: link, prompt: "symlinked session", model: "demo/model" }),
		);
		const found = indexSessions({ sessionsRoot, cwd: link });
		assert.equal(found.length, 1, "session from the symlink bucket must be visible");
		assert.equal(found[0]?.id, "s1");
		assert.equal(found[0]?.messageCount > 0, true);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
