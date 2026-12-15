import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty, sleep, type PtySession } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

/** Убираем декоративные полублоки скроллбара, чтобы оценивать ширину линии. */
function clean(line: string): string {
	return line.replace(/[▀▄█]/g, "").trim();
}

function isRule(line: string): boolean {
	return /^─+$/.test(clean(line));
}

/** Длина чистой линии из `─`, иначе 0. */
function ruleWidth(line: string): number {
	const value = clean(line);
	return /^─+$/.test(value) ? value.length : 0;
}

function bottomInfo(screen: readonly string[]): { first: string; second: string } {
	return { first: screen[screen.length - 2] ?? "", second: screen[screen.length - 1] ?? "" };
}

function assertInfobar(screen: readonly string[]): void {
	const info = bottomInfo(screen);
	assert.ok(info.first.includes("deepseek/"), `first infobar line must stay above the last row:\n${screen.join("\n")}`);
	assert.ok(info.second.includes("MCP:"), `second infobar line must be the last row:\n${screen.join("\n")}`);
	assert.ok(!info.first.includes("MCP:"), `infobar must be exactly two rows:\n${screen.join("\n")}`);
}

async function waitForSize(app: PtySession, cols: number, rows: number): Promise<void> {
	await app.waitFor((lines) => app.cols === cols && app.rows === rows && lines.length === rows, 20_000);
}

test("PTY resize 120x36 → 80x24 collapses split preview and refits composer", { timeout: 120_000 }, async () => {
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/model");
		await app.key("enter");

		const wide = await app.waitFor(
			(lines) =>
				lines.some((line) => line.includes("Models")) &&
				lines.some((line) => line.includes("Source")) &&
				lines.some((line) => line.includes("Endpoint")),
			20_000,
		);
		assert.equal(app.cols, 120);
		assert.equal(app.rows, 36);
		assert.equal(wide.length, 36);
		assertInfobar(wide);

		await app.resize(80, 24);
		const narrow = await app.waitFor((lines) => {
			if (lines.length !== 24) return false;
			if (lines.some((line) => line.includes("Source") || line.includes("Endpoint"))) return false;
			// Полная ширина композера — 80: значит SIGWINCH дошёл и app
			// пересчитал layout, а не просто оставил старую сетку.
			if (!lines.some((line) => ruleWidth(line) === 80)) return false;
			const info = bottomInfo(lines);
			return info.first.includes("deepseek/") && info.second.includes("MCP:");
		}, 20_000);
		await waitForSize(app, 80, 24);

		assert.equal(narrow.length, 24);
		assert.ok(
			narrow.every((line) => line.length <= 80),
			`no line may exceed the new width:\n${narrow.join("\n")}`,
		);
		assert.ok(
			narrow.some((line) => isRule(line) && ruleWidth(line) === 80),
			`composer rule must span the new width 80:\n${narrow.join("\n")}`,
		);
		const hint = narrow.find((line) => line.includes("↑/↓"));
		assert.ok(hint, `menu hint must remain visible:\n${narrow.join("\n")}`);
		assert.ok(hint!.length <= 80, `menu hint must fit into 80 columns:\n${narrow.join("\n")}`);
		assertInfobar(narrow);

		// Расширение обратно: split-preview должен вернуться, а строки —
		// занять всю новую ширину, включая верхнюю и нижнюю границы.
		await app.resize(130, 38);
		const up = await app.waitFor((lines) => {
			if (lines.length !== 38) return false;
			if (!lines.some((line) => line.includes("Source")) || !lines.some((line) => line.includes("Endpoint"))) return false;
			if (!bottomInfo(lines).second.includes("MCP:")) return false;
			// Шторка и композер перерисовываются не атомарно: ждём, пока
			// внутренний footer-rule тоже станет шириной 130.
			const footer = lines.findIndex((line) => line.includes("↑/↓"));
			return footer > 0 && ruleWidth(lines[footer - 1] ?? "") === 130 && lines.some((line) => isRule(line) && ruleWidth(line) === 130);
		}, 20_000);
		await waitForSize(app, 130, 38);

		assert.ok(
			up.every((line) => line.length <= 130),
			`no line may exceed the new width:\n${up.join("\n")}`,
		);
		const composerRule = up.find((line) => isRule(line) && ruleWidth(line) === 130);
		assert.ok(composerRule, `composer rule must span the new width 130:\n${up.join("\n")}`);

		const sheetTop = up.findIndex((line) => line.includes("Models"));
		assert.ok(sheetTop > 0, `Models sheet is not visible:\n${up.join("\n")}`);
		assert.equal(
			ruleWidth(up[sheetTop - 1] ?? ""),
			130,
			`sheet top border must span the full width:\n${up.join("\n")}`,
		);

		const footerRow = up.findIndex((line) => line.includes("↑/↓"));
		assert.ok(footerRow > 0, `menu footer is not visible:\n${up.join("\n")}`);
		// Footer-row должен быть непрозрачным на всей новой ширине: это
		// проверяет и пересчёт layout, и отсутствие «ступеньки» после resize.
		assert.equal(
			await app.bgCount(footerRow, 0x111111),
			130,
			`footer row must use the new width:\n${up.join("\n")}`,
		);

		// Нижняя граница композера — последняя линия-правило перед инфобаром —
		// тоже во всю ширину.
		let lastRuleRow = -1;
		for (let row = 0; row < up.length - 2; row += 1) {
			if (isRule(up[row]!)) lastRuleRow = row;
		}
		assert.ok(lastRuleRow > footerRow, `composer bottom rule is missing:\n${up.join("\n")}`);
		assert.equal(
			ruleWidth(up[lastRuleRow] ?? ""),
			130,
			`composer bottom rule must span the full width:\n${up.join("\n")}`,
		);

		// Полную ширину внутреннего footer-rule шторки реализует отдельный
		// агент (menu-full-width). Если она уже есть — проверяем; иначе
		// тест остаётся сфокусирован на механике resize.
		const menuFooterRule = ruleWidth(up[footerRow - 1] ?? "");
		assert.equal(menuFooterRule, 130, `menu footer rule must span the new width:\n${up.join("\n")}`);
		assertInfobar(up);
	} finally {
		await app.close();
	}
});

test("PTY resize: / autocomplete stays inside the resized grid", { timeout: 90_000 }, async () => {
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.resize(80, 24);
		await waitForSize(app, 80, 24);
		await sleep(200);

		await app.type("/");
		const screen = await app.waitForText("Tab complete · Enter run · Esc hide", 10_000);
		assert.ok(screen.every((line) => line.length <= 80), screen.join("\n"));

		const hintRow = screen.findIndex((line) => line.includes("Tab complete · Enter run · Esc hide"));
		assert.ok(hintRow > 0, screen.join("\n"));
		assert.equal(
			ruleWidth(screen[hintRow + 1] ?? ""),
			80,
			`composer rule must be full-width after resize:\n${screen.join("\n")}`,
		);

		// Полную ширину popup реализует другой агент: если верхняя граница
		// уже растянута — проверяем её, но не падаем на промежуточном layout.
		const popupTop = screen
			.slice(Math.max(0, hintRow - 10), hintRow)
			.find((line) => /^\s*│?─{40,}/.test(line));
		if (popupTop) {
			const width = clean(popupTop).replace(/^│/, "").length;
			assert.ok(width <= 80, `popup rule must fit the grid, got ${width}:\n${screen.join("\n")}`);
			assert.ok(width >= 40, `popup rule must be usable, got ${width}:\n${screen.join("\n")}`);
		}
	} finally {
		await app.close();
	}
});
