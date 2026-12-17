import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

test("todo + task + wait: один todo, один task, wait с именем и путями в инспекторе", { timeout: 60_000 }, async () => {
	const app = startPty({
		cols: 140,
		rows: 48,
		cwd: CWD,
		delayScale: 0.1,
		extraEnv: { SHIGMA_MOCK_TODO_TASK: "1" },
	});
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("Run todo and task demo");
		await app.key("enter");
		const screen = await app.waitForText("Waiting for DemoScout2", 20_000);
		const text = screen.join("\n");

		assert.equal((text.match(/Updated todos/g) ?? []).length, 1, text);
		assert.ok(screen.some((line) => line.includes("Updated todos") && line.includes("(0/3 · Демо 2)")), text);
		assert.ok(screen.some((line) => line.includes("Waiting for DemoScout2") && line.includes("(30.4s)")), text);
		assert.equal((text.match(/Task DemoScout2/g) ?? []).length, 1, text);
		assert.ok(!text.includes("proc://"), "no raw omp proc:// service text");
		assert.ok(screen.some((line) => line.includes("✓ 0/3 todos")), "todos tab appears");
		assert.ok(screen.some((line) => /[◐◓◑◒] 1 agent \(\d+s\)/.test(line)), "agents tab appears");

		// Свёрнутые todo/wait — ровно одна строка, без простыни.
		assert.ok(!text.includes("Inspect rpc-types.ts"), text);

		await app.key("ctrl+d");
		const expanded = await app.waitForText("Read src/backend/rpc.ts (lines 1–120)", 20_000);
		const body = expanded.join("\n");
		assert.ok(body.includes("DemoScout2"), body);
		assert.ok(expanded.some((line) => line.includes("│")), "wide inspector keeps split log");
	} finally {
		await app.close();
	}
});
