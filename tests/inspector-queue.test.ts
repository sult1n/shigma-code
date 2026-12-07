import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty, sleep, type PtySession } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

function bootActivity(cols: number, rows: number, extraEnv: NodeJS.ProcessEnv = {}): PtySession {
	return startPty({
		cols,
		rows,
		cwd: CWD,
		delayScale: 1,
		extraEnv: { SHIGMA_MOCK_ACTIVITY: "1", ...extraEnv },
	});
}

async function startActivity(app: PtySession, prompt = "audit the inspector"): Promise<void> {
	await app.waitForText("MCP:", 20_000);
	await app.type(prompt);
	await app.key("enter");
	await app.waitForText("2 agents", 10_000);
}

/** Строка tab bar (а не activity-строка ленты), содержащая needle. */
async function tabLine(app: PtySession, needle: string): Promise<{ row: number; col: number; line: string }> {
	const screen = await app.waitFor(
		(lines) => lines.some((line) => line.includes(needle) && (line.includes("inspect") || line.includes("collapse"))),
		10_000,
	);
	const row = screen.findIndex((line) => line.includes(needle) && (line.includes("inspect") || line.includes("collapse")));
	assert.ok(row >= 0, screen.join("\n"));
	const line = screen[row]!;
	return { row, col: line.indexOf(needle), line };
}

/**
 * Кликает вкладку из свёрнутого состояния. Клик по уже выбранной вкладке тоже
 * раскрывает панель; release после расширения попадает в панель, а не снова в
 * вкладку, поэтому инспектор остаётся раскрытым.
 */
async function openTab(app: PtySession, needle: string): Promise<string[]> {
	let tab = await tabLine(app, needle);
	await app.click(tab.col + 1, tab.row + 1);
	let screen = await app.waitFor((lines) => lines.some((line) => line.includes("▾ collapse")), 10_000);
	// Клик мог попасть в уже активную вкладку и только раскрыть панель;
	// тогда повторный клик по нужной вкладке переключит её без сворачивания.
	const row = screen.findIndex((line) => line.includes(needle) && line.includes("▾ collapse"));
	const line = screen[row] ?? "";
	if (row >= 0 && !line.slice(0, line.indexOf(needle)).includes("▍")) {
		tab = { row, col: line.indexOf(needle), line };
		await app.click(tab.col + 1, tab.row + 1);
		screen = await app.waitFor((lines) => lines.some((line) => line.includes("▾ collapse")), 10_000);
	}
	return screen;
}

async function clickInline(app: PtySession, lineNeedle: string, needle: string, offset = 0): Promise<void> {
	const screen = await app.waitFor(
		(lines) => lines.some((line) => line.includes(lineNeedle) && line.includes(needle)),
		10_000,
	);
	const row = screen.findIndex((line) => line.includes(lineNeedle) && line.includes(needle));
	assert.ok(row >= 0, screen.join("\n"));
	const col = screen[row]!.indexOf(needle);
	await app.click(col + 1 + offset, row + 1);
	await sleep(350);
}

test("inspector: tabs, expand/collapse and switching between agents/todos/jobs", { timeout: 60_000 }, async () => {
	const app = bootActivity(120, 36);
	try {
		await startActivity(app);

		const collapsed = await app.lines();
		assert.ok(collapsed.some((line) => line.includes("▸ inspect")), collapsed.join("\n"));
		assert.ok(collapsed.some((line) => /● 2 agents \(\d+s\)/.test(line)), collapsed.join("\n"));
		assert.ok(collapsed.some((line) => line.includes("/4 todos")), collapsed.join("\n"));
		assert.ok(collapsed.some((line) => /● 1 bg job/.test(line)), collapsed.join("\n"));

		// Стартовое демо может оставить выбранной вкладку todos, поэтому
		// сначала принудительно открываем agents, затем проверяем Ctrl+D.
		await openTab(app, "agents");
		let expanded = await app.waitFor((lines) => lines.some((line) => line.includes("explore")), 10_000);
		assert.ok(expanded.some((line) => line.includes("explore")), expanded.join("\n"));
		assert.ok(expanded.some((line) => line.includes("│")), "split list uses a vertical rule at >=100 cols");

		await app.key("ctrl+d");
		await app.waitFor((lines) => lines.some((line) => line.includes("▸ inspect")) && !lines.some((line) => line.includes("explore")), 10_000);
		await app.key("ctrl+d");
		expanded = await app.waitFor(
			(lines) => lines.some((line) => line.includes("explore")) && lines.some((line) => line.includes("▾ collapse")),
			10_000,
		);
		assert.ok(expanded.some((line) => line.includes("│")), "Ctrl+D reopens the split agents panel");

		await app.key("ctrl+d");
		await app.waitFor((lines) => lines.some((line) => line.includes("▸ inspect")), 10_000);

		await openTab(app, "todos");
		const todoRows = await app.waitFor((lines) => lines.some((line) => line.includes("Verify PTY frames")), 10_000);
		assert.ok(todoRows.some((line) => line.includes("✓")), "completed todo row");
		assert.ok(todoRows.some((line) => line.includes("○") || line.includes("●")), "open todo row");

		await app.key("ctrl+d");
		await app.waitFor((lines) => lines.some((line) => line.includes("▸ inspect")), 10_000);

		await openTab(app, "bg job");
		const jobRows = await app.waitFor((lines) => lines.some((line) => line.includes("npm test -- --watch")), 10_000);
		assert.ok(jobRows.some((line) => line.includes("[kill]")), "cancellable job exposes [kill]");
		assert.ok(jobRows.some((line) => line.includes("132 passed") || line.includes("watching")), jobRows.join("\n"));

		await app.key("ctrl+d");
		await app.waitFor((lines) => lines.some((line) => line.includes("▸ inspect")), 10_000);
	} finally {
		await app.close();
	}
});

test("inspector 80x24: expanded agents panel is one column with no split rule", { timeout: 60_000 }, async () => {
	const app = bootActivity(80, 24);
	try {
		await startActivity(app);
		await openTab(app, "agents");
		const screen = await app.waitFor(
			(lines) => lines.some((line) => line.includes("explore")) && lines.some((line) => line.includes("▾ collapse")),
			10_000,
		);
		assert.ok(screen.some((line) => line.includes("explore")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("coder")), screen.join("\n"));
		const agentRows = screen.filter((line) => line.includes("explore") || line.includes("coder"));
		for (const row of agentRows) {
			assert.ok(!row.includes("│"), `80-col inspector must not split: ${row}`);
		}
	} finally {
		await app.close();
	}
});

test("queue: Enter queues, [edit] restores text, Esc restores queue to input", { timeout: 60_000 }, async () => {
	const app = bootActivity(120, 36);
	try {
		await startActivity(app);

		await app.type("queued one");
		await app.key("enter");
		const queued = await app.waitForText("[queue] > queued one", 10_000);
		const queueRow = queued.find((line) => line.includes("[queue] > queued one"));
		assert.ok(queueRow, queued.join("\n"));
		assert.ok(queueRow!.includes("[steer]"), "follow-up strip offers [steer]");
		assert.ok(queueRow!.includes("[edit]"), "queue strip offers [edit]");
		assert.ok(queueRow!.includes("[×]"), "queue strip offers [×]");

		await clickInline(app, "[queue] > queued one", "[edit]");
		await app.waitFor(
			(lines) =>
				lines.some((line) => line.trimStart().startsWith("> queued one")) &&
				!lines.some((line) => line.includes("[queue] > queued one")),
			10_000,
		);

		await app.key("ctrl+u");
		await app.type("escape me");
		await app.key("enter");
		await app.waitForText("[queue] > escape me", 10_000);
		await app.key("escape");
		const restored = await app.waitFor(
			(lines) =>
				lines.some((line) => line.trimStart().startsWith("> escape me")) &&
				!lines.some((line) => line.includes("[queue] > escape me")),
			10_000,
		);
		assert.ok(restored.some((line) => line.includes("Cancelled")), "Esc cancels the turn before restoring queue");
	} finally {
		await app.close();
	}
});

test("queue: Alt+Enter / Ctrl+Enter send [steer] strips instead of [queue]", { timeout: 60_000 }, async () => {
	const app = bootActivity(120, 36);
	try {
		await startActivity(app);
		await app.type("steer one");
		await app.key("alt+enter");
		const first = await app.waitForText("[steer] > steer one", 10_000);
		assert.ok(first.some((line) => line.includes("[steer] > steer one")), first.join("\n"));

		await app.type("steer two");
		await app.key("ctrl+enter");
		const both = await app.waitForText("[steer] > steer two", 10_000);
		assert.ok(both.some((line) => line.includes("[steer] > steer one")), both.join("\n"));
		assert.ok(both.some((line) => line.includes("[steer] > steer two")), both.join("\n"));
	} finally {
		await app.close();
	}
});

test("inspector disappears cleanly when there is no activity left", { timeout: 60_000 }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "shigma-inspector-dump-"));
	const dump = join(dir, "layout.txt");
	const app = bootActivity(120, 36, { SHIGMA_LAYOUT_DUMP: dump });
	try {
		await startActivity(app);
		await app.waitForText("Subagents finished", 25_000);

		// После завершения агентов и bg job остаётся только незакрытый todo-таб;
		// в панели не должно появляться пустых строк/«No activity».
		const ended = await app.waitFor(
			(lines) =>
				lines.some((line) => line.includes("/4 todos") && !line.includes("agents") && !line.includes("bg job")) &&
				!lines.some((line) => line.includes("esc to cancel")),
			15_000,
		);
		assert.ok(ended.some((line) => line.includes("MCP:")), ended.join("\n"));
		assert.ok(ended.some((line) => /^─{40,}$/.test(line.trimEnd())), "composer rule is still present");
		assert.ok(!ended.some((line) => line.includes("No activity")), ended.join("\n"));

		await sleep(600);
		assert.ok(existsSync(dump), `layout dump was not written: ${dump}`);
		const before = readFileSync(dump, "utf8");
		assert.ok(before.includes("app.inspector"), "inspector stays while a todo is still in progress");

		await app.key("ctrl+d");
		const expanded = await app.waitForText("Verify PTY frames", 10_000);
		assert.ok(!expanded.some((line) => line.includes("No activity")), expanded.join("\n"));

		// /new очищает доступную активность: инспектор должен физически уйти.
		await app.type("/new");
		await app.key("enter");
		await app.waitForText("New session started", 20_000);
		const cleared = await app.waitFor(
			(lines) =>
				!lines.some((line) => line.includes("/4 todos") || line.includes("▸ inspect") || line.includes("▾ collapse")),
			10_000,
		);
		assert.ok(cleared.some((line) => line.includes("MCP:")), cleared.join("\n"));
		assert.ok(cleared.some((line) => /^─{40,}$/.test(line.trimEnd())), "composer rule remains without inspector");

		await sleep(600);
		const after = readFileSync(dump, "utf8");
		assert.ok(!after.includes("app.inspector"), "empty inspector must be detached from the root");
	} finally {
		await app.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
