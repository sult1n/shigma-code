import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";
import { LONG_THINKING_TEXT } from "../src/backend/mock.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Ищет якорь в текущем вьюпорте, при необходимости прокручивая ленту. */
async function locateAnchor(
	app: ReturnType<typeof startPty>,
	needle: string,
): Promise<{ row: number; col: number } | undefined> {
	let spot = await app.find(needle);
	if (spot) return spot;
	for (let step = 0; step < 20; step += 1) {
		await app.key("pageup");
		await sleep(90);
		spot = await app.find(needle);
		if (spot) return spot;
	}
	for (let step = 0; step < 30; step += 1) {
		await app.key("pagedown");
		await sleep(90);
		spot = await app.find(needle);
		if (spot) return spot;
	}
	return undefined;
}

async function visibleThinkingBody(
	app: ReturnType<typeof startPty>,
): Promise<{ bar: number; text: string }[]> {
	for (let attempt = 0; attempt < 8; attempt += 1) {
		const screen = await app.lines();
		const start = screen.findIndex((line) => line.includes("✻ Thinking"));
		if (start >= 0) {
			const body: { bar: number; text: string }[] = [];
			for (let index = start + 1; index < screen.length; index += 1) {
				const line = screen[index]!;
				if (!line.includes("│")) break;
				const bar = line.indexOf("│");
				body.push({ bar, text: line.slice(bar + 1).replace(/[▀▄█]/g, "").trim() });
			}
			if (body.length > 0) return body;
		}
		await app.key("pageup");
	}
	throw new Error("Thinking body is not visible");
}

function assertWordWrapped(body: readonly { bar: number; text: string }[]): void {
	assert.ok(body.length > 1, `expected wrapped body, got ${body.length} line(s)`);
	const barColumn = body[0]!.bar;
	assert.ok(barColumn >= 2, `Thinking body must be indented, got col ${barColumn}`);
	const words = new Set(LONG_THINKING_TEXT.split(/\s+/));
	for (const line of body) {
		assert.equal(line.bar, barColumn, `left border jumped:\n${body.map((entry) => entry.text).join("\n")}`);
		for (const token of line.text.split(/\s+/)) {
			assert.ok(words.has(token), `word was split in Thinking: ${token}\n${line.text}`);
		}
	}
	assert.equal(body.map((line) => line.text).join(" "), LONG_THINKING_TEXT);
}

for (const [cols, rows] of [
	[80, 24],
	[100, 34],
] as const) {
	test(`Thinking ${cols}x${rows}: word wrap and one left border`, { timeout: 90_000 }, async () => {
		const app = startPty({
			cols,
			rows,
			cwd: CWD,
			delayScale: 0.1,
			extraEnv: { SHIGMA_MOCK_LONG_THINKING: "1" },
		});
		try {
			await app.waitForText("In short", 20_000);
			await app.key("ctrl+o");
			assert.ok(await locateAnchor(app, "✻ Thinking"), "✻ Thinking is not reachable");
			await app.key("ctrl+t");
			await sleep(250);
			assertWordWrapped(await visibleThinkingBody(app));
		} finally {
			await app.close();
		}
	});
}

test("transcript markers align and ask has exactly one Asked row", { timeout: 90_000 }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "shigma-layout-"));
	const log = join(dir, "response.jsonl");
	const app = startPty({
		cols: 120,
		rows: 36,
		cwd: CWD,
		delayScale: 0.01,
		extraEnv: { SHIGMA_MOCK_ASK: "tool", SHIGMA_MOCK_ASK_LOG: log },
	});
	try {
		await app.waitForText("Which database", 20_000);
		await sleep(150);
		await app.key("2");
		await app.waitFor((lines) => lines.some((line) => line.includes("ASK_RESPONSE") || line.includes("● Asked")), 10_000);
		// Ответ добавляется после выбора, но автоскролл может остаться выше.
		await app.key("end");
		await app.waitForText("● Asked", 10_000);
		// Завершённый ход свёрнут: раскрываем серию шагов перед поиском якорей.
		await app.key("ctrl+o");

		const anchors = ["> What", "✻ Thinking", "● Read", "● claudex", "● Asked"];
		const positions: { needle: string; col: number }[] = [];
		for (const needle of anchors) {
			const spot = await locateAnchor(app, needle);
			assert.ok(spot, `${needle} is not visible while scrolling`);
			positions.push({ needle, col: spot!.col });
		}
		const expected = positions[0]!.col;
		assert.ok(expected >= 1, `markers must be indented from the edge: ${JSON.stringify(positions)}`);
		for (const position of positions) {
			assert.equal(position.col, expected, `${position.needle} is not aligned: ${JSON.stringify(positions)}`);
		}

		// Внизу одновременно видны строка Asked и футер под ней.
		await app.key("end");
		const screen = await app.waitFor(
			(lines) => lines.some((line) => line.includes("● Asked")) && lines.some((line) => line.includes("└ shigma code")),
			10_000,
		);
		const footer = screen.find((line) => line.includes("└ shigma code"));
		assert.ok(footer, screen.join("\n"));
		assert.equal(footer!.indexOf("└ shigma code"), expected + 2, `footer is not aligned under the marker text:\n${screen.join("\n")}`);
		assert.equal(screen.filter((line) => line.includes("● Asked")).length, 1, screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("● Asked") && line.includes("Postgres")), screen.join("\n"));
	} finally {
		await app.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("ask cancel by Esc still produces exactly one Asked row", { timeout: 90_000 }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "shigma-layout-cancel-"));
	const log = join(dir, "response.jsonl");
	const app = startPty({
		cols: 120,
		rows: 36,
		cwd: CWD,
		delayScale: 0.01,
		extraEnv: { SHIGMA_MOCK_ASK: "tool", SHIGMA_MOCK_ASK_LOG: log },
	});
	try {
		await app.waitForText("Which database", 20_000);
		await sleep(150);
		await app.key("escape");
		const screen = await app.waitForText("● Asked", 10_000);
		assert.equal(screen.filter((line) => line.includes("● Asked")).length, 1, screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("skipped")), screen.join("\n"));
	} finally {
		await app.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("Thinking → assistant: ровно один отступ до/после Ctrl+T", { timeout: 60_000 }, async () => {
	const app = startPty({
		cols: 100,
		rows: 34,
		cwd: CWD,
		delayScale: 0.1,
		extraEnv: { SHIGMA_MOCK_THINKING_REPLY: "1" },
	});
	const blank = (line: string | undefined) => (line ?? "").replace(/[▀▄█]/g, "").trim() === "";
	const rows = (screen: readonly string[]) => {
		const prompt = Math.max(0, screen.findIndex((line) => line.includes("> скажи прикольно")));
		const header = screen.findIndex((line, index) => index > prompt && line.includes("Thinking ·"));
		const answer = screen.findIndex((line) => line.includes("● Держи"));
		const quote = screen.findIndex((line) => line.includes("> Лучший код"));
		const paragraph = screen.findIndex((line) => line.includes("А если серьёзно"));
		const footer = screen.findIndex(
			(line, index) => index > (paragraph >= 0 ? paragraph : prompt) && line.includes("└ shigma code"),
		);
		return { header, answer, quote, paragraph, footer };
	};
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("скажи прикольно");
		await app.key("enter");
		await app.waitForText("А если серьёзно", 10_000);
		await app.waitForText("context", 5_000);
		await app.key("end");
		await sleep(120);

		let screen = await app.lines();
		let spot = rows(screen);
		assert.ok(spot.header >= 0 && spot.answer > spot.header, screen.join("\n"));
		assert.equal(spot.answer, spot.header + 2, `collapsed Thinking → answer needs one blank:\n${screen.join("\n")}`);
		assert.ok(blank(screen[spot.header + 1]), `Thinking → answer needs a blank row:\n${screen.join("\n")}`);
		assert.equal(spot.quote, spot.answer + 2, `answer → blockquote needs one blank:\n${screen.join("\n")}`);
		assert.equal(spot.paragraph, spot.footer - 1, `footer adjoins the answer:\n${screen.join("\n")}`);
		assert.ok(blank(screen[spot.paragraph - 1]), `blockquote → paragraph needs one blank:\n${screen.join("\n")}`);

		await app.key("ctrl+t");
		await sleep(250);
		screen = await app.lines();
		spot = rows(screen);
		const body = screen.findIndex((line) => line.includes("│") && line.includes("short joke"));
		assert.ok(body > spot.header, `expanded Thinking body is missing:\n${screen.join("\n")}`);
		assert.equal(spot.answer, body + 2, `expanded Thinking → answer needs one blank:\n${screen.join("\n")}`);
		assert.ok(blank(screen[body + 1]), `expanded Thinking → answer needs a blank row:\n${screen.join("\n")}`);

		await app.key("ctrl+t");
		await sleep(250);
		screen = await app.lines();
		spot = rows(screen);
		assert.ok(!screen.some((line) => line.includes("short joke")), `Thinking collapsed again:\n${screen.join("\n")}`);
		assert.equal(spot.answer, spot.header + 2, `collapsed Thinking → answer keeps one blank:\n${screen.join("\n")}`);
	} finally {
		await app.close();
	}
});
