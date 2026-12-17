import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sleep, startPty } from "./harness/pty.ts";
import { encodeSessionCwd } from "../src/features/management/services/session-store.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

function writeSession(root: string, id: string, promptAt: string, title: string, mtime: number, cwd = CWD): void {
	const bucket = join(root, "sessions", encodeSessionCwd(CWD));
	mkdirSync(bucket, { recursive: true });
	const lines = [
		JSON.stringify({ type: "session", id, cwd, timestamp: promptAt }),
		JSON.stringify({ type: "message", timestamp: promptAt, message: { role: "user", content: [{ type: "text", text: title }] } }),
		JSON.stringify({ type: "message", timestamp: promptAt, message: { role: "assistant", model: "demo/demo-model", content: [{ type: "text", text: `${title} reply` }] } }),
	];
	const path = join(bucket, `${id}.jsonl`);
	writeFileSync(path, `${lines.join("\n")}\n`);
	utimesSync(path, new Date(mtime), new Date(mtime));
}

test("sessions PTY: sorted by last prompt and Enter replaces the feed", { timeout: 90_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-sessions-pty-"));
	writeSession(root, "old-session", "2026-12-01T10:00:00.000Z", "Old session prompt", Date.now());
	writeSession(root, "new-session", "2026-12-02T12:00:00.000Z", "New session prompt", Date.now() - 120_000);
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1, extraEnv: { PI_CODING_AGENT_DIR: root } });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/resume");
		await app.key("enter");
		let screen = await app.waitFor((lines) => lines.some((line) => line.includes("Old session prompt")) && lines.some((line) => line.includes("New session prompt")));
		const newRow = screen.findIndex((line) => line.includes("New session prompt"));
		const oldRow = screen.findIndex((line) => line.includes("Old session prompt"));
		assert.ok(newRow >= 0 && newRow < oldRow, `new prompt first:\n${screen.join("\n")}`);

		await app.key("enter");
		screen = await app.waitFor((lines) => lines.some((line) => line.includes("Loaded session history")), 20_000);
		assert.ok(screen.some((line) => line.includes("History reply")), screen.join("\n"));
		assert.ok(!screen.some((line) => line.includes("claudex launches")), "old feed cleared");
		assert.ok(screen[screen.length - 1]!.includes("MCP:"), screen.join("\n"));
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("sessions PTY: command autocomplete opens after the first session switch", { timeout: 90_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-ac-switch-"));
	writeSession(root, "one", "2026-12-02T12:00:00.000Z", "Switch autocomplete prompt", Date.now());
	const app = startPty({
		cols: 120,
		rows: 36,
		cwd: CWD,
		delayScale: 0.1,
		// Как реальный omp: во время switch_session приходит presentation
		// extension_ui_request (notify), который не должен ломать sheet/modal state.
		extraEnv: { PI_CODING_AGENT_DIR: root, SHIGMA_MOCK_EXTENSION_ON_SWITCH: "1" },
	});
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/resume");
		await app.key("enter");
		await app.waitForText("Switch autocomplete prompt", 20_000);
		await app.key("enter");
		await app.waitForText("Loaded session history", 20_000);
		await app.waitFor((lines) => !lines.some((line) => line.includes("Sessions")), 10_000);
		await app.type("/");
		const popup = await app.waitFor((lines) =>
			lines.some((line) => line.includes("Tab complete · Enter run · Esc hide")) &&
			lines.some((line) => line.includes("▸ /models")),
		5_000,
		);
		assert.ok(popup.some((line) => line.includes("▸ /models")), popup.join("\n"));
		// Меню не должно исчезать после первого же тика/перерисовки.
		for (const ms of [50, 150, 400]) {
			await sleep(ms);
			const stable = await app.lines();
			assert.ok(stable.some((line) => line.includes("Tab complete · Enter run · Esc hide")), `popup vanished after ${ms}ms:\n${stable.join("\n")}`);
		}
		await app.key("escape");
		await app.key("ctrl+u");

		// После закрытия /model меню `/` должно возвращаться (иначе
		// autocompleteDock остаётся отцепленным от layout).
		await app.type("/model");
		await app.key("enter");
		await app.waitForText("Models", 10_000);
		await app.key("escape");
		await app.waitFor((lines) => !lines.some((line) => line.includes("Models")), 10_000);
		await app.type("/");
		const afterModel = await app.waitFor((lines) => lines.some((line) => line.includes("Tab complete · Enter run · Esc hide")), 5_000);
		assert.ok(afterModel.some((line) => line.includes("▸ /models")), afterModel.join("\n"));
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("sessions PTY: switch updates the full cwd in the info bar", { timeout: 90_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-cwd-"));
	writeSession(root, "alt-session", "2026-12-02T12:00:00.000Z", "Alt cwd prompt", Date.now(), "/app");
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1, extraEnv: { PI_CODING_AGENT_DIR: root } });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/resume");
		await app.key("enter");
		await app.waitForText("Alt cwd prompt", 20_000);
		await app.key("enter");
		const screen = await app.waitForText("Loaded session history", 20_000);
		const info = screen.find((line) => line.includes("MCP:"));
		assert.ok(info, screen.join("\n"));
		assert.ok(info!.includes("/app"), `info bar keeps the old cwd:\n${info}`);
		assert.ok(!info!.includes("~/workdir/shigma-code"), info);
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("sessions PTY: switch while streaming aborts the turn and never locks", { timeout: 90_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-race-"));
	writeSession(root, "old-session", "2026-12-01T10:00:00.000Z", "Old session prompt", Date.now());
	writeSession(root, "new-session", "2026-12-02T12:00:00.000Z", "New session prompt", Date.now());
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 1, extraEnv: { PI_CODING_AGENT_DIR: root } });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("hello");
		await app.key("enter");
		await app.waitForText("esc to cancel", 20_000);
		await app.type("/resume");
		await app.key("enter");
		await app.waitForText("Sessions", 20_000);
		// Enter на первой сессии: приложение само делает abort, ждёт сброса
		// таймеров и только потом переключается.
		await app.key("enter");
		const screen = await app.waitForText("Loaded session history", 20_000);
		assert.ok(screen.some((line) => line.includes("History reply")), screen.join("\n"));
		assert.ok(!screen.some((line) => line.includes("esc to cancel")), "Gen Bar is gone after the abort");
		assert.ok(!screen.some((line) => line.includes("Wait for the current response")), "no lock notice");
		await app.type("new prompt after switch");
		await app.key("enter");
		const after = await app.waitForText("Thinking", 20_000);
		assert.ok(after.some((line) => line.includes("Thinking")), "input works after switching");
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});
