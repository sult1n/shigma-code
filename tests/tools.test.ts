import assert from "node:assert/strict";
import test from "node:test";
import {
	contentRows,
	diffStat,
	expandToolCommands,
	parseOmpDiff,
	shortenHome,
	summarizeTool,
} from "../src/format/tools.ts";

test("Read: путь с домашним каталогом и диапазоном строк", () => {
	assert.equal(
		summarizeTool("read", { path: "/home/sandbox/.zshrc", offset: 110, limit: 9 }).label,
		"Read ~/.zshrc (lines 110–118)",
	);
	assert.equal(summarizeTool("read", { path: "/etc/hosts" }).label, "Read /etc/hosts");
});

test("Edit: статистика из details и из unified diff", () => {
	assert.equal(
		summarizeTool("edit", { path: "/home/sandbox/.zshrc" }, { diffStats: { added: 1, removed: 1 } }).label,
		"Edited ~/.zshrc (+1 -1)",
	);
	const fromPatch = diffStat({ patch: "--- a\n+++ b\n-old\n+new\n+more" });
	assert.deepEqual(fromPatch, { added: 2, removed: 1 });
});

test("Bash: команда в одну строку", () => {
	assert.equal(summarizeTool("bash", { command: "zsh\n  -n ~/.zshrc" }).label, "Ran zsh -n ~/.zshrc");
});

test("Grep/Glob", () => {
	assert.equal(
		summarizeTool("grep", { pattern: "claudex", path: "/home/sandbox/.zshrc" }).label,
		"Searched 'claudex' in ~/.zshrc",
	);
	assert.equal(summarizeTool("grep", { pattern: "claudex" }).label, "Searched 'claudex'");
	assert.equal(summarizeTool("glob", { pattern: "**/*.ts" }).label, "Listed **/*.ts");
});

test("неизвестный инструмент не теряет смысл", () => {
	assert.equal(summarizeTool("mcp__docs__search", { query: "x" }).label, "Mcp__docs__search x");
});

test("toolCommands разворачиваются в человеческие вызовы", () => {
	const expanded = expandToolCommands({ toolCommands: [{ name: "read", args: { path: "/a" } }] });
	assert.deepEqual(expanded, [{ name: "read", args: { path: "/a" } }]);
	assert.deepEqual(expandToolCommands(undefined), []);
});

test("shortenHome", () => {
	assert.equal(shortenHome("/home/u/x", "/home/u"), "~/x");
	assert.equal(shortenHome("/opt/x", "/home/u"), "/opt/x");
});

test("diff omp: разбор details.diff и счётчики", () => {
	const diff = " 1|alpha\n-2|beta\n+2|BETA\n 3|gamma";
	const rows = parseOmpDiff(diff);
	assert.deepEqual(rows.map((r) => [r.kind, r.line, r.text]), [
		["context", 1, "alpha"],
		["remove", 2, "beta"],
		["add", 2, "BETA"],
		["context", 3, "gamma"],
	]);
	assert.deepEqual(diffStat({ diff }), { added: 1, removed: 1 });
});

test("Edit по реальной схеме omp (old_string/new_string) показывает (+1 -1)", () => {
	const summary = summarizeTool(
		"edit",
		{ path: "/tmp/a.txt", old_string: "beta", new_string: "BETA" },
		{ diff: " 1|alpha\n-2|beta\n+2|BETA\n 3|gamma", op: "update", path: "/tmp/a.txt" },
	);
	assert.equal(summary.label, "Edited /tmp/a.txt (+1 -1)");
});

test("Edit: путь берётся из apply_patch, sloppy и hashline payload", () => {
	const patch = summarizeTool(
		"edit",
		{ input: "*** Begin Patch\n*** Update File: src/app.py\n@@\n-print(1)\n+print(2)\n*** End Patch" },
		undefined,
	);
	assert.equal(patch.label, "Edited src/app.py");

	const sloppy = summarizeTool("edited", { input: "@@:open src/a.ts\n@@:find\nold\n@@:rep\nnew" }, undefined);
	assert.equal(sloppy.label, "Edited src/a.ts");

	const hashline = summarizeTool("edit", { input: "*** Begin Patch\n[src/b.ts#A1B2]\nPUT 1.=1:\n+next\n*** End Patch" }, undefined);
	assert.equal(hashline.label, "Edited src/b.ts");

	const magic = summarizeTool("edit", { input: "# src/c.ts\n- Переименуй x в y." }, undefined);
	assert.equal(magic.label, "Edited src/c.ts");

	const multi = summarizeTool(
		"edit",
		{ input: "*** Begin Patch\n*** Update File: a.ts\n*** Add File: b.ts\n*** End Patch" },
		{ path: "a.ts" },
	);
	assert.equal(multi.label, "Edited a.ts (+1 more)");
});

test("Write без diff показывает содержимое как добавленное", () => {
	const summary = summarizeTool(
		"write",
		{ path: "/tmp/a.txt", content: "alpha\nbeta\ngamma\n" },
		{ resolvedPath: "/tmp/a.txt" },
	);
	assert.equal(summary.label, "Wrote /tmp/a.txt (+3 -0)");
	assert.equal(contentRows("alpha\nbeta\n").length, 2);
	assert.deepEqual(contentRows("alpha\nbeta\n")[1], { kind: "context", line: 2, text: "beta" });
});

test("Todo: одна строка с прогрессом и фазой", () => {
	const summary = summarizeTool(
		"todo",
		{ op: "init" },
		{ op: "init", phases: [{ name: "Демо 2", tasks: [
			{ content: "Inspect", status: "pending" },
			{ content: "Wire", status: "pending" },
			{ content: "Verify", status: "pending" },
		] }] },
		"ok",
	);
	assert.equal(summary.label, "Updated todos");
	assert.equal(summary.detail, "(0/3 · Демо 2)");
	// `todo_write` — алиас того же тула.
	assert.equal(summarizeTool("todo_write", {}, { phases: [] }, "pending").label, "Updating todos");
});

test("Task: имя агента и живой/завершённый статус", () => {
	const running = summarizeTool(
		"task",
		{ agent: "DemoScout2" },
		{ progress: [{ id: "DemoScout2", status: "running", durationMs: 65_000 }] },
		"pending",
		{ now: 70_000 },
	);
	assert.equal(running.label, "Task DemoScout2");
	assert.equal(running.detail, "(running 65s)");
	const done = summarizeTool(
		"task",
		{ agent: "DemoScout2" },
		{ progress: [{ id: "DemoScout2", status: "completed", durationMs: 70_000 }] },
		"ok",
	);
	assert.equal(done.label, "Task DemoScout2");
	assert.equal(done.detail, "(done · 70s)");
});

test("Wait: имя джоба и длительность", () => {
	const summary = summarizeTool(
		"wait",
		{},
		{ op: "wait", jobs: [{ agentId: "DemoScout2", status: "completed", durationMs: 30_400 }] },
		"ok",
	);
	assert.equal(summary.label, "Waiting for DemoScout2");
	assert.equal(summary.detail, "(30.4s)");
});
