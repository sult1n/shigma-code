import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

/** Gen Bar: строка со спиннером/Thinking/Retrying. */
function generationLine(lines: readonly string[]): string | undefined {
	return lines.find((line) => /^(?:[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] )?(?:Thinking|Generating|Running|Retrying)/.test(line));
}

test("PTY: retry виден в Gen Bar, ошибка остаётся в ленте, верхняя черта на месте", { timeout: 60_000 }, async () => {
	const app = startPty({ cols: 100, rows: 34, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("retry-fail");
		await app.key("enter");

		let screen = await app.waitForText("Retrying (1/3)", 8_000);
		const retryLine = screen.find((line) => line.includes("Retrying (1/3)"));
		assert.ok(retryLine, screen.join("\n"));
		assert.ok(retryLine.includes("Connection timeout"), retryLine);
		assert.ok(retryLine.includes("esc to cancel"), retryLine);
		assert.ok(!screen.some((line) => /Thinking\.\.\. \(/.test(line)), "застывший Thinking не должен оставаться");

		screen = await app.waitForText("● Error: Connection timeout", 8_000);
		assert.ok(!generationLine(screen), `Gen Bar должен исчезнуть:\n${screen.join("\n")}`);

		const error = await app.find("● Error: Connection timeout");
		assert.ok(error, screen.join("\n"));
		assert.equal(await app.fgAt(error.row, error.col), 0xce7f87, "ошибка должна быть цветом --warn");

		const promptRow = screen.findIndex((line) => /^\s*>\s*$/.test(line));
		assert.ok(promptRow > 0, `композер не найден:\n${screen.join("\n")}`);
		const rule = screen[promptRow - 1] ?? "";
		assert.match(rule.trim(), /^─{40,}$/, `над > должна быть верхняя черта:\n${screen.join("\n")}`);
	} finally {
		await app.close();
	}
});

test("PTY: сообщение во время retry ставится в очередь, а не падает с Agent is already processing", { timeout: 60_000 }, async () => {
	const app = startPty({ cols: 100, rows: 34, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("retry-fail");
		await app.key("enter");
		await app.waitForText("Retrying (1/3)", 8_000);

		await app.type("queued while retrying");
		await app.key("enter");
		const screen = await app.waitForText("Queued — will send after this turn", 4_000);
		assert.ok(!screen.some((line) => line.includes("Agent is already processing")), screen.join("\n"));
	} finally {
		await app.close();
	}
});
