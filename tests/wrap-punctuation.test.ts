import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));
const PUNCTUATION_ONLY = /^[.,:;!?…)\]}»"'`]+$/;

test("PTY: assistant trailing dot stays with the word at a tight width", { timeout: 90_000 }, async () => {
	// Mock assistant reply ends with «... gpt-5.6-sol.». При cols=59 лимит
	// переноса равен 51: «gpt-5.6-sol» влезает, а точка — уже нет.
	// Старое посимвольное резание оставляло точку на отдельной строке.
	const app = startPty({ cols: 59, rows: 30, cwd: CWD, delayScale: 0.01 });
	try {
		const screen = await app.waitForText("gpt-5.6-sol.", 20_000);
		assert.ok(
			screen.some((line) => line.includes("gpt-5.6-sol.")),
			`точка должна остаться при слове:\n${screen.join("\n")}`,
		);
		assert.ok(
			!screen.some((line) => PUNCTUATION_ONLY.test(line.trim())),
			`на экране есть строка только из пунктуации:\n${screen.join("\n")}`,
		);
		assert.ok(
			!screen.some((line) => line.trim() === "gpt-5.6-sol"),
			`слово без точки не должно висеть отдельно:\n${screen.join("\n")}`,
		);
	} finally {
		await app.close();
	}
});
