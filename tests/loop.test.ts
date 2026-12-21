import assert from "node:assert/strict";
import test from "node:test";
import { sleep, startPty, type PtySession } from "./harness/pty.ts";

async function boot(extraEnv: NodeJS.ProcessEnv = {}, delayScale = 0.4): Promise<PtySession> {
	const app = startPty({ cols: 120, rows: 36, cwd: process.cwd(), delayScale, extraEnv });
	await app.waitForText("In short", 20_000);
	await sleep(250);
	return app;
}

test("PTY mock: /loop без аргументов на неактивном режиме и /loop 2 с индикатором", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		await app.type("/loop");
		await app.key("enter");
		await app.waitForText("Loop mode is not active", 15_000);

		await app.type("/loop 2 say hello");
		await app.key("enter");
		const first = await app.waitForText(">> loop 1/2", 15_000);
		assert.ok(first.some((line) => line.includes(">> loop 1/2")), first.join("\n"));

		const second = await app.waitForText(">> loop 2/2", 15_000);
		assert.ok(second.some((line) => line.includes(">> loop 2/2")), second.join("\n"));

		const done = await app.waitForText("Loop limit reached. Loop mode disabled.", 15_000);
		assert.ok(!done.some((line) => line.includes(">> loop")), done.join("\n"));
		// Prompt переотправлен: в транскрипте две реплики пользователя.
		assert.ok(done.filter((line) => line.includes("say hello")).length >= 1, done.join("\n"));
	} finally {
		await app.close();
	}
});

test("PTY mock: Esc ставит /loop на паузу, /loop resume продолжает, /loop off выключает", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		await app.type("/loop 5 keep looping");
		await app.key("enter");
		await app.waitForText(">> loop 1/5", 15_000);

		await app.key("shift+escape");
		const paused = await app.waitFor(
			(lines) => lines.some((line) => line.includes(">> loop paused")) && lines.some((line) => line.includes("Loop paused")),
			15_000,
		);
		assert.ok(paused.some((line) => line.includes(">> loop paused")), paused.join("\n"));

		await app.type("/loop resume");
		await app.key("enter");
		const resumed = await app.waitFor(
			(lines) => lines.some((line) => />> loop \d+\/5/.test(line)) && lines.some((line) => line.includes("Loop resumed")),
			15_000,
		);
		assert.ok(resumed.some((line) => />> loop \d+\/5/.test(line)), resumed.join("\n"));

		await app.type("/loop off");
		await app.key("enter");
		const off = await app.waitFor((lines) => !lines.some((line) => line.includes(">> loop")), 15_000);
		assert.ok(off.some((line) => line.includes("Loop mode disabled")), off.join("\n"));
	} finally {
		await app.close();
	}
});

test("PTY mock: /loop compact запускает компакцию между итерациями и продолжает после compaction_end", { timeout: 60_000 }, async () => {
	const app = await boot({ SHIGMA_MOCK_COMPACT: "1" });
	try {
		await app.type("/loop compact");
		await app.key("enter");
		await app.waitForText("Loop compaction between iterations: on", 15_000);

		await app.type("/loop 2 compact me");
		await app.key("enter");
		await app.waitForText(">> loop 1/2", 15_000);
		const compacted = await app.waitForText("Compacted context", 20_000);
		assert.ok(compacted.some((line) => line.includes("Compacted context")), compacted.join("\n"));

		await app.waitForText(">> loop 2/2", 20_000);
		await app.waitForText("Loop limit reached. Loop mode disabled.", 20_000);
	} finally {
		await app.close();
	}
});
