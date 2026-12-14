import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

test("свёрнутая серия шагов: клик, поиск и Ctrl+O", { timeout: 60_000 }, async () => {
	const app = startPty({
		cols: 100,
		rows: 34,
		cwd: CWD,
		delayScale: 0.1,
		extraEnv: { SHIGMA_MOCK_STEPS: "1" },
	});
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("run steps");
		await app.key("enter");
		let screen = await app.waitForText("All five steps are done.", 10_000);
		screen = await app.waitForText("context", 5_000);
		const text = screen.join("\n");
		assert.ok(text.includes("Thought for"), text);
		assert.ok(text.includes("▸ expand"), text);
		assert.equal((text.match(/Thought for/g) ?? []).length, 1, text);
		assert.ok(!screen.some((line) => line.includes("Thinking ·")), "steps are collapsed");
		assert.ok(!screen.some((line) => line.includes("SECRET_HIDDEN_PATTERN")), "tool details are collapsed");

		const clickGroup = async () => {
			const spot = await app.find("Thought for");
			assert.ok(spot, "group header must be visible");
			await app.click(spot.col + 2, spot.row + 1);
		};
		await clickGroup();
		screen = await app.waitFor((lines) => lines.some((line) => line.includes("▾ collapse")), 5_000);
		const steps = screen.filter((line) =>
			/Thinking ·|● Read src\/a\.ts|● Searched 'SECRET_HIDDEN_PATTERN'|● Ran printf ok|● Edited src\/a\.ts/.test(line),
		);
		assert.equal(steps.length, 5, screen.join("\n"));

		await app.key("ctrl+h");
		await app.waitFor((lines) => lines.some((line) => line.includes("▸ expand")), 5_000);
		// Повторный Ctrl+H раскрывает ту же серию обратно.
		await app.key("ctrl+h");
		screen = await app.waitFor(
			(lines) => lines.some((line) => line.includes("▾ collapse")) && lines.some((line) => line.includes("Thinking ·")),
			5_000,
		);
		assert.ok(screen.some((line) => line.includes("● Read src/a.ts")), screen.join("\n"));
		await app.key("ctrl+h");
		await app.waitFor((lines) => lines.some((line) => line.includes("▸ expand")), 5_000);

		// Поиск по скрытому тексту автоматически разворачивает группу.
		await app.key("ctrl+f");
		await app.type("SECRET_HIDDEN");
		screen = await app.waitFor(
			(lines) => lines.some((line) => line.includes("▾ collapse")) && lines.some((line) => line.includes("SECRET_HIDDEN_PATTERN")),
			5_000,
		);
		assert.ok(screen.some((line) => line.includes("Searched 'SECRET_HIDDEN_PATTERN'")), screen.join("\n"));
		await app.key("escape");

		// Ctrl+O разворачивает все группы, повторное нажатие — сворачивает.
		await app.key("ctrl+o");
		await app.waitFor((lines) => lines.some((line) => line.includes("▾ collapse") && line.includes("Thought for")), 5_000);
		await app.key("ctrl+o");
		await app.waitFor((lines) => lines.some((line) => line.includes("▸ expand") && line.includes("Thought for")), 5_000);
	} finally {
		await app.close();
	}
});
