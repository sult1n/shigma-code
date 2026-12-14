import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

async function checkLayout(cols: number, rows: number): Promise<void> {
	const app = startPty({
		cols,
		rows,
		cwd: CWD,
		delayScale: 1,
		extraEnv: {
			SHIGMA_MOCK_ACTIVITY: "1",
			SHIGMA_MOCK_3AGENTS: "1",
			SHIGMA_MOCK_5AGENTS: "1",
			SHIGMA_MOCK_LONG_ACTION: "1",
		},
	});
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("go");
		await app.key("enter");
		await app.waitForText("5 agents", 10_000);
		// Queue strip + Gen Bar одновременно с раскрытой панелью.
		await app.type("queued prompt");
		await app.key("enter");
		await app.key("ctrl+d");
		const screen = await app.waitFor(
			(lines) =>
				lines.some((line) => line.includes("5 agents")) &&
				lines.some((line) => line.includes("esc to cancel")) &&
				lines.some((line) => line.includes("[queue]")) &&
				lines.filter((line) => line.includes(" tools · ")).length >= 5,
			10_000,
		);
		assert.equal(screen.length, rows, screen.join("\n"));
		const firstInfo = screen[rows - 2] ?? "";
		const secondInfo = screen[rows - 1] ?? "";
		assert.ok(firstInfo.includes("deepseek/"), `first infobar line must be on rows-2:\n${screen.join("\n")}`);
		assert.ok(secondInfo.includes("MCP:"), `second infobar line must be on rows-1:\n${screen.join("\n")}`);

		if (cols >= 100) {
			const agentRows = screen.filter((line) => line.includes(" tools · "));
			const columns = agentRows.map((line) => line.indexOf("│")).filter((column) => column >= 0);
			assert.ok(columns.length >= 5, `split panel must draw a divider:\n${screen.join("\n")}`);
			assert.equal(new Set(columns).size, 1, `divider must be one straight column: ${columns.join(",")}`);
		}
	} finally {
		await app.close();
	}
}

test("инспектор 80x24: 5 строк панели + Gen Bar + queue не выдавливают инфобар", { timeout: 90_000 }, async () => {
	await checkLayout(80, 24);
});

test("инспектор 120x36: 5 строк панели + Gen Bar + queue, разделитель в одной колонке", { timeout: 90_000 }, async () => {
	await checkLayout(120, 36);
});
