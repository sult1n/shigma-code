import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { desiredComposerRows } from "../src/ui/app.ts";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

test("desiredComposerRows: одна короткая строка", () => {
	assert.equal(desiredComposerRows("hello", 80, 8), 1);
	assert.equal(desiredComposerRows("", 80, 8), 1);
});

test("desiredComposerRows: явные переводы строк", () => {
	assert.equal(desiredComposerRows("a\nb\nc", 80, 8), 3);
	assert.equal(desiredComposerRows("a\n\nc", 80, 8), 3);
	assert.equal(desiredComposerRows("a\nb\n", 80, 8), 3);
});

test("desiredComposerRows: длинный текст переносится по ширине", () => {
	// 50 символов при ширине 10 — ровно 5 визуальных строк.
	assert.equal(desiredComposerRows("x".repeat(50), 10, 8), 5);
	assert.equal(desiredComposerRows("one two three four five", 9, 8), 3);
});

test("desiredComposerRows: высота ограничена maxRows", () => {
	assert.equal(desiredComposerRows("line\n".repeat(20), 80, 8), 8);
	assert.equal(desiredComposerRows("x".repeat(500), 10, 8), 8);
	assert.equal(desiredComposerRows("x".repeat(500), 10, 100), 8);
});

test("desiredComposerRows: после очистки снова одна строка", () => {
	const grown = desiredComposerRows("first\nsecond\nthird", 80, 8);
	assert.equal(grown, 3);
	assert.equal(desiredComposerRows("", 80, 8), 1);
});

/** Композер: строки между верхней линией и нижней границей. */
function composerRows(screen: readonly string[]): number {
	const bottomBorder = screen.length - 3;
	for (let row = bottomBorder - 1; row >= 0; row -= 1) {
		const line = (screen[row] ?? "").trim();
		if (/^─{20,}$/.test(line)) return bottomBorder - row - 1;
	}
	return -1;
}

test("PTY: длинный ввод растит композер, submit возвращает 1 строку", { timeout: 90_000 }, async () => {
	const app = startPty({ cols: 100, rows: 34, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau");
		const grown = await app.waitFor((lines) => composerRows(lines) >= 2);
		assert.ok(composerRows(grown) >= 2, grown.join("\n"));
		assert.ok(grown[app.rows - 2]?.includes("deepseek/"), grown.join("\n"));
		assert.ok(grown[app.rows - 1]?.includes("MCP:"), grown.join("\n"));

		await app.key("enter");
		const reset = await app.waitFor((lines) => composerRows(lines) === 1 && lines[app.rows - 1]?.includes("MCP:"));
		assert.equal(composerRows(reset), 1, reset.join("\n"));
		assert.ok(reset[app.rows - 2]?.includes("deepseek/"), reset.join("\n"));
		assert.ok(reset[app.rows - 1]?.includes("MCP:"), reset.join("\n"));
	} finally {
		await app.close();
	}
});
