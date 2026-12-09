import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";
import { encodeSessionCwd } from "../src/features/management/services/session-store.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

function sessionFixture(): string {
	const root = mkdtempSync(join(tmpdir(), "shigma-menu-"));
	return root;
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

function clean(line: string): string {
	return line.replace(/[▀▄█]/g, "").trim();
}

function isRule(line: string): boolean {
	return /^─+$/.test(clean(line));
}

/** Правило должно начинаться в колонке 0 и доходить до последней колонки. */
function assertFullWidthRule(line: string, width: number, label: string): void {
	assert.equal(line[0], "─", `${label} must start at x=0 (len=${line.length}):\n${line}`);
	assert.equal(line[width - 1], "─", `${label} must reach x=${width - 1} (len=${line.length}):\n${line}`);
}

function assertSheetRules(app: ReturnType<typeof startPty>, screen: readonly string[], header: string): void {
	const hintRow = screen.findIndex((line) => line.includes("↑/↓"));
	assert.ok(hintRow > 0, `footer hint missing:\n${screen.join("\n")}`);
	const footerRuleRow = hintRow - 1;
	assert.ok(isRule(screen[footerRuleRow] ?? ""), `sheet footer rule missing:\n${screen.join("\n")}`);
	assertFullWidthRule(screen[footerRuleRow]!, app.cols, "sheet footer rule");
	const top = sheetTop(screen, header);
	assertFullWidthRule(screen[top]!, app.cols, "sheet top accent");
}

function assertComposerGap(screen: readonly string[], hint: string): number {
	const footerRow = screen.findIndex((line) => line.includes(hint));
	assert.ok(footerRow >= 0, `${hint} is not visible:\n${screen.join("\n")}`);
	const ruleRow = screen.findIndex((line, index) => index >= footerRow && isRule(line));
	assert.equal(ruleRow, footerRow + 1, `composer rule must be exactly one row below ${hint}:\n${screen.join("\n")}`);
	const glyph = clean(screen[ruleRow]!);
	assert.match(glyph, /^─+$/, `composer rule must be a normal U+2500 line:\n${screen.join("\n")}`);
	return ruleRow;
}

async function assertComposerSurface(
	app: ReturnType<typeof startPty>,
	screen: readonly string[],
	hint: string,
): Promise<void> {
	const ruleRow = assertComposerGap(screen, hint);
	const footerRow = screen.findIndex((line) => line.includes(hint));
	assert.equal(await app.bgAt(footerRow, 4), 0x111111, `sheet footer must use bg:\n${screen.join("\n")}`);
	assert.equal(await app.bgAt(ruleRow, 4), 0x111111, `composer rule cell must use bg:\n${screen.join("\n")}`);
	assertFullWidthRule(screen[ruleRow]!, app.cols, "composer rule");
}

function sheetTop(screen: readonly string[], header: string): number {
	const headerRow = screen.findIndex((line) => line.includes(header));
	assert.ok(headerRow > 0, `${header} is not visible:\n${screen.join("\n")}`);
	assert.ok(isRule(screen[headerRow - 1] ?? ""), `sheet top accent line is not above ${header}:\n${screen.join("\n")}`);
	return headerRow - 1;
}

function bodyRows(screen: readonly string[], hint: string): number {
	const hintRow = screen.findIndex((line) => line.includes(hint));
	assert.ok(hintRow > 0, screen.join("\n"));
	const ruleRow = hintRow - 1;
	assert.ok(isRule(screen[ruleRow] ?? ""), screen.join("\n"));
	const filterRow = screen.findIndex((line) => line.includes("> filter..."));
	assert.ok(filterRow > 0, screen.join("\n"));
	return ruleRow - filterRow;
}

test("/sessions 0 items: empty picker has no gap before composer", { timeout: 90_000 }, async () => {
	const root = sessionFixture();
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1, extraEnv: { PI_CODING_AGENT_DIR: root } });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/resume");
		await app.key("enter");
		const screen = await app.waitForText("No sessions found", 20_000);
		assert.ok(screen.some((line) => line.includes("Sessions")), screen.join("\n"));
		await assertComposerSurface(app, screen, "↑/↓ select");
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("/models: compact body, stable sheet top, no gap before composer", { timeout: 90_000 }, async () => {
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/model");
		await app.key("enter");
		const screen = await app.waitForText("Source", 20_000);
		assert.ok(screen.some((line) => line.includes("Models")), screen.join("\n"));
		assert.ok(bodyRows(screen, "↑/↓ select") <= 5, `body is too tall:\n${screen.join("\n")}`);
		assertSheetRules(app, screen, "Models ");
		const previewRow = screen.findIndex((line) => line.includes("Thinking"));
		assert.ok(previewRow > 0, screen.join("\n"));
		assert.equal(await app.bgAt(previewRow, 60), 0x111111, `preview pane must use bg:\n${screen.join("\n")}`);
		await assertComposerSurface(app, screen, "↑/↓ select");
		const top = sheetTop(screen, "Models ");
		await app.key("down");
		await new Promise((resolve) => setTimeout(resolve, 200));
		const after = await app.lines();
		assert.equal(sheetTop(after, "Models "), top, `sheet top moved after ↓:\n${after.join("\n")}`);
	} finally {
		await app.close();
	}
});

test("/sessions 1 item: compact body and no gap before composer", { timeout: 90_000 }, async () => {
	const root = sessionFixture();
	writeSession(root, "only", "2026-12-02T12:00:00.000Z", "Only session prompt");
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1, extraEnv: { PI_CODING_AGENT_DIR: root } });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/resume");
		await app.key("enter");
		const screen = await app.waitForText("Directory", 20_000);
		assert.ok(screen.some((line) => line.includes("Sessions")), screen.join("\n"));
		assert.ok(bodyRows(screen, "↑/↓ select") <= 5, `body is too tall for 1 item:\n${screen.join("\n")}`);
		assertSheetRules(app, screen, "Sessions ");
		const filterRow = screen.findIndex((line) => line.includes("> filter..."));
		const selectedRow = screen.findIndex((line, index) => index > filterRow && line.includes("▸"));
		assert.ok(filterRow > 0 && selectedRow > filterRow, screen.join("\n"));
		assert.notEqual(await app.bgAt(filterRow, 4), 0x111111, `filter row must be separately banded:\n${screen.join("\n")}`);
		assert.notEqual(await app.bgAt(filterRow, 4), 0x3e3e3e, `filter row must not become the selection:\n${screen.join("\n")}`);
		assert.equal(await app.bgAt(selectedRow, 4), 0x3e3e3e, `selected row must use userBg:\n${screen.join("\n")}`);
		await assertComposerSurface(app, screen, "↑/↓ select");
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("/sessions 2 items: body height is the max preview and does not jump on ↓", { timeout: 90_000 }, async () => {
	const root = sessionFixture();
	writeSession(root, "a", "2026-12-02T12:00:00.000Z", "short prompt");
	writeSession(
		root,
		"b",
		"2026-12-01T12:00:00.000Z",
		"A much longer prompt that should wrap across many preview lines and force the tallest preview to define the sheet body height without moving when the cursor moves between the two rows.",
	);
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1, extraEnv: { PI_CODING_AGENT_DIR: root } });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/resume");
		await app.key("enter");
		const screen = await app.waitForText("Directory", 20_000);
		const top = sheetTop(screen, "Sessions ");
		await app.key("down");
		await new Promise((resolve) => setTimeout(resolve, 250));
		const after = await app.lines();
		assert.equal(sheetTop(after, "Sessions "), top, `sheet top moved after ↓:\n${after.join("\n")}`);
		await assertComposerSurface(app, after, "↑/↓ select");
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("/ autocomplete: hint sits exactly above the composer rule", { timeout: 90_000 }, async () => {
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/");
		const screen = await app.waitForText("Tab complete · Enter run · Esc hide", 10_000);
		await assertComposerSurface(app, screen, "Tab complete · Enter run · Esc hide");
	} finally {
		await app.close();
	}
});

test("/sessions 80x24: hidden preview does not reserve body rows", { timeout: 90_000 }, async () => {
	const root = sessionFixture();
	writeSession(root, "only", "2026-12-02T12:00:00.000Z", "Only session prompt");
	const app = startPty({ cols: 80, rows: 24, cwd: CWD, delayScale: 0.1, extraEnv: { PI_CODING_AGENT_DIR: root } });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/resume");
		await app.key("enter");
		const screen = await app.waitForText("Sessions", 20_000);
		assert.equal(bodyRows(screen, "↑/↓ select"), 2, `1 item must use exactly filter + row, without a blank line:\n${screen.join("\n")}`);
		assertComposerGap(screen, "↑/↓ select");
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("Alt+P dismisses autocomplete so the sheet footer touches the composer", { timeout: 90_000 }, async () => {
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/");
		await app.waitForText("Tab complete · Enter run · Esc hide", 10_000);
		await app.key("alt+p");
		const screen = await app.waitForText("Models", 10_000);
		assert.ok(!screen.some((line) => line.includes("Tab complete · Enter run · Esc hide")), screen.join("\n"));
		assertComposerGap(screen, "↑/↓ select");
	} finally {
		await app.close();
	}
});

test("/sessions 0 items 80x24: no blank row between sheet footer and composer", { timeout: 90_000 }, async () => {
	const root = sessionFixture();
	const app = startPty({ cols: 80, rows: 24, cwd: CWD, delayScale: 0.1, extraEnv: { PI_CODING_AGENT_DIR: root } });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/resume");
		await app.key("enter");
		const screen = await app.waitForText("No sessions found", 20_000);
		assert.equal(bodyRows(screen, "↑/↓ select"), 2, `empty picker must be filter + empty row:\n${screen.join("\n")}`);
		assertComposerGap(screen, "↑/↓ select");
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("/models 80x24: no blank row between sheet footer and composer", { timeout: 90_000 }, async () => {
	const app = startPty({ cols: 80, rows: 24, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/model");
		await app.key("enter");
		const screen = await app.waitForText("Models", 20_000);
		assert.equal(bodyRows(screen, "↑/↓ select"), 3, `2 items must use exactly filter + 2 rows:\n${screen.join("\n")}`);
		assertComposerGap(screen, "↑/↓ select");
	} finally {
		await app.close();
	}
});

test("/mcp 0 servers 80x24: no blank row between sheet footer and composer", { timeout: 90_000 }, async () => {
	const app = startPty({ cols: 80, rows: 24, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/mcp");
		await app.key("enter");
		const screen = await app.waitForText("No MCP servers configured", 20_000);
		assert.equal(bodyRows(screen, "↑/↓ select"), 2, `empty MCP picker must be filter + empty row:\n${screen.join("\n")}`);
		assertSheetRules(app, screen, "MCP ");
		const emptyRow = screen.findIndex((line) => line.includes("No MCP servers configured"));
		assert.ok(emptyRow > 0, screen.join("\n"));
		assert.equal(screen[emptyRow]!.indexOf("No MCP servers configured"), 1, `empty text must keep the 1-space body indent:\n${screen.join("\n")}`);
		const hintRow = screen.findIndex((line) => line.includes("↑/↓ select"));
		const top = sheetTop(screen, "MCP ");
		assert.ok(!screen.slice(top + 1, hintRow).some((line) => line.includes("│")), `empty MCP must not draw a split divider:\n${screen.join("\n")}`);
		await assertComposerSurface(app, screen, "↑/↓ select");
	} finally {
		await app.close();
	}
});

test("/thinking 80x24: no blank row between sheet footer and composer", { timeout: 90_000 }, async () => {
	const app = startPty({ cols: 80, rows: 24, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/thinking");
		await app.key("enter");
		const screen = await app.waitForText("Thinking", 20_000);
		assertComposerGap(screen, "↑/↓ — select");
	} finally {
		await app.close();
	}
});
