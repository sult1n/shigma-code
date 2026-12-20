import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sleep, startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

function thinkingDuration(lines: readonly string[]): string | undefined {
	const line = lines.find((entry) => /[·✢✳✶✻✽] Thinking/.test(entry));
	return line?.match(/Thinking · ([\d.]+s)/)?.[1];
}

/** После abort нижние панели меняют высоту вьюпорта: ищем заголовок с pageup. */
async function visibleThinking(app: ReturnType<typeof startPty>): Promise<string | undefined> {
	for (let attempt = 0; attempt < 6; attempt += 1) {
		const duration = thinkingDuration(await app.lines());
		if (duration) return duration;
		await app.key("pageup");
		await sleep(80);
	}
	return undefined;
}

test("PTY: abort останавливает таймер Thinking в превью", { timeout: 30_000 }, async () => {
	const app = startPty({ cols: 100, rows: 34, cwd: CWD, delayScale: 1 });
	try {
		const first = await app.waitFor((lines) => Boolean(thinkingDuration(lines)));
		const before = thinkingDuration(first);
		assert.ok(before, "до abort таймер отображается");
		await app.key("shift+escape");
		// Дать UI применить abort и зафиксировать durationMs.
		await sleep(400);
		// Если ход успел завершиться, Thinking спрятан в свёрнутой серии шагов.
		await app.key("ctrl+o");
		const frozen = await visibleThinking(app);
		assert.ok(frozen, "thinking остаётся в ленте с конечной длительностью");
		await sleep(2_500);
		const later = await visibleThinking(app);
		assert.equal(later, frozen, "после abort время Thinking не растёт");
	} finally {
		await app.close();
	}
});
