import assert from "node:assert/strict";
import test from "node:test";
import { sleep, startPty } from "./harness/pty.ts";

async function boot(): Promise<ReturnType<typeof startPty>> {
	const app = startPty({ cols: 120, rows: 36, cwd: process.cwd(), delayScale: 0.1 });
	await app.waitForText("In short", 20_000);
	await sleep(300);
	return app;
}

test("PTY mock: plan↔vibe и precise переключаются автоматически без ошибок", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		await app.type("/plan");
		await app.key("enter");
		const plan = await app.waitForText(">> plan mode", 15_000);
		assert.ok(plan.some((line) => line.includes(">> plan mode")));

		await app.type("/vibe");
		await app.key("enter");
		const vibe = await app.waitFor(
			(lines) => lines.some((line) => line.includes(">> vibe mode")) && !lines.some((line) => line.includes(">> plan mode")),
			15_000,
		);
		assert.ok(vibe.some((line) => line.includes(">> vibe mode")), vibe.join("\n"));
		assert.ok(!app.raw().includes("Exit plan mode first"), "автопереключение не должно ругаться на plan mode");
		assert.ok(!app.raw().includes("Plan mode disabled"), "автовыключение plan mode не показывает лишний notice");

		await app.type("/precise");
		await app.key("enter");
		const precise = await app.waitFor(
			(lines) => lines.some((line) => line.includes(">> precise mode")) && !lines.some((line) => line.includes(">> vibe mode")),
			15_000,
		);
		assert.ok(precise.some((line) => line.includes(">> precise mode")), precise.join("\n"));

		await app.type("/plan");
		await app.key("enter");
		const planAgain = await app.waitFor(
			(lines) => lines.some((line) => line.includes(">> plan mode")) && !lines.some((line) => line.includes(">> precise mode")),
			15_000,
		);
		assert.ok(planAgain.some((line) => line.includes(">> plan mode")), planAgain.join("\n"));

		await app.type("/vibe");
		await app.key("enter");
		await app.waitFor(
			(lines) => lines.some((line) => line.includes(">> vibe mode")) && !lines.some((line) => line.includes(">> plan mode")),
			15_000,
		);
		assert.ok(!app.raw().includes("Exit plan mode first"));
		assert.ok(!app.raw().includes("Exit precise mode first"));
	} finally {
		await app.close();
	}
});

test("PTY mock: цель сессии по-прежнему блокирует vibe mode", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		await app.type("/goal Ship the release");
		await app.key("enter");
		await app.waitForText("Goal set: Ship the release", 15_000);

		await app.type("/vibe");
		await app.key("enter");
		const screen = await app.waitForText("Exit goal mode first.", 15_000);
		assert.ok(!screen.some((line) => line.includes(">> vibe mode")), screen.join("\n"));
	} finally {
		await app.close();
	}
});
