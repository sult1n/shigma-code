import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sleep, startPty, type PtySession } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

async function boot(): Promise<PtySession> {
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1 });
	await app.waitForText("In short", 20_000);
	await sleep(300);
	return app;
}

test("PTY mock: /guided-goal есть в autocomplete", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		await app.type("/guid");
		const popup = await app.waitForText("/guided-goal", 15_000);
		assert.ok(popup.some((line) => line.includes("/guided-goal")), popup.join("\n"));
	} finally {
		await app.close();
	}
});

test("PTY mock: /guided-goal запускает интервью", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		await app.type("/guided-goal build X");
		await app.key("enter");
		const started = await app.waitFor(
			(lines) =>
				lines.some((line) => line.includes("Guided goal interview started.")) &&
				lines.some((line) => line.includes("Before I set up goal mode")),
			15_000,
		);
		assert.ok(started.some((line) => line.includes("Guided goal interview started.")), started.join("\n"));
		assert.ok(!app.raw().includes("Unknown command"), "команда не должна быть неизвестной");
	} finally {
		await app.close();
	}
});

test("PTY mock: /guided-goal при активном plan mode просит выйти из него", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		await app.type("/plan");
		await app.key("enter");
		await app.waitForText(">> plan mode", 15_000);

		await app.type("/guided-goal build X");
		await app.key("enter");
		const screen = await app.waitForText("Exit plan mode first.", 15_000);
		assert.ok(screen.some((line) => line.includes("Exit plan mode first.")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("PTY mock: /guided-goal блокируется активной и приостановленной целью", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		await app.type("/goal Ship the release");
		await app.key("enter");
		await app.waitForText("Goal set: Ship the release", 15_000);

		await app.type("/guided-goal build X");
		await app.key("enter");
		const active = await app.waitForText(
			"Goal mode is already active. Use /goal to manage it, or /goal drop to start over.",
			15_000,
		);
		assert.ok(active.some((line) => line.includes("Goal mode is already active.")), active.join("\n"));

		await app.type("/goal pause");
		await app.key("enter");
		await app.waitForText("Goal paused.", 15_000);

		await app.type("/guided-goal");
		await app.key("enter");
		const paused = await app.waitForText(
			"Resume the current goal first, or drop it before setting a new objective.",
			15_000,
		);
		assert.ok(paused.some((line) => line.includes("Resume the current goal first")), paused.join("\n"));
	} finally {
		await app.close();
	}
});
