import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";
import { encodeSessionCwd } from "../src/features/management/services/session-store.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));
function session(root: string, id: string, at: string, title: string): void {
	const dir = join(root, "sessions", encodeSessionCwd(CWD));
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `${id}.jsonl`), `${[
		JSON.stringify({ type: "session", id, cwd: CWD, timestamp: at }),
		JSON.stringify({ type: "message", timestamp: at, message: { role: "user", content: [{ type: "text", text: title }] } }),
	].join("\n")}\n`);
}

test("/sessions can be closed and reopened after switching with keepMenusOpen", { timeout: 90_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-modal-"));
	session(root, "a", "2026-12-02T12:00:00.000Z", "Alpha session");
	session(root, "b", "2026-12-01T12:00:00.000Z", "Beta session");
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1, extraEnv: { PI_CODING_AGENT_DIR: root } });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/resume");
		await app.key("enter");
		await app.waitForText("Alpha session");
		await app.key("enter");
		await app.waitForText("Loaded session history", 20_000);
		// keepMenusOpen defaults to false: the sheet closes after switching.
		let screen = await app.waitFor((lines) => !lines.some((line) => line.includes("Sessions")), 10_000);
		assert.ok(screen.some((line) => line.includes("MCP:")), screen.join("\n"));

		await app.type("/resume");
		await app.key("enter");
		screen = await app.waitForText("Sessions", 10_000);
		assert.ok(screen.some((line) => line.includes("Alpha session")), screen.join("\n"));
		// One Esc closes even if a filter character was typed.
		await app.type("a");
		await app.key("escape");
		await app.waitFor((lines) => !lines.some((line) => line.includes("Sessions")), 10_000);
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});
