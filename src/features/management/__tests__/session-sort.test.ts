import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatSessionRow, indexSessions, readSessionSummary } from "../services/session-store.ts";

function writeSession(root: string, id: string, promptAt: string | undefined, created: string, title: string, mtime: number): void {
	const bucket = join(root, "sessions", "--app--");
	mkdirSync(bucket, { recursive: true });
	const lines = [JSON.stringify({ type: "session", id, cwd: "/app", timestamp: created })];
	if (promptAt) {
		lines.push(
			JSON.stringify({
				type: "message",
				timestamp: promptAt,
				message: { role: "user", content: [{ type: "text", text: title }] },
			}),
		);
	} else {
		lines.push(
			JSON.stringify({
				type: "message",
				timestamp: created,
				message: { role: "assistant", content: [{ type: "text", text: "assistant only" }] },
			}),
		);
	}
	const path = join(bucket, `${id}.jsonl`);
	writeFileSync(path, `${lines.join("\n")}\n`);
	utimesSync(path, new Date(mtime), new Date(mtime));
}

test("sessions: sort by last user prompt, not file mtime or last opened", () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-sessions-"));
	try {
		writeSession(root, "old-prompt", "2026-12-01T10:00:00.000Z", "2026-11-01T10:00:00.000Z", "Old prompt", Date.now());
		writeSession(root, "new-prompt", "2026-12-02T12:00:00.000Z", "2026-11-02T10:00:00.000Z", "New prompt", Date.now() - 60_000);
		writeSession(root, "empty-newer", undefined, "2026-12-02T13:00:00.000Z", "(empty)", Date.now());
		writeSession(root, "empty-older", undefined, "2026-11-01T09:00:00.000Z", "(empty older)", Date.now());

		const sorted = indexSessions({ sessionsRoot: join(root, "sessions"), cwd: "/app" });
		assert.deepEqual(
			sorted.map((item) => item.id),
			["new-prompt", "old-prompt", "empty-newer", "empty-older"],
		);
		assert.equal(sorted[0]!.lastUserPromptAt, Date.parse("2026-12-02T12:00:00.000Z"));
		assert.equal(sorted[2]!.lastUserPromptAt, undefined);
		sorted[0]!.model = "deepseek/deepseek-v4.1-flash-1214-free";
		const row = formatSessionRow(sorted[0]!);
		assert.doesNotMatch(row.description, /deepseek/, "model is intentionally omitted from session rows");
		assert.match(row.description, /2026-12-02/);
		assert.match(row.description, /msgs/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("sessions: последний промпт большого файла читается из хвоста", () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-sessions-tail-"));
	try {
		const bucket = join(root, "sessions", "--app--");
		mkdirSync(bucket, { recursive: true });
		const path = join(bucket, "large.jsonl");
		const lines = [
			JSON.stringify({ type: "session", id: "large", cwd: "/app", timestamp: "2026-12-01T10:00:00.000Z" }),
			JSON.stringify({
				type: "message",
				timestamp: "2026-12-01T10:00:01.000Z",
				message: { role: "user", content: [{ type: "text", text: "old prompt" }] },
			}),
			JSON.stringify({
				type: "message",
				timestamp: "2026-12-01T10:00:02.000Z",
				message: { role: "assistant", content: [{ type: "text", text: "x".repeat(4096) }] },
			}),
			JSON.stringify({
				type: "message",
				timestamp: "2026-12-02T12:00:00.000Z",
				message: { role: "user", content: [{ type: "text", text: "latest prompt" }] },
			}),
		];
		writeFileSync(path, `${lines.join("\n")}\n`);
		const summary = readSessionSummary(path, 512);
		assert.ok(summary);
		assert.equal(summary!.lastUserPromptAt, Date.parse("2026-12-02T12:00:00.000Z"));
		assert.match(formatSessionRow(summary!).description, /2026-12-02/, "row shows last prompt time");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("sessions: субагентские (task) сессии скрываются из списка", () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-sessions-subagents-"));
	const bucket = join(root, "sessions", "--app--");
	mkdirSync(bucket, { recursive: true });
	const write = (file: string, id: string, header: Record<string, unknown>): void => {
		const lines = [
			JSON.stringify({ type: "session", id, cwd: "/app", timestamp: "2026-12-01T10:00:00.000Z", ...header }),
			JSON.stringify({
				type: "message",
				timestamp: "2026-12-01T10:01:00.000Z",
				message: { role: "user", content: [{ type: "text", text: id }] },
			}),
		];
		writeFileSync(join(bucket, file), `${lines.join("\n")}\n`);
	};
	try {
		write("root.jsonl", "root", {});
		write("fork.jsonl", "fork", { parentSession: "root", forkTrigger: "fork" });
		write("agent.jsonl", "agent", { parentSession: "root", forkTrigger: "task" });
		const sessions = indexSessions({ sessionsRoot: join(root, "sessions"), cwd: "/app" });
		assert.deepEqual(sessions.map((item) => item.id).sort(), ["fork", "root"]);
		assert.equal(sessions.find((item) => item.id === "fork")?.forkTrigger, "fork");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("sessions: continuation-копии одной сессии схлопываются в одну строку", () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-sessions-cont-"));
	const bucket = join(root, "sessions", "--app--");
	mkdirSync(bucket, { recursive: true });
	const write = (
		file: string,
		id: string,
		created: string,
		prompts: Array<[string, string]>,
		header: Record<string, unknown> = {},
	): string => {
		const lines = [JSON.stringify({ type: "session", id, cwd: "/app", timestamp: created, ...header })];
		for (const [at, text] of prompts) {
			lines.push(
				JSON.stringify({
					type: "message",
					timestamp: at,
					message: { role: "user", content: [{ type: "text", text }] },
				}),
			);
			lines.push(
				JSON.stringify({
					type: "message",
					timestamp: at,
					message: { role: "assistant", content: [{ type: "text", text: `reply ${text}` }] },
				}),
			);
		}
		const path = join(bucket, file);
		writeFileSync(path, `${lines.join("\n")}\n`);
		return path;
	};
	try {
		const rootPath = write("root.jsonl", "root-id", "2026-12-01T10:00:00.000Z", [["2026-12-01T12:00:00.000Z", "latest"]]);
		write("stale.jsonl", "stale-id", "2026-12-01T11:00:00.000Z", [["2026-12-01T10:00:00.000Z", "old"]], {
			continuationOf: "root-id",
		});
		write("newer.jsonl", "newer-id", "2026-12-01T12:30:00.000Z", [["2026-12-01T13:00:00.000Z", "newest"]], {
			continuationOf: "root-id",
		});
		write("fork.jsonl", "fork-id", "2026-12-01T13:30:00.000Z", [["2026-12-01T13:30:00.000Z", "fork"]], {
			parentSession: "root-id",
		});

		const collapsed = indexSessions({ sessionsRoot: join(root, "sessions"), cwd: "/app" });
		assert.deepEqual(collapsed.map((item) => item.id), ["fork-id", "newer-id"]);
		const all = indexSessions({ sessionsRoot: join(root, "sessions"), cwd: "/app", collapseContinuations: false });
		assert.equal(all.length, 4);
		const preferred = indexSessions({ sessionsRoot: join(root, "sessions"), cwd: "/app", preferPath: rootPath });
		assert.deepEqual(preferred.map((item) => item.id), ["fork-id", "root-id"]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
