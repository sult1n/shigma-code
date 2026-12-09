import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sleep, startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

async function boot(delayScale = 1) {
	const app = startPty({ cols: 100, rows: 34, cwd: CWD, delayScale });
	await app.waitForText("MCP:", 20_000);
	return app;
}

test("Esc во время Thinking отменяет ход и не открывает /prompts", { timeout: 40_000 }, async () => {
	const app = await boot();
	try {
		await app.type("hello");
		await app.key("enter");
		await app.waitForText("Thinking...", 10_000);
		await app.key("escape");
		const screen = await app.waitFor((lines) => !lines.some((line) => line.includes("esc to cancel")), 10_000);
		assert.ok(!screen.some((line) => line.includes("Prompts")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("Cancelled")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("Двойной Esc во время генерации тоже не открывает /prompts", { timeout: 40_000 }, async () => {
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
	} finally {
		await app.close();
	}
});

test("Esc во время retry не открывает /prompts", { timeout: 40_000 }, async () => {
	const app = startPty({ cols: 100, rows: 34, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("retry-fail");
		await app.key("enter");
		await app.waitForText("Retrying (1/3)", 10_000);
		await app.key("escape");
		await sleep(250);
		const screen = await app.lines();
		assert.ok(!screen.some((line) => line.includes("Prompts")), screen.join("\n"));
	} finally {
		await app.close();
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
	} finally {
		await app.close();
	}
});
