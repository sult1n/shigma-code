import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty, type PtySession } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

async function boot(): Promise<PtySession> {
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1 });
	await app.waitForText("MCP:", 20_000);
	return app;
}

test("/goal: create, menu, details, pause and confirmed drop in mock", { timeout: 90_000 }, async () => {
	const app = await boot();
	try {
		await app.type("/goal Ship the 1.0 release");
		await app.key("enter");
		const created = await app.waitForText("Goal set: Ship the 1.0 release");
		assert.ok(created.some((line) => line.includes("Goal 0")), created.join("\n"));

		await app.type("/goal");
		await app.key("enter");
		const menu = await app.waitForText("Show details");
		assert.ok(menu.some((line) => line.includes("Goal: Ship the 1.0 release (active)")), menu.join("\n"));
		assert.ok(menu.some((line) => line.includes("Pause")), menu.join("\n"));
		assert.ok(menu.some((line) => line.includes("Drop")), menu.join("\n"));

		await app.key("enter");
		const details = await app.waitForText("Objective: Ship the 1.0 release");
		assert.ok(details.some((line) => line.includes("Status: active")), details.join("\n"));
		assert.ok(details.some((line) => line.includes("Tokens: 0 (no budget)")), details.join("\n"));
		await app.key("escape");

		await app.type("/goal pause");
		await app.key("enter");
		await app.waitForText("Goal paused.");

		await app.type("/goal");
		await app.key("enter");
		const pausedMenu = await app.waitForText("Resume");
		assert.ok(pausedMenu.some((line) => line.includes("(paused)")), pausedMenu.join("\n"));
		await app.key("escape");

		await app.type("/goal drop");
		await app.key("enter");
		await app.waitForText("Drop goal?");
		await app.key("down");
		await app.key("enter");
		const dropped = await app.waitForText("Goal dropped.");
		assert.ok(!dropped.some((line) => line.includes("Goal 0")), dropped.join("\n"));
	} finally {
		await app.close();
	}
});

test("/btw: streaming answer, follow-up, copy hint and history in mock", { timeout: 90_000 }, async () => {
	const app = await boot();
	try {
		await app.type("/btw What is this?");
		await app.key("enter");
		const streaming = await app.waitForText("Q What is this?");
		assert.ok(streaming.some((line) => line.includes("BTW")), streaming.join("\n"));
		const done = await app.waitForText("Complete");
		assert.ok(done.some((line) => line.includes("Side answer about")), done.join("\n"));
		assert.ok(done.some((line) => line.includes("f follow up · c copy · Esc close")), done.join("\n"));

		await app.key("f");
		let screen = await app.waitForText("Ask a follow-up");
		assert.ok(screen.some((line) => line.includes("Enter send · Esc cancel")), screen.join("\n"));
		await app.type("More detail");
		await app.key("enter");
		screen = await app.waitForText("Q More detail");
		assert.ok(screen.some((line) => line.includes("BTW  Running…")), screen.join("\n"));
		screen = await app.waitForText('Side answer about "More detail"');
		assert.ok(screen.some((line) => line.includes('"More detail"')), screen.join("\n"));
		await app.waitForText("Complete");

		await app.key("escape");
		await app.waitFor((lines) => !lines.some((line) => line.includes("Q More detail")));

		await app.type("/btw");
		await app.key("enter");
		const history = await app.waitForText("/btw history");
		assert.ok(history.some((line) => line.includes("What is this?")), history.join("\n"));
		await app.key("enter");
		screen = await app.waitForText("Q What is this?");
		assert.ok(screen.some((line) => line.includes("Q More detail")), screen.join("\n"));
	} finally {
		await app.close();
	}
});
