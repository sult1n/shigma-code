import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

test("Agent Hub PTY: roster, transcript, steer, kill", { timeout: 90_000 }, async () => {
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/agents");
		await app.key("enter");
		let screen = await app.waitForText("ScoutDemo", 10_000);
		assert.ok(screen.some((line) => line.includes("WorkerDemo")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("running")), screen.join("\n"));

		// Enter открывает транскрипт выбранного субагента.
		await app.key("enter");
		screen = await app.waitForText("RPC wiring looks good.", 10_000);
		assert.ok(screen.some((line) => line.includes("Transcript")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("Inspect repository")), screen.join("\n"));

		// Esc возвращает к ростеру, m — режим steer, сообщение уходит через RPC.
		await app.key("escape");
		await app.waitForText("ScoutDemo", 10_000);
		await app.key("m");
		await app.waitForText("Steer agent", 5_000);
		await app.type("focus on tests");
		await app.key("enter");
		await app.waitForText("ScoutDemo", 10_000);
		// Повторно открываем транскрипт: сообщение записалось в историю агента.
		await app.key("enter");
		await app.waitForText("focus on tests", 10_000);
		await app.key("escape");
		await app.waitForText("ScoutDemo", 10_000);

		// x убивает running-субагента.
		await app.key("x");
		screen = await app.waitForText("Cancelled ScoutDemo", 10_000);
		assert.ok(screen.some((line) => line.includes("ScoutDemo")), screen.join("\n"));
		screen = await app.waitFor((lines) => lines.some((line) => line.includes("aborted")), 10_000);
		assert.ok(screen.some((line) => line.includes("aborted")), screen.join("\n"));
	} finally {
		await app.close();
	}
});
