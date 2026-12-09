import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";
import { encodeSessionCwd, indexSessions } from "../src/features/management/services/session-store.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

function writeSession(root: string, id: string, promptAt: string, title: string): string {
	const bucket = join(root, "sessions", encodeSessionCwd(CWD));
	mkdirSync(bucket, { recursive: true });
	const path = join(bucket, `${id}.jsonl`);
	writeFileSync(
		path,
		`${[
			JSON.stringify({ type: "title", v: 1, title, updatedAt: promptAt, pad: " ".repeat(120) }),
			JSON.stringify({ type: "session", id, cwd: CWD, timestamp: promptAt }),
			JSON.stringify({ type: "message", timestamp: promptAt, message: { role: "user", content: [{ type: "text", text: title }] } }),
			JSON.stringify({ type: "message", timestamp: promptAt, message: { role: "assistant", model: "demo/demo-model", content: [{ type: "text", text: "History reply" }] } }),
		].join("\n")}\n`,
	);
	return path;
}

test("restart: -c survives two real process restarts and loads the same .jsonl", { timeout: 120_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-restart-"));
	const path = writeSession(root, "persisted", "2026-12-09T12:00:00.000Z", "Persisted across restarts");
	try {
		for (let round = 1; round <= 2; round += 1) {
			const app = startPty({
				cols: 120,
				rows: 36,
				cwd: CWD,
				delayScale: 0.1,
				extraEnv: { PI_CODING_AGENT_DIR: root },
				args: ["--continue"],
			});
			try {
				// Каждый запуск — отдельный процесс: файл на диске не трогаем.
				await app.waitForText("MCP:", 20_000);
				const screen = await app.waitForText("Loaded session history", 20_000);
				assert.ok(screen.some((line) => line.includes("History reply")), `round ${round}:\n${screen.join("\n")}`);
				assert.ok(!screen.some((line) => line.includes("claudex launches")), "feed is replaced by the resumed session");
			} finally {
				await app.close();
			}
			// После каждого выхода omp-сессия остаётся индексируемой.
			const sessions = indexSessions({ sessionsRoot: join(root, "sessions"), cwd: CWD });
			assert.equal(sessions.some((session) => session.path === path), true, `round ${round}: .jsonl must stay visible`);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
