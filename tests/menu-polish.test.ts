import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";
import { encodeSessionCwd } from "../src/features/management/services/session-store.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));
const BG = 0x111111;
const USER_BG = 0x3e3e3e;

function sessionFixture(): string {
	return mkdtempSync(join(tmpdir(), "shigma-menu-polish-"));
}

function writeSession(root: string, id: string, at: string, prompt: string): void {
	const dir = join(root, "sessions", encodeSessionCwd(CWD));
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, `${id}.jsonl`),
		`${[
			JSON.stringify({ type: "session", id, cwd: CWD, timestamp: at }),
			JSON.stringify({ type: "message", timestamp: at, message: { role: "user", content: [{ type: "text", text: prompt }] } }),
		].join("\n")}\n`,
	);
}

function isRule(line: string): boolean {
	return /^─+$/.test(line.trim());
}

function assertFullWidthRule(line: string, width: number, label: string): void {
	assert.equal(line[0], "─", `${label} must start at x=0:\n${line}`);
	assert.equal(line[width - 1], "─", `${label} must reach x=${width - 1}:\n${line}`);
}

function sheetTop(screen: readonly string[], header: string): number {
	const headerRow = screen.findIndex((line) => line.includes(header));
	assert.ok(headerRow > 0, `${header} is not visible:\n${screen.join("\n")}`);
	assert.ok(isRule(screen[headerRow - 1] ?? ""), `sheet top accent is not above ${header}:\n${screen.join("\n")}`);
	return headerRow - 1;
}

test("menu polish: empty MCP has aligned text, full-width rules and no divider", { timeout: 90_000 }, async () => {
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/mcp");
		await app.key("enter");
		const screen = await app.waitForText("No MCP servers configured", 20_000);
		const text = screen.join("\n");
		const hintRow = screen.findIndex((line) => line.includes("↑/↓ select"));
		assert.ok(hintRow > 0, text);
		const footerRuleRow = hintRow - 1;
		assert.ok(isRule(screen[footerRuleRow] ?? ""), text);
		assertFullWidthRule(screen[footerRuleRow]!, app.cols, "sheet footer rule");
		const top = sheetTop(screen, "MCP ");
		assertFullWidthRule(screen[top]!, app.cols, "sheet top accent");
		const emptyRow = screen.findIndex((line) => line.includes("No MCP servers configured"));
		assert.ok(emptyRow > 0, text);
		assert.equal(screen[emptyRow]!.indexOf("No MCP servers configured"), 1, `empty text must keep the 1-space indent:\n${text}`);
		assert.ok(
			!screen.slice(top + 1, hintRow).some((line) => line.includes("│")),
			`empty MCP must not draw a lone split divider:\n${text}`,
		);
	} finally {
		await app.close();
	}
});

test("menu polish: session filter uses neutral bg while the selected row keeps userBg", { timeout: 90_000 }, async () => {
	const root = sessionFixture();
	writeSession(root, "only", "2026-12-02T12:00:00.000Z", "Only session prompt");
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1, extraEnv: { PI_CODING_AGENT_DIR: root } });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/resume");
		await app.key("enter");
		const screen = await app.waitForText("Directory", 20_000);
		const text = screen.join("\n");
		const filterRow = screen.findIndex((line) => line.includes("> filter..."));
		const selectedRow = screen.findIndex((line, index) => index > filterRow && line.includes("▸"));
		assert.ok(filterRow > 0 && selectedRow > filterRow, text);
		// Полоса фильтра — собственный mix(bg,userBg), отличный и от --bg,
		// и от выбранной строки.
		assert.notEqual(await app.bgAt(filterRow, 4), BG, `filter row must be visibly banded:\n${text}`);
		assert.notEqual(await app.bgAt(filterRow, 4), USER_BG, `filter row must not become the selection:\n${text}`);
		assert.equal(await app.bgAt(selectedRow, 4), USER_BG, `selected row must keep userBg:\n${text}`);
		assert.notEqual(await app.bgAt(filterRow, 4), await app.bgAt(selectedRow, 4), text);
		// Дата не должна ломаться middle-ellipsis из-за неверной ширины body.
		assert.ok(text.includes("2026-12-02 12:00"), `session date must stay intact:\\n${text}`);

		// The split divider is continuous over the whole body, not just its text rows.
		const top = sheetTop(screen, "Sessions ");
		const hintRow = screen.findIndex((line) => line.includes("↑/↓ select"));
		const footerRuleRow = hintRow - 1;
		assertFullWidthRule(screen[footerRuleRow]!, app.cols, "sheet footer rule");
		const bodyRows = screen.slice(top + 2, footerRuleRow);
		const dividerRow = bodyRows.find((line) => line.includes("│"));
		assert.ok(dividerRow, `split divider is missing:\n${text}`);
		const dividerCol = dividerRow.indexOf("│");
		for (let row = top + 2; row < footerRuleRow; row += 1) {
			assert.equal(screen[row]![dividerCol], "│", `split divider must run the full body height at row ${row}:\n${text}`);
		}
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("menu polish: autocomplete spans the terminal and joins the composer rule", { timeout: 90_000 }, async () => {
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/");
		const screen = await app.waitForText("Tab complete · Enter run · Esc hide", 10_000);
		const text = screen.join("\n");
		const footerRow = screen.findIndex((line) => line.includes("Tab complete · Enter run · Esc hide"));
		assert.ok(footerRow > 0, text);

		const itemRow = screen.findIndex((line) => line.includes("/models"));
		assert.ok(itemRow > 0, `autocomplete items are missing:\n${text}`);
		const topRuleRow = itemRow - 1;
		assertFullWidthRule(screen[topRuleRow]!, app.cols, "autocomplete top rule");

		// Верхняя линия теперь во всю ширину, левая accent-полоса начинается
		// строкой ниже и не перекрывает угол.
		assert.equal(screen[itemRow]![0], "│", `left accent must sit at x=0:\n${text}`);
		assert.equal(screen[footerRow]![0], "│", `left accent must reach the footer:\n${text}`);
		assert.equal(await app.bgCount(footerRow, BG), app.cols, `autocomplete footer must be opaque:\n${text}`);
		assert.equal(await app.bgCount(topRuleRow + 1, USER_BG), app.cols - 1, `selected autocomplete row must be opaque full width:\n${text}`);

		const composerRow = footerRow + 1;
		assert.ok(isRule(screen[composerRow] ?? ""), `composer rule must sit directly below the popup:\n${text}`);
		assertFullWidthRule(screen[composerRow]!, app.cols, "composer rule");
	} finally {
		await app.close();
	}
});
