import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sleep, startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

test("футер примыкает к ответу, следующему user-turn и линии композера", { timeout: 60_000 }, async () => {
	const app = startPty({
		cols: 90,
		rows: 30,
		cwd: CWD,
		delayScale: 0.1,
		extraEnv: { SHIGMA_MOCK_LONG_TURN: "1" },
	});
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("first turn");
		await app.key("enter");
		let screen = await app.waitForText("9.2k / 1049k context", 10_000);
		await app.key("end");
		await sleep(120);
		screen = await app.lines();
		const footerContext = screen.findIndex((line) => line.includes("9.2k / 1049k context"));
		assert.ok(footerContext > 0, screen.join("\n"));
		assert.equal(screen[footerContext - 1]?.includes("shigma code"), true, "footer follows the answer without a blank line");
		assert.equal((screen[footerContext + 1] ?? "").replace(/[▀▄█]/g, "").trim(), "", "one blank row between footer and composer rule");
		assert.match(screen[footerContext + 2] ?? "", /^─+$/, `composer rule follows the blank row:\n${screen.join("\n")}`);

		await app.type("second turn");
		await app.key("enter");
		screen = await app.waitFor(
			(lines) => lines.some((line) => line.includes("> second turn")) && lines.some((line) => line.includes("● Wait")),
			10_000,
		);
		const nextUser = screen.findIndex((line) => line.includes("> second turn"));
		const lastFooter = screen.findLastIndex((line, index) => index < nextUser && line.includes("9.2k / 1049k context"));
		assert.ok(nextUser >= 0 && lastFooter >= 0, screen.join("\n"));
		assert.equal(nextUser, lastFooter + 2, `one blank row between footer and next user plate:\n${screen.join("\n")}`);

		// Все корневые маркеры начинаются в col 1 (один пробел от края).
		const userCol = screen[nextUser]!.indexOf(">");
		const thinkingCol = screen.find((line) => line.includes("✻ Thinking"))?.indexOf("✻");
		const toolCol = screen.find((line) => line.includes("● Wait"))?.indexOf("●");
		const spinnerCol = screen.find((line) => /^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/.test(line))?.search(/\S/);
		assert.deepEqual([userCol, thinkingCol, toolCol, spinnerCol], [1, 1, 1, 1], screen.join("\n"));
	} finally {
		await app.close();
	}
});
