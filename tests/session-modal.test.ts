import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";
import { encodeSessionCwd } from "../src/features/management/services/session-store.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));
function session(
	root: string,
	id: string,
	at: string,
	title: string,
	header: Record<string, unknown> = {},
	cwd = CWD,
): void {
	const dir = join(root, "sessions", encodeSessionCwd(cwd));
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `${id}.jsonl`), `${[
		JSON.stringify({ type: "session", id, cwd, timestamp: at, ...header }),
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

test("/sessions 140x48: 20 items fill the sheet body without a blank hole", { timeout: 90_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-modal-tall-"));
	for (let index = 0; index < 20; index += 1) {
		session(root, `s${index}`, `2026-12-${String((index % 9) + 1).padStart(2, "0")}T10:${String(index).padStart(2, "0")}:00.000Z`, `Audit session ${index}`);
	}
	const app = startPty({ cols: 140, rows: 48, cwd: CWD, delayScale: 0.1, extraEnv: { PI_CODING_AGENT_DIR: root } });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/sessions");
		await app.key("enter");
		const screen = await app.waitForText("↑/↓ select", 20_000);
		const footer = screen.findIndex((line) => line.includes("↑/↓ select"));
		assert.ok(footer > 2, screen.join("\n"));
		const ruleRow = footer - 1;
		assert.match(screen[ruleRow] ?? "", /^─{40,}/, screen.join("\n"));
		const lastRow = screen[ruleRow - 1] ?? "";
		assert.ok(lastRow.trim().length > 0, `no blank hole under the last session:\n${screen.join("\n")}`);
		assert.ok(lastRow.includes("Audit session") || lastRow.includes("/"), lastRow);
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("/sessions collapses long prompts and Tab expands/collapses the selected row", { timeout: 90_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-modal-collapse-"));
	const prompt = `Start ${"x".repeat(400)}\nTAIL-MARKER`;
	session(root, "long", "2026-12-02T12:00:00.000Z", prompt);
	const app = startPty({ cols: 90, rows: 24, cwd: CWD, delayScale: 0.1, extraEnv: { PI_CODING_AGENT_DIR: root } });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/sessions");
		await app.key("enter");
		let screen = await app.waitForText("all projects · 1", 20_000);
		const row = screen.find((line) => line.includes("Start "));
		assert.ok(row, screen.join("\n"));
		assert.ok(row!.includes("msgs") && row!.includes("…"), `collapsed session row must stay on one line:\n${screen.join("\n")}`);
		assert.ok(!screen.some((line) => line.includes("TAIL-MARKER")), `long prompt must be collapsed:\n${screen.join("\n")}`);
		await app.key("tab");
		screen = await app.waitForText("TAIL-MARKER", 10_000);
		assert.ok(screen.some((line) => line.includes("TAIL-MARKER")), screen.join("\n"));
		await app.key("tab");
		screen = await app.waitFor((lines) => !lines.some((line) => line.includes("TAIL-MARKER")), 10_000);
		assert.ok(!screen.some((line) => line.includes("TAIL-MARKER")), screen.join("\n"));
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("/sessions collapses continuation copies into one session", { timeout: 90_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-modal-cont-"));
	session(root, "root", "2026-12-01T10:00:00.000Z", "Same conversation");
	session(root, "continuation", "2026-12-01T11:00:00.000Z", "Same conversation", { continuationOf: "root" });
	session(root, "fork", "2026-12-01T12:00:00.000Z", "Forked conversation", { parentSession: "root" });
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1, extraEnv: { PI_CODING_AGENT_DIR: root } });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/resume");
		await app.key("enter");
		const screen = await app.waitForText("all projects · 2", 20_000);
		assert.ok(screen.some((line) => line.includes("Forked conversation")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("Same conversation")), screen.join("\n"));
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("/sessions shows sessions from all projects by default, 'a' toggles current project", { timeout: 90_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-modal-all-"));
	session(root, "current", "2026-12-02T12:00:00.000Z", "Current project session");
	session(root, "other", "2026-12-01T12:00:00.000Z", "Other project session", {}, "/other/project");
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1, extraEnv: { PI_CODING_AGENT_DIR: root } });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/sessions");
		await app.key("enter");
		let screen = await app.waitForText("all projects · 2", 20_000);
		assert.ok(screen.some((line) => line.includes("Current project session")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("Other project session")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("a current project")), screen.join("\n"));

		await app.key("a");
		screen = await app.waitForText("current project · 1", 20_000);
		assert.ok(screen.some((line) => line.includes("Current project session")), screen.join("\n"));
		assert.ok(!screen.some((line) => line.includes("Other project session")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("a all projects")), screen.join("\n"));
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});
