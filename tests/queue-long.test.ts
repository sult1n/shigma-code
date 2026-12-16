import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty, sleep } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));
const LONG = "Очень длинный промпт в очереди который должен обрезаться многоточием а не прятать кнопки ".repeat(4);
const LONG2 = "Второй длинный промпт для steer полосы ".repeat(6);

test("PTY queue: длинный кириллический промпт сохраняет [queue]/[steer] и все кнопки", { timeout: 30_000 }, async () => {
	const app = startPty({ cols: 120, rows: 40, cwd: CWD, delayScale: 3 });
	try {
		await app.waitForText("MCP:", 15_000);
		await app.writeRaw("start long turn\r");
		await app.waitForText("esc to cancel", 10_000);
		await app.writeRaw(`${LONG}\r`);
		const queued = await app.waitFor(
			(lines) => lines.some((line) => line.includes("[queue]") && line.includes("[edit]") && line.includes("[×]")),
			10_000,
		);
		const queueRow = queued.find((line) => line.includes("[queue]"))!;
		assert.ok(queueRow.includes("[queue]"), queueRow);
		assert.ok(queueRow.includes(" > "), queueRow);
		assert.ok(queueRow.includes("[steer]"), `кнопка steer пропала: ${queueRow}`);
		assert.ok(queueRow.includes("[edit]"), `кнопка edit пропала: ${queueRow}`);
		assert.ok(queueRow.includes("[×]"), `кнопка close пропала: ${queueRow}`);
		assert.ok(queueRow.includes("…"), `длинный текст должен быть обрезан: ${queueRow}`);
		assert.ok(queueRow.includes("Очень длинный"), queueRow);

		await app.writeRaw(`${LONG2}\x1b[13;3u`);
		await sleep(120);
		const steered = await app.waitFor(
			(lines) => lines.some((line) => line.includes("[steer]") && !line.includes("[queue]") && line.includes("[edit]") && line.includes("[×]")),
			10_000,
		);
		const steerRow = steered.find((line) => line.includes("[steer]") && !line.includes("[queue]"))!;
		assert.ok(steerRow.includes("[edit]"), steerRow);
		assert.ok(steerRow.includes("[×]"), steerRow);
		assert.ok(steerRow.includes("…"), steerRow);
	} finally {
		await app.close();
	}
});
