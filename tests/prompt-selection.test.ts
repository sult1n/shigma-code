import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sleep, startPty, type PtySession } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

async function boot(): Promise<PtySession> {
	const app = startPty({ cols: 110, rows: 34, cwd: CWD, delayScale: 0.05 });
	await app.waitForText("MCP:", 20_000);
	return app;
}

test("PTY: Ctrl+C копирует выделенный текст prompt и не очищает ввод; без выделения очищает prompt", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		await app.type("hello world");
		await app.waitForText("> hello world", 10_000);
		for (let index = 0; index < 5; index += 1) await app.key("shift+left");
		await app.key("ctrl+c");
		await sleep(150);

		const payloads = app.osc52();
		assert.equal(payloads.at(-1), "world", "Ctrl+C копирует выделенный фрагмент prompt");
		let screen = await app.waitForText("Copied 5 chars", 5_000);
		assert.ok(screen.some((line) => line.includes("> hello world")), "выделение не должно очищать prompt");

		const copied = app.osc52().length;
		await app.key("ctrl+c");
		screen = await app.waitFor((lines) => !lines.some((line) => line.includes("> hello world")), 5_000);
		assert.equal(app.osc52().length, copied, "без выделения Ctrl+C не копирует");
		assert.ok(screen.some((line) => line.includes("Input cleared")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("PTY: Ctrl+Shift+A выделяет весь prompt, Ctrl+C копирует его целиком", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		await app.type("copy whole prompt");
		await app.waitForText("> copy whole prompt", 10_000);
		await app.key("ctrl+shift+a");
		await app.key("ctrl+c");
		await sleep(150);
		assert.equal(app.osc52().at(-1), "copy whole prompt");
		const screen = await app.lines();
		assert.ok(screen.some((line) => line.includes("> copy whole prompt")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("PTY: одиночный левый клик сбрасывает выделение в prompt", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		await app.type("click clears this prompt");
		const prompt = await app.waitForText("> click clears this prompt", 10_000);
		for (let index = 0; index < 13; index += 1) await app.key("shift+left");

		// Одиночный клик внутри textarea тоже сбрасывает выделение.
		const spot = prompt.find((line) => line.includes("> click clears this prompt"));
		const promptRow = prompt.indexOf(spot ?? "");
		assert.ok(spot && promptRow >= 0, prompt.join("\n"));
		await app.click(10, promptRow + 1);
		await sleep(100);
		const copied = app.osc52().length;
		await app.key("ctrl+c");
		const screen = await app.waitFor((lines) => !lines.some((line) => line.includes("> click clears this prompt")), 5_000);
		assert.equal(app.osc52().length, copied, "после клика Ctrl+C не должен копировать старое выделение");
		assert.ok(screen.some((line) => line.includes("Input cleared")), screen.join("\n"));
	} finally {
		await app.close();
	}
});
