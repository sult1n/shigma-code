import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sleep, startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

async function boot(delayScale = 1) {
	const app = startPty({ cols: 100, rows: 34, cwd: CWD, delayScale });
	await app.waitForText("MCP:", 20_000);
	return app;
}

test("По умолчанию Thinking отменяет Shift+Esc, а обычный Esc не отменяет ход", { timeout: 40_000 }, async () => {
	const app = await boot();
	try {
		await app.type("hello");
		await app.key("enter");
		await app.waitForText("Thinking...", 10_000);
		const hint = await app.waitForText("shift+esc to cancel", 10_000);
		assert.ok(hint.some((line) => line.includes("shift+esc to cancel")), hint.join("\n"));

		await app.key("escape");
		await sleep(200);
		let screen = await app.lines();
		assert.ok(screen.some((line) => line.includes("shift+esc to cancel")), "обычный Esc не должен отменять ход");
		assert.ok(!screen.some((line) => line.includes("Cancelled")), screen.join("\n"));
		assert.ok(!screen.some((line) => line.includes("Prompts")), screen.join("\n"));

		await app.key("shift+escape");
		screen = await app.waitFor((lines) => !lines.some((line) => line.includes("to cancel")), 10_000);
		assert.ok(!screen.some((line) => line.includes("Prompts")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("Cancelled")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("Двойной Esc во время генерации не отменяет ход и не открывает /prompts", { timeout: 40_000 }, async () => {
	const app = await boot();
	try {
		await app.type("hello");
		await app.key("enter");
		await app.waitForText("Thinking...", 10_000);
		await app.key("escape");
		await app.key("escape");
		await sleep(250);
		const screen = await app.lines();
		assert.ok(!screen.some((line) => line.includes("Prompts")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("shift+esc to cancel")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("Shift+Esc во время retry отменяет ход и не открывает /prompts", { timeout: 40_000 }, async () => {
	const app = startPty({ cols: 100, rows: 34, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("retry-fail");
		await app.key("enter");
		await app.waitForText("Retrying (1/3)", 10_000);
		await app.key("shift+escape");
		const screen = await app.waitFor((lines) => !lines.some((line) => line.includes("Retrying")), 10_000);
		assert.ok(!screen.some((line) => line.includes("Prompts")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("cancelWithEsc=true возвращает отмену обычным Esc", { timeout: 40_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-cancel-config-"));
	mkdirSync(join(root, "shigma-code"), { recursive: true });
	writeFileSync(join(root, "shigma-code", "config.json"), JSON.stringify({ cancelWithEsc: true }), "utf8");
	const app = startPty({ cols: 100, rows: 34, cwd: CWD, delayScale: 1, extraEnv: { XDG_CONFIG_HOME: root } });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("hello");
		await app.key("enter");
		await app.waitFor(
			(lines) => lines.some((line) => line.includes("esc to cancel") && !line.includes("shift+esc")),
			10_000,
		);
		await app.key("escape");
		const screen = await app.waitFor((lines) => !lines.some((line) => line.includes("to cancel")), 10_000);
		assert.ok(screen.some((line) => line.includes("Cancelled")), screen.join("\n"));
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("/settings переключает Cancel generation with Esc и сохраняет в config.json", { timeout: 40_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-settings-cancel-"));
	const app = startPty({ cols: 100, rows: 34, cwd: CWD, delayScale: 1, extraEnv: { XDG_CONFIG_HOME: root } });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/settings");
		await app.key("enter");
		await app.waitForText("Cancel generation with Esc", 10_000);
		await app.type("cancel");
		await app.key("enter");
		await sleep(150);
		const saved = JSON.parse(readFileSync(join(root, "shigma-code", "config.json"), "utf8")) as { cancelWithEsc?: boolean };
		assert.equal(saved.cancelWithEsc, true);
		await app.key("escape");
		await app.waitFor((lines) => !lines.some((line) => line.includes("Cancel generation with Esc")), 10_000);

		await app.type("hello");
		await app.key("enter");
		await app.waitFor(
			(lines) => lines.some((line) => line.includes("esc to cancel") && !line.includes("shift+esc")),
			10_000,
		);
		await app.key("escape");
		const screen = await app.waitFor((lines) => !lines.some((line) => line.includes("to cancel")), 10_000);
		assert.ok(screen.some((line) => line.includes("Cancelled")), screen.join("\n"));
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("Esc+Esc на пустом простое открывает /prompts только после паузы", { timeout: 40_000 }, async () => {
	const app = await boot(0.1);
	try {
		await app.waitFor((lines) => !lines.some((line) => line.includes("esc to cancel")), 10_000);
		await app.key("escape");
		await sleep(100);
		let screen = await app.lines();
		assert.ok(!screen.some((line) => line.includes("Prompts")), screen.join("\n"));
		await sleep(100);
		await app.key("escape");
		screen = await app.waitForText("Prompts", 5_000);
		assert.ok(screen.some((line) => line.includes("Prompts")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("/prompts во время генерации не открывается", { timeout: 40_000 }, async () => {
	const app = await boot();
	try {
		await app.type("hello");
		await app.key("enter");
		await app.waitForText("Thinking...", 10_000);
		await app.type("/prompts");
		await app.key("enter");
		await sleep(250);
		const screen = await app.lines();
		assert.ok(!screen.some((line) => line.includes("Prompts")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("Wait for the current response")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("Shift+Esc to cancel")), screen.join("\n"));
	} finally {
		await app.close();
	}
});
