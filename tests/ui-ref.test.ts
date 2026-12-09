import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));
const USER_BG = 0x3e3e3e;

function hasCyrillic(text: string): boolean {
	return /[\u0400-\u04FF]/.test(text);
}

test("UI reference: assistant marker, user plate rows, markdown, no raw text", { timeout: 90_000 }, async () => {
	const app = startPty({ cols: 120, rows: 40, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		const screen = await app.waitForText("1.2k / 128k context");
		const text = screen.join("\n");

		// Assistant marker on the first answer line.
		assert.ok(screen.some((line) => line.includes("● claudex launches")), text);
		// User prompt plate anchors with > and has user-bg exactly on its text row.
		const userRow = screen.findIndex((line) => line.includes("> What is claudex"));
		assert.ok(userRow > 0, text);
		assert.ok((await app.bgCount(userRow, USER_BG)) > 0, "user row background");
		assert.ok((await app.bgCount(userRow - 1, USER_BG)) > 0, "one row of top padding background");
		assert.ok((await app.bgCount(userRow + 1, USER_BG)) > 0, "one row of bottom padding background");
		assert.equal(await app.bgCount(userRow - 2, USER_BG), 0, "no second top padding row");
		assert.equal(await app.bgCount(userRow + 2, USER_BG), 0, "no second bottom padding row");

		// Markdown: no raw table separators, fences or inline backticks.
		assert.ok(!text.includes("|---|"), text);
		assert.ok(!text.includes("| Tool |"), text);
		assert.ok(!text.includes("```"), text);
		assert.ok(!text.includes("`"), text);
		assert.ok(screen.some((line) => line.includes("claudex launches Claude Code")), text);
		assert.ok(screen.some((line) => line.includes("Tool") && line.includes("What it does")), text);
		assert.ok(screen.some((line) => line.includes("┌") && line.includes("┬")), "table has a top border");
		assert.ok(screen.some((line) => line.includes("└") && line.includes("┴")), "table has a bottom border");
		assert.ok(screen.some((line) => line.includes("└ shigma code")), "footer agent is shigma code");
		assert.ok(!text.includes("└ build"), text);

		// No Cyrillic UI chrome or sample content, no extension widget stub.
		assert.ok(!hasCyrillic(text), text);
		assert.ok(!text.includes("extension widget"), text);
	} finally {
		await app.close();
	}
});

test("UI reference: autocomplete footer and borderless style", { timeout: 60_000 }, async () => {
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/");
		const screen = await app.waitFor((lines) => lines.some((line) => line.includes("Tab complete · Enter run · Esc hide")));
		const text = screen.join("\n");
		assert.ok(screen.some((line) => /\d+\/\d+ ↑ ↓/.test(line)), text);
		// У markdown-таблиц теперь есть сетка; рамок меню по-прежнему нет.
		const withoutTable = text.split("\n").filter((line) => !/[┬┴┼]/.test(line)).join("\n");
		assert.ok(!/[┌┐└┘]/.test(withoutTable.replace(/└ shigma code[^\n]*/g, "")), text);
		assert.ok(!hasCyrillic(text), text);
	} finally {
		await app.close();
	}
});
