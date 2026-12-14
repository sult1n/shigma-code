import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

const THEMES = [
	{ name: "paper-light", bg: 0xf7f6f2, fg: 0x1f1f1c, userBg: 0xe7e4dc, muted: 0x6e6c64, rule: 0xdad6cc, inline: 0x364fc7, thinking: 0x5c5a52, success: 0x1f883d },
	{ name: "tokyo-night", bg: 0x1a1b26, fg: 0xc0caf5, userBg: 0x292e42, muted: 0x787c99, rule: 0x2f3549, inline: 0x7dcfff, thinking: 0x9aa5ce, success: 0x9ece6a },
];

test("theme: переключение перекрашивает весь экран и историю", { timeout: 60_000 }, async () => {
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.05 });
	try {
		await app.waitForText("MCP:");
		await app.waitForText("context", 20_000);
		// Ход завершён в свёрнутую серию шагов; раскрываем её для проверки цветов.
		await app.key("ctrl+o");
		for (let attempt = 0; attempt < 6; attempt += 1) {
			if ((await app.lines()).some((line) => line.includes("● Read"))) break;
			await app.key("pageup");
		}
		await app.waitForText("Read", 20_000);

		for (const theme of THEMES) {
			await app.type(`/theme ${theme.name}`);
			await app.key("enter");
			await app.waitForText(`Theme: ${theme.name}`, 20_000);

			// Шапка и плашка пользователя — в скроллящейся части.
			for (let index = 0; index < 40; index += 1) await app.scroll(10, 8, "up");
			const screen = await app.waitFor((lines) => lines.some((line) => line.includes("shigma code")));
			const header = screen.findIndex((line) => line.includes("shigma code"));
			const user = screen.findIndex((line) => line.includes("What is claudex"));
			assert.ok(header >= 0, `шапка не найдена после ${theme.name}`);
			assert.ok(user >= 0, `user-плашка не найдена после ${theme.name}`);
			assert.equal(await app.bgAt(header, 3), theme.bg, `фон шапки ${theme.name}`);
			assert.equal(await app.bgAt(user, 2), theme.userBg, `фон user-плашки ${theme.name}`);
			assert.equal(await app.fgAt(user, 4), theme.fg, `цвет текста user-плашки ${theme.name}`);

			const thinking = screen.findIndex((line) => line.includes("✻ Thinking"));
			const tool = screen.findIndex((line) => line.includes("● Read"));
			assert.ok(thinking >= 0, `Thinking не найден после ${theme.name}`);
			assert.ok(tool >= 0, `tool row не найден после ${theme.name}`);
			assert.equal(await app.fgAt(thinking, 4), theme.thinking, `цвет Thinking ${theme.name}`);
			assert.equal(await app.fgAt(tool, 2), theme.success, `цвет tool-маркера ${theme.name}`);

			// Инспектор занимает строки над композером, поэтому ответ может
			// оказаться ниже вьюпорта после прокрутки в самое начало.
			let responseScreen = screen;
			for (let step = 0; step < 12 && responseScreen.findIndex((line) => line.includes("The variables apply")) < 0; step += 1) {
				await app.key("pagedown");
				responseScreen = await app.lines();
			}
			const response = responseScreen.findIndex((line) => line.includes("The variables apply"));
			assert.ok(response >= 0, `ответ ассистента не найден после ${theme.name}`);
			assert.equal(await app.fgAt(response, 4), theme.fg, `цвет текста ответа ${theme.name}`);

			// Композер и обе строки инфобара закреплены снизу.
			const ruleRow = app.rows - 5;
			const inputRow = app.rows - 4;
			const info1 = app.rows - 2;
			const info2 = app.rows - 1;
			for (const [label, row] of [
				["composerTopRule", ruleRow],
				["composer", inputRow],
				["infoLine1", info1],
				["infoLine2", info2],
			] as const) {
				assert.equal(await app.bgAt(row, 2), theme.bg, `${label} фон после ${theme.name}`);
				assert.notEqual(await app.bgAt(row, 2), 0x111111, `${label} остался чёрным после ${theme.name}`);
				assert.equal(await app.bgCount(row, theme.bg), app.cols, `${label} не на всю ширину после ${theme.name}`);
			}
			assert.equal(await app.fgAt(inputRow, 1), theme.muted, `цвет > после ${theme.name}`);
			assert.equal(await app.fgAt(info1, 1), theme.inline, `цвет первой строки статуса после ${theme.name}`);
			assert.equal(await app.fgAt(info2, 1), theme.muted, `цвет второй строки статуса после ${theme.name}`);
			assert.equal(await app.fgAt(ruleRow, 0), theme.rule, `цвет composerTopRule после ${theme.name}`);

			// Сам ввод: текст должен быть тёмным в paper-light и светлым в tokyo.
			await app.type("x");
			assert.equal(await app.fgAt(inputRow, 3), theme.fg, `цвет текста в TextArea после ${theme.name}`);
			await app.key("backspace");

			// Возвращаемся вниз, чтобы следующий цикл начинался в том же месте.
			await app.key("end");
		}
	} finally {
		await app.close();
	}
});

test("notices: info muted и исчезает через ~3s", { timeout: 60_000 }, async () => {
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:");
		await app.type("/theme claude-dark");
		await app.key("enter");
		const screen = await app.waitForText("Theme: claude-dark", 20_000);
		const row = screen.findIndex((line) => line.includes("Theme: claude-dark"));
		assert.ok(row >= 0, screen.join("\n"));
		// claude-dark muted = #8b8b87, accent = #e07557 (не должен быть оранжевым).
		assert.equal(await app.fgAt(row, 2), 0x8b8b87, "info notice must be muted");
		await new Promise((resolve) => setTimeout(resolve, 3_400));
		const after = await app.lines();
		assert.ok(!after.some((line) => line.includes("Theme: claude-dark")), "info notice auto-hides");
	} finally {
		await app.close();
	}
});
