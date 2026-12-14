import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { startPty } from "./harness/pty.ts";
import { formatCwd } from "../src/state/metrics.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

test("long multi-step turn: полное время, tok/s по генерации, контекст=инфобар, зелёный Background bash", { timeout: 60_000 }, async () => {
	const app = startPty({
		cols: 160,
		rows: 40,
		cwd: CWD,
		delayScale: 0.05,
		extraEnv: { SHIGMA_MOCK_LONG_TURN: "1" },
	});
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("run long turn");
		await app.key("enter");
		let screen = await app.waitFor(
			(lines) =>
				lines.some((line) => line.includes("Background job completed")) &&
				lines.some((line) => line.includes("5.0s") && line.includes("20.0 tok/s")),
			20_000,
		);
		const text = screen.join("\n");

		// Футер: полный wall-clock ход, а tok/s — по активной генерации (38/1.9).
		const footer = screen.find((line) => line.includes("└ shigma code") && line.includes("5.0s"));
		assert.ok(footer, text);
		assert.ok(footer!.includes("5.0s"), footer);
		assert.ok(footer!.includes("20.0 tok/s"), footer);
		assert.ok(!footer!.includes("7.6 tok/s"), "tok/s не делится на время wait");
		assert.ok(footer!.includes("9.2k / 1049k context"), footer);

		// Инфобар: тот же контекст и полный путь cwd (HOME → ~), не basename.
		const infoContext = screen.find((line) => line.includes("9.2k / 1049k") && !line.includes("context"));
		assert.ok(infoContext, text);
		assert.ok(infoContext!.includes("9.2k / 1049k"), infoContext);
		const info = screen.find((line) => line.includes("MCP:"));
		assert.ok(info, text);
		const expectedCwd = formatCwd(CWD, { home: process.env.HOME });
		assert.ok(info!.includes(expectedCwd), `${info}\nexpected ${expectedCwd}`);

		// Серия шагов свёрнута по умолчанию; Ctrl+O раскрывает её.
		await app.key("ctrl+o");
		screen = await app.waitFor(
			(lines) => lines.some((line) => line.includes("Thinking") && line.includes("0.9s")),
			10_000,
		);
		const expandedText = screen.join("\n");
		assert.ok(screen.some((line) => line.includes("Thought for") && line.includes("▾ collapse")), expandedText);
		// Thinking — всегда секунды, без `ms`.
		assert.ok(screen.some((line) => line.includes("Thinking") && line.includes("0.9s")), expandedText);
		assert.ok(screen.some((line) => line.includes("Thinking") && line.includes("1.2s")), expandedText);
		assert.ok(!expandedText.includes("ms ·"), "в Thinking не должно быть ms");

		// Завершённая фоновая джоба: зелёная строка с фиксированной длительностью,
		// вкладка `● 1 bg job` исчезла.
		assert.ok(screen.some((line) => line.includes("Background bash") && line.includes("timeout 240") && line.includes("(3s)")), expandedText);
		assert.ok(!expandedText.includes("bg job"), expandedText);
	} finally {
		await app.close();
	}
});
