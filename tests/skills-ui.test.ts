import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

test("/skills opens the management sheet and closes with Esc", { timeout: 60_000 }, async () => {
	const app = startPty({ cols: 100, rows: 34, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/skills");
		await app.key("enter");
		const screen = await app.waitForText("Skill registry (skills.omp.sh) commands", 10_000);
		assert.ok(screen.some((line) => line.includes("/skills search")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("/skills learned")), screen.join("\n"));
		await app.key("escape");
		await app.waitFor((lines) => !lines.some((line) => line.includes("Skill registry")), 5_000);
	} finally {
		await app.close();
	}
});
