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
