import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty, type PtySession } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

const OBJECTIVE =
	"Задача — привести shigma code к паритету по фичам с omp. Фичи пили по мере сложности — сначала handlers, потом MCP tools и transcript wrapping; тестируй сделанное на реальном omp бекенде, если проблем нет, переходи к следующим по сложности фичам.";
const HUGE_OBJECTIVE = `${OBJECTIVE} `.repeat(6).trim();

function modalBody(screen: readonly string[]): string[] {
	const footer = screen.findIndex((line) => line.includes("PgUp/PgDn"));
	assert.ok(footer > 0, screen.join("\n"));
	let header = footer;
	while (header >= 0 && !(screen[header]!.trimStart().startsWith("Goal") && screen[header]!.includes("[Esc]"))) header -= 1;
	assert.ok(header >= 0, `Goal modal header missing:\n${screen.join("\n")}`);
	return screen
		.slice(header + 1, footer)
		.filter((line) => !/^─+$/.test(line.trim()));
}

async function openGoalShow(app: PtySession, needle: string): Promise<string[]> {
	await app.type("/goal show");
	await app.key("enter");
	return app.waitForText(needle, 10_000);
}

test("/goal show: wrapped objective is fully readable and scrolls in mock TUI", { timeout: 120_000 }, async () => {
	const app = startPty({ cols: 90, rows: 42, cwd: CWD, delayScale: 0.08 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type(`/goal ${OBJECTIVE}`);
		await app.key("enter");
		await app.waitForText("Goal set:", 10_000);

		const screen = await openGoalShow(app, "Time spent:");
		const body = modalBody(screen);
		const text = body.join(" ").replace(/\s+/g, " ");
		assert.ok(text.includes(`Objective: ${OBJECTIVE}`), `objective must wrap completely:\n${screen.join("\n")}`);
		assert.ok(body.filter((line) => line.includes("Objective:")).length === 1);
		assert.ok(body.length >= 6, `objective should wrap into multiple lines:\n${screen.join("\n")}`);
		assert.ok(!body.join("\n").includes("…"), screen.join("\n"));
		assert.ok(!body.join("\n").includes("..."), screen.join("\n"));
		assert.ok(text.includes("Status: active"), screen.join("\n"));
		assert.ok(text.includes("Tokens: 0 (no budget)"), screen.join("\n"));

		await app.key("escape");
		await app.waitFor((lines) => !lines.some((line) => line.includes("PgUp/PgDn")), 5_000);

		// Заменяем цель на очень длинную и проверяем прокрутку модалки.
		await app.type(`/goal ${HUGE_OBJECTIVE}`);
		await app.key("enter");
		await app.waitForText("Goal set:", 10_000);
		let longScreen = await openGoalShow(app, "Objective:");
		const initialBody = modalBody(longScreen).join("\n");
		assert.ok(initialBody.includes("Objective:"), longScreen.join("\n"));
		assert.ok(!initialBody.includes("…"), longScreen.join("\n"));
		assert.ok(!longScreen.some((line) => line.includes("Time spent:")), "long objective should need scrolling");

		for (let step = 0; step < 8 && !longScreen.some((line) => line.includes("Time spent:")); step += 1) {
			await app.key("pagedown");
			longScreen = await app.waitForText("PgUp/PgDn", 2_000);
		}
		assert.ok(longScreen.some((line) => line.includes("Time spent:")), longScreen.join("\n"));

		await app.key("home");
		await app.waitForText("Objective:", 2_000);
		await app.key("down");
		await app.key("up");
		const afterArrows = await app.waitForText("Objective:", 2_000);
		assert.ok(afterArrows.some((line) => line.includes("PgUp/PgDn")), afterArrows.join("\n"));
		await app.key("escape");
	} finally {
		await app.close();
	}
});
