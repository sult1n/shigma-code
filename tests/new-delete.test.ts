import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startPty, type PtySession } from "./harness/pty.ts";
import { encodeSessionCwd } from "../src/features/management/services/session-store.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

function writeSession(root: string, id: string, promptAt: string, title: string): string {
	const bucket = join(root, "sessions", encodeSessionCwd(CWD));
	mkdirSync(bucket, { recursive: true });
	const path = join(bucket, `${id}.jsonl`);
	writeFileSync(
		path,
		`${[
			JSON.stringify({ type: "session", id, cwd: CWD, timestamp: promptAt }),
			JSON.stringify({ type: "message", timestamp: promptAt, message: { role: "user", content: [{ type: "text", text: title }] } }),
			JSON.stringify({ type: "message", timestamp: promptAt, message: { role: "assistant", model: "demo/demo-model", content: [{ type: "text", text: `${title} reply` }] } }),
		].join("\n")}\n`,
	);
	return path;
}

async function boot(root: string, activeSession?: string): Promise<PtySession> {
	const app = startPty({
		cols: 120,
		rows: 36,
		cwd: CWD,
		delayScale: 0.1,
		extraEnv: { PI_CODING_AGENT_DIR: root, ...(activeSession ? { SHIGMA_MOCK_SESSION_FILE: activeSession } : {}) },
	});
	await app.waitForText("MCP:", 20_000);
	return app;
}

test("/new clears feed, resets context and reports new session", { timeout: 60_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-new-"));
	const app = await boot(root);
	try {
		await app.waitForText("claudex launches", 20_000);
		await app.type("/new");
		await app.key("enter");
		const screen = await app.waitForText("New session started", 20_000);
		assert.ok(!screen.some((line) => line.includes("claudex launches")), "old feed cleared");
		assert.ok(screen.some((line) => line.includes("0 / 128k")), "context reset");
		assert.ok(screen.some((line) => line.includes("shigma code")), "fresh header visible");
		await app.type("after new");
		await app.key("enter");
		// Mock всегда отрисовывает демо-сценарий: проверяем, что следующий
		// промпт действительно стартует новый ход в очищенной ленте.
		const after = await app.waitFor(
			(lines) => lines.some((line) => line.includes("> What is claudex")) && lines.some((line) => line.includes("✻ Thinking")),
			20_000,
		);
		assert.ok(after.some((line) => line.includes("> What is claudex")), "next prompt is submitted");
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("n in /sessions starts a new session and closes the sheet", { timeout: 60_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-new-"));
	writeSession(root, "one", "2026-12-02T10:00:00.000Z", "Existing session");
	const app = await boot(root);
	try {
		await app.type("/resume");
		await app.key("enter");
		await app.waitForText("Existing session");
		await app.key("n");
		const screen = await app.waitForText("New session started", 20_000);
		assert.ok(!screen.some((line) => line.includes("Sessions")), "session sheet closed");
		assert.ok(!screen.some((line) => line.includes("claudex launches")), "old feed cleared");
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("sessions: d + y deletes file and switches away from the active session", { timeout: 60_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-del-"));
	const active = writeSession(root, "active", "2026-12-02T12:00:00.000Z", "Active session");
	writeSession(root, "other", "2026-12-01T10:00:00.000Z", "Other session");
	const app = await boot(root, active);
	try {
		await app.type("/resume");
		await app.key("enter");
		let screen = await app.waitForText("Active session");
		await app.key("d");
		screen = await app.waitForText("Delete session? [y/n]");
		await app.key("y");
		screen = await app.waitFor((lines) => lines.some((line) => line.includes("Loaded session history")), 20_000);
		assert.equal(existsSync(active), false, "active .jsonl removed");
		assert.ok(!screen.some((line) => line.includes("Active session")), "deleted row gone");
		assert.ok(screen.some((line) => line.includes("History reply")), "switched to neighbor");
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("sessions: sheet top border does not move when preview height changes", { timeout: 60_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-height-"));
	writeSession(root, "long", "2026-12-02T12:00:00.000Z", "Long session with a very long prompt ".repeat(12));
	writeSession(root, "short", "2026-12-01T10:00:00.000Z", "Short");
	const app = await boot(root);
	try {
		await app.type("/resume");
		await app.key("enter");
		let screen = await app.waitForText("Sessions");
		const before = screen.findIndex((line) => line.includes("Sessions"));
		const topBefore = before - 1;
		assert.ok(screen[topBefore]?.includes("─"), screen.join("\n"));
		await app.key("down");
		screen = await app.waitForText("Sessions");
		const after = screen.findIndex((line) => line.includes("Sessions"));
		assert.equal(after - 1, topBefore, `top border moved:\n${screen.join("\n")}`);
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("autocomplete: no dead commands, no box corners, footer present", { timeout: 60_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-ac-"));
	const app = await boot(root);
	try {
		await app.type("/");
		const screen = await app.waitForText("Tab complete · Enter run · Esc hide");
		const text = screen.join("\n");
		const withoutTable = text.split("\n").filter((line) => !/[┬┴┼]/.test(line)).join("\n");
		assert.ok(!/[┌┐└┘]/.test(withoutTable.replace(/└ shigma code[^\n]*/g, "")), text);
		assert.ok(!text.includes("changelog"), text);
		assert.ok(!text.includes("browser"), text);
		assert.ok(!text.includes("dirs"), text);
		assert.ok(screen.some((line) => /\d+\/\d+ ↑ ↓/.test(line)), text);
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("/new during an active turn aborts it, resets timers and stays usable", { timeout: 60_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-new-busy-"));
	const app = await boot(root);
	try {
		await app.waitForText("claudex launches", 20_000);
		await app.type("long running prompt");
		await app.key("enter");
		await app.waitForText("esc to cancel", 20_000);
		await app.type("/new");
		await app.key("enter");
		const screen = await app.waitForText("New session started", 20_000);
		assert.ok(!screen.some((line) => line.includes("esc to cancel")), "Gen Bar timer is reset");
		assert.ok(screen.some((line) => line.includes("0 / 128k")), "context reset");
		await app.type("fresh prompt");
		await app.key("enter");
		const after = await app.waitForText("Thinking", 20_000);
		assert.ok(after.some((line) => line.includes("Thinking")), "composer is not locked after abort");
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});
