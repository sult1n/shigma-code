import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sleep, startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

function thinkingDuration(lines: readonly string[]): string | undefined {
	const line = lines.find((entry) => entry.includes("✻ Thinking"));
	return line?.match(/Thinking · ([\d.]+s)/)?.[1];
}

test("PTY: abort останавливает таймер Thinking в превью", { timeout: 30_000 }, async () => {
	const app = startPty({ cols: 100, rows: 34, cwd: CWD, delayScale: 1 });
	try {
		const first = await app.waitFor((lines) => Boolean(thinkingDuration(lines)));
		const before = thinkingDuration(first);
		assert.ok(before, "до abort таймер отображается");
		await app.key("escape");
		// Дать UI применить abort и зафиксировать durationMs.
		await sleep(400);
		const frozen = thinkingDuration(await app.lines());
		assert.ok(frozen, "thinking остаётся в ленте с конечной длительностью");
		await sleep(2_500);
		const later = thinkingDuration(await app.lines());
		assert.equal(later, frozen, "после abort время Thinking не растёт");
	} finally {
		await app.close();
	}
});
