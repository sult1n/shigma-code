import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

function assertInfobar(screen: readonly string[], rows: number, requireModel = false): void {
	if (requireModel) assert.ok(screen[rows - 2]?.includes("deepseek/"), screen.join("\n"));
	assert.ok(screen[rows - 1]?.includes("MCP:"), screen.join("\n"));
}

test("Shift+Enter: CSI-u и modifyOtherKeys переносят строку, Enter отправляет", { timeout: 60_000 }, async () => {
	const app = startPty({
		cols: 80,
		rows: 24,
		cwd: CWD,
		delayScale: 0.05,
		extraEnv: { SHIGMA_MOCK_LONG_TURN: "1" },
	});
	try {
		await app.waitForText("MCP:", 20_000);

		await app.type("line1");
		await app.writeRaw("\x1b[13;2u");
		await app.type("line2");
		let screen = await app.waitFor(
			(lines) => lines.some((line) => line.trim() === "> line1") && lines.some((line) => line.includes("line2")),
			10_000,
		);
		assert.ok(!screen.some((line) => line.includes("esc to cancel")), `Shift+Enter must not submit:\n${screen.join("\n")}`);
		assertInfobar(screen, 24);

		await app.key("enter");
		screen = await app.waitForText("esc to cancel", 10_000);
		assertInfobar(screen, 24, true);

		// modifyOtherKeys `\x1b[27;2;13~` — второй вариант Shift+Enter.
		await app.type("aaa");
		await app.writeRaw("\x1b[27;2;13~");
		await app.type("bbb");
		screen = await app.waitFor(
			(lines) => lines.some((line) => line.trim() === "> aaa") && lines.some((line) => line.includes("bbb")),
			10_000,
		);
		assertInfobar(screen, 24);
	} finally {
		await app.close();
	}
});
