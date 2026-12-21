import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty, type PtySession } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

async function boot(rows: number): Promise<PtySession> {
	const app = startPty({
		cols: 120,
		rows,
		cwd: CWD,
		delayScale: 1,
		extraEnv: { SHIGMA_MOCK_ACTIVITY: "1", SHIGMA_MOCK_MANY_TODOS: "1" },
	});
	await app.waitForText("MCP:", 20_000);
	await app.type("go");
	await app.key("enter");
	await app.waitForText("2/20 todos", 10_000);
	return app;
}

async function openTodos(app: PtySession): Promise<void> {
	const screen = await app.waitFor(
		(lines) => lines.some((line) => line.includes("2/20 todos") && (line.includes("inspect") || line.includes("collapse"))),
		10_000,
	);
	const row = screen.findIndex((line) => line.includes("2/20 todos") && (line.includes("inspect") || line.includes("collapse")));
	assert.ok(row >= 0, screen.join("\n"));
	const col = screen[row]!.indexOf("2/20 todos");
	await app.click(col + 1, row + 1);
	await app.waitFor((lines) => lines.some((line) => line.includes("▾ collapse")), 10_000);
}

test("todo panel: на высоком экране видны все 20 элементов, Esc сворачивает панель", { timeout: 60_000 }, async () => {
	const app = await boot(48);
	try {
		await openTodos(app);
		const screen = await app.waitFor((lines) => lines.some((line) => line.includes("Todo item 20")), 10_000);
		for (let index = 1; index <= 20; index += 1) {
			assert.ok(
				screen.some((line) => line.includes(`Todo item ${String(index).padStart(2, "0")}`)),
				`missing todo item ${index}:\n${screen.join("\n")}`,
			);
		}
		await app.key("escape");
		const collapsed = await app.waitFor(
			(lines) => lines.some((line) => line.includes("▸ inspect")) && !lines.some((line) => line.includes("Todo item 20")),
			10_000,
		);
		assert.ok(collapsed.some((line) => line.includes("2/20 todos")), collapsed.join("\n"));
	} finally {
		await app.close();
	}
});

test("todo panel 120x24: PageDown/PageUp прокручивают панель, Esc сворачивает", { timeout: 60_000 }, async () => {
	const app = await boot(24);
	try {
		await openTodos(app);
		const initial = await app.waitFor((lines) => lines.some((line) => line.includes("Todo item 01")), 10_000);
		assert.ok(!initial.some((line) => line.includes("Todo item 20")), "small screen initially cannot show all todos");

		await app.key("pagedown");
		const half = await app.waitFor((lines) => lines.some((line) => line.includes("Todo item 06")), 10_000);
		assert.ok(half.some((line) => line.includes("Todo item 06")), half.join("\n"));
		assert.ok(!half.some((line) => line.includes("Todo item 01")), "half-page scroll moves away from the first item");
		await app.key("pagedown");
		const scrolled = await app.waitFor((lines) => lines.some((line) => line.includes("Todo item 20")), 10_000);
		assert.ok(scrolled.some((line) => line.includes("Todo item 20")), scrolled.join("\n"));
		assert.ok(!scrolled.some((line) => line.includes("Todo item 01")), "panel scrolled away from the first item");

		await app.key("pageup");
		const backHalf = await app.waitFor((lines) => lines.some((line) => line.includes("Todo item 06")), 10_000);
		assert.ok(backHalf.some((line) => line.includes("Todo item 06")), backHalf.join("\n"));
		await app.key("pageup");
		const back = await app.waitFor((lines) => lines.some((line) => line.includes("Todo item 01")), 10_000);
		assert.ok(back.some((line) => line.includes("Todo item 01")), back.join("\n"));

		await app.key("escape");
		await app.waitFor(
			(lines) => lines.some((line) => line.includes("▸ inspect")) && !lines.some((line) => line.includes("Todo item 01")),
			10_000,
		);
	} finally {
		await app.close();
	}
});
