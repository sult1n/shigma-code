import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty, sleep } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));
const THINKING_STARS = new Set(["·", "✢", "✳", "✶", "✻", "✽"]);
const SUBAGENT_SPINNERS = new Set(["◐", "◓", "◑", "◒"]);
const ACCENT = 0xe07557;
const RULE = 0x343432;
const SUCCESS = 0x5cdb7a;
const FG = 0xfafbf8;
const USER_BG = 0x3e3e3e;

test("animations: Thinking star rotates orange and body keeps vertical rule", { timeout: 40_000 }, async () => {
	const app = startPty({
		cols: 120,
		rows: 36,
		cwd: CWD,
		delayScale: 1,
		extraEnv: {
			SHIGMA_MOCK_STALL: "1",
			SHIGMA_STREAM_STALL_WARN_MS: "60000",
			SHIGMA_STREAM_STALL_ABORT_MS: "120000",
		},
	});
	try {
		await app.waitForText("MCP:", 15_000);
		await app.type("rotate star");
		await app.key("enter");
		const first = await app.waitFor(
			(lines) => lines.some((line) => /[·✢✳✶✻✽] Thinking ·/.test(line)),
			10_000,
		);
		const headerRow = first.findIndex((line) => /[·✢✳✶✻✽] Thinking ·/.test(line));
		const headerLine = first[headerRow]!;
		const match = /[·✢✳✶✻✽] Thinking/.exec(headerLine)!;
		assert.equal(await app.fgAt(headerRow, match.index), ACCENT, "Thinking star must be orange accent");

		const seen = new Set<string>();
		for (let step = 0; step < 20; step += 1) {
			const lines = await app.lines();
			const line = lines.find((entry) => /[·✢✳✶✻✽] Thinking ·/.test(entry));
			const glyph = line?.match(/[·✢✳✶✻✽]/)?.[0];
			if (glyph) seen.add(glyph);
			await sleep(60);
		}
		assert.ok(seen.size >= 3, `expected rotating stars, saw ${[...seen].join("")}`);
		assert.ok([...seen].every((glyph) => THINKING_STARS.has(glyph)), [...seen].join(""));

		// Раскрываем Thinking: слева от тела остаётся вертикальная линия.
		await app.key("ctrl+t");
		const bodyScreen = await app.waitForText("started but then provider went silent", 10_000);
		const bodyLine = bodyScreen.find((line) => line.includes("started but then provider went silent"))!;
		assert.ok(bodyLine.includes("│"), `Thinking body must keep its left vertical rule: ${bodyLine}`);
		assert.ok(bodyLine.trimStart().startsWith("│"), bodyLine);

		// Отмена фиксирует статичный ✻.
		await app.key("shift+escape");
		const frozen = await app.waitFor(
			(lines) =>
				lines.some((line) => line.includes("✻ Thinking")) &&
				!lines.some((line) => /[·✢✳✶✽] Thinking ·/.test(line)) &&
				!lines.some((line) => line.includes("esc to cancel")),
			10_000,
		);
		assert.ok(frozen.some((line) => line.includes("✻ Thinking")), frozen.join("\n"));
	} finally {
		await app.close();
	}
});

test("animations: /settings changes Animation speed and persists to config.json", { timeout: 40_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-anim-settings-"));
	const app = startPty({
		cols: 120,
		rows: 36,
		cwd: CWD,
		delayScale: 0.1,
		extraEnv: { XDG_CONFIG_HOME: root },
	});
	try {
		await app.waitForText("MCP:", 15_000);
		await app.type("/settings");
		await app.key("enter");
		const opened = await app.waitForText("Animation speed", 10_000);
		assert.ok(opened.some((line) => line.includes("Animation speed") && line.includes("0.60x")), opened.join("\n"));

		await app.type("anim");
		await app.waitFor((lines) => lines.some((line) => line.includes("Animation speed") && line.includes("0.60x")), 5_000);
		await app.key("right");
		const changed = await app.waitFor((lines) => lines.some((line) => line.includes("Animation speed") && line.includes("1.00x")), 5_000);
		assert.ok(changed.some((line) => line.includes("1.00x")), changed.join("\n"));
		const saved = JSON.parse(readFileSync(join(root, "shigma-code", "config.json"), "utf8")) as { animationSpeed?: number };
		assert.equal(saved.animationSpeed, 1);
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("animations: running tool dot pulses, completion flashes summary --success then returns --fg", { timeout: 40_000 }, async () => {
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 2 });
	try {
		await app.waitForText("MCP:", 15_000);
		const pulseColors = new Set<number>();
		let flashed = false;
		const started = Date.now();
		while (Date.now() - started < 15_000) {
			const lines = await app.lines();
			const row = lines.findIndex((line) => /^\s*● Read/.test(line));
			if (row >= 0) {
				const line = lines[row]!;
				const dotCol = line.indexOf("●");
				const labelCol = line.indexOf("Read");
				const dotColor = await app.fgAt(row, dotCol);
				const labelColor = await app.fgAt(row, labelCol);
				if (!flashed && dotColor !== undefined) pulseColors.add(dotColor);
				if (labelColor === SUCCESS) {
					flashed = true;
					break;
				}
			}
			await sleep(20);
		}
		assert.ok(flashed, "completed tool summary must flash --success");
		assert.ok(pulseColors.size >= 1, "running tool dot must be observable");

		await sleep(550);
		const later = await app.lines();
		const row = later.findIndex((line) => /^\s*● Read/.test(line));
		assert.ok(row >= 0, later.join("\n"));
		const line = later[row]!;
		assert.equal(await app.fgAt(row, line.indexOf("Read")), FG, "tool summary returns to --fg after flash");
		assert.equal(await app.fgAt(row, line.indexOf("●")), SUCCESS, "completed tool dot stays --success");
	} finally {
		await app.close();
	}
});

test("animations: subagent spinners cycle in inspector tab and expanded list", { timeout: 60_000 }, async () => {
	const app = startPty({
		cols: 120,
		rows: 36,
		cwd: CWD,
		delayScale: 1,
		extraEnv: { SHIGMA_MOCK_ACTIVITY: "1" },
	});
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("animate agents");
		await app.key("enter");
		await app.waitFor((lines) => lines.some((line) => /[◐◓◑◒] 2 agents/.test(line)), 15_000);

		const tabGlyphs = new Set<string>();
		for (let step = 0; step < 14; step += 1) {
			const lines = await app.lines();
			const line = lines.find((entry) => /[◐◓◑◒] 2 agents/.test(entry));
			const glyph = line?.match(/[◐◓◑◒]/)?.[0];
			if (glyph) tabGlyphs.add(glyph);
			await sleep(60);
		}
		assert.ok(tabGlyphs.size >= 2, `tab spinner must animate, saw ${[...tabGlyphs].join("")}`);
		assert.ok([...tabGlyphs].every((glyph) => SUBAGENT_SPINNERS.has(glyph)));

		const tabScreen = await app.waitFor((lines) => lines.some((line) => /[◐◓◑◒] 2 agents/.test(line)), 5_000);
		const tabRow = tabScreen.findIndex((line) => /[◐◓◑◒] 2 agents/.test(line));
		const tabCol = /[◐◓◑◒] 2 agents/.exec(tabScreen[tabRow]!)!.index;
		await app.click(tabCol + 1, tabRow + 1);
		const expanded = await app.waitFor(
			(lines) => lines.some((line) => line.includes("explore")) && lines.some((line) => line.includes("coder")),
			10_000,
		);
		for (const name of ["explore", "coder"]) {
			const row = expanded.find((line) => line.includes(name));
			assert.ok(row, expanded.join("\n"));
			assert.match(row!, /[◐◓◑◒]/, `active subagent row must use spinner: ${row}`);
		}
	} finally {
		await app.close();
	}
});

test("animations: Ctrl+Up prompt jump highlights user plate for ~420ms", { timeout: 40_000 }, async () => {
	const app = startPty({
		cols: 120,
		rows: 36,
		cwd: CWD,
		delayScale: 0.1,
		extraEnv: { SHIGMA_MOCK_STEPS: "1" },
	});
	try {
		await app.waitForText("MCP:", 15_000);
		await app.type("first prompt");
		await app.key("enter");
		await app.waitForText("> first prompt", 10_000);
		await sleep(300);
		await app.type("second prompt");
		await app.key("enter");
		await app.waitForText("> second prompt", 10_000);
		await sleep(300);

		await app.key("ctrl+up");
		const jumped = await app.waitForText("> second prompt", 5_000);
		const row = jumped.findIndex((line) => line.includes("> second prompt"));
		const col = jumped[row]!.indexOf("> second prompt");
		assert.equal(await app.bgAt(row, col), ACCENT, "selected prompt has left accent strip");
		const tinted = await app.bgAt(row, col + 5);
		assert.ok(tinted !== undefined && tinted !== USER_BG && tinted !== 0x111111, `prompt plate must be tinted, got ${tinted}`);

		await sleep(520);
		const after = await app.lines();
		const afterRow = after.findIndex((line) => line.includes("> second prompt"));
		assert.ok(afterRow >= 0, after.join("\n"));
		const afterCol = after[afterRow]!.indexOf("> second prompt");
		assert.equal(await app.bgAt(afterRow, afterCol), USER_BG, "left accent returns to userBg");
		assert.equal(await app.bgAt(afterRow, afterCol + 5), USER_BG, "plate background returns to userBg");
	} finally {
		await app.close();
	}
});

test("animations: Shift+Esc smoothly fades composerTopRule from --warn to --rule", { timeout: 40_000 }, async () => {
	const app = startPty({
		cols: 100,
		rows: 34,
		cwd: CWD,
		delayScale: 1,
		extraEnv: {
			SHIGMA_MOCK_STALL: "1",
			SHIGMA_STREAM_STALL_WARN_MS: "60000",
			SHIGMA_STREAM_STALL_ABORT_MS: "120000",
		},
	});
	try {
		await app.waitForText("MCP:", 15_000);
		await app.type("cancel me");
		await app.key("enter");
		await app.waitForText("Thinking...", 10_000);
		await app.key("shift+escape");
		const during = await app.lines();
		const promptRow = during.findIndex((line) => /^\s*>\s*$/.test(line));
		assert.ok(promptRow > 0, during.join("\n"));
		const ruleRow = promptRow - 1;
		assert.match(during[ruleRow]!.trim(), /^─{20,}$/);
		const initialColor = await app.fgAt(ruleRow, 0);
		assert.ok(initialColor !== undefined && initialColor !== RULE, `composerTopRule must flash warm on Shift+Esc, got ${initialColor}`);
		await sleep(110);
		const midScreen = await app.lines();
		const midPromptRow = midScreen.findIndex((line) => /^\s*>\s*$/.test(line));
		const midRuleRow = midPromptRow - 1;
		const midColor = await app.fgAt(midRuleRow, 0);
		assert.ok(
			midColor !== undefined && midColor !== initialColor && midColor !== RULE,
			`expected intermediate fade color, got ${midColor}`,
		);
		await sleep(700);
		const after = await app.lines();
		const afterPromptRow = after.findIndex((line) => /^\s*>\s*$/.test(line));
		assert.ok(afterPromptRow > 0, after.join("\n"));
		const afterRuleRow = afterPromptRow - 1;
		assert.match(after[afterRuleRow]!.trim(), /^─{20,}$/);
		assert.equal(await app.fgAt(afterRuleRow, 0), RULE, "composerTopRule returns to --rule");
	} finally {
		await app.close();
	}
});
