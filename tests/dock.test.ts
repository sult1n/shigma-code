import assert from "node:assert/strict";
import test from "node:test";
import { dockLine, parseInput } from "../src/format/dock.ts";
import { PromptHistory } from "../src/state/history.ts";
import { osc52 } from "../src/format/osc52.ts";
import { applyEvent, initialState, toggleDock } from "../src/state/reducer.ts";
import type { UiState } from "../src/state/types.ts";

const base = (): UiState => initialState();

test("dock: сводка todos/agents/jobs, пустые секции опускаются", () => {
	const state = base();
	assert.equal(dockLine(state).hasContent, false);

	const withTodos = applyEvent(state, {
		type: "todos_update",
		phases: [{ name: "Todos", tasks: [
			{ content: "a", status: "completed" },
			{ content: "b", status: "completed" },
			{ content: "c", status: "in_progress" },
			{ content: "d", status: "pending" },
		] }],
	});
	const line = dockLine(withTodos, Date.now()).segments.join(" · ");
	assert.match(line, /☑ Todos 2\/4: c/);

	const withAgents = applyEvent(withTodos, {
		type: "subagent_update",
		agent: { id: "s1", name: "explore", status: "running", startedAt: Date.now() - 14_000 },
	});
	const withJob = applyEvent(withAgents, {
		type: "job_update",
		job: { id: "j1", command: "bun test --watch", status: "running", startedAt: Date.now() - 24_000 },
	});
	const all = dockLine(withJob, Date.now()).segments.join(" · ");
	assert.match(all, /⚡ 1 agent \(\d+s\)/);
	assert.match(all, /⚙ 1 bg job: bun test --watch/);

	// завершённые агенты/джобы не показываются
	const done = applyEvent(withJob, {
		type: "subagent_update",
		agent: { id: "s1", name: "explore", status: "done", startedAt: Date.now() - 20_000 },
	});
	assert.doesNotMatch(dockLine(done, Date.now()).segments.join(" · "), /agent/);
});

test("dock: очередь промптов видна в свёрнутой сводке", () => {
	const withQueue = applyEvent(base(), { type: "queue", steering: [], followUp: ["next task"] });
	const line = dockLine(withQueue, Date.now()).segments.join(" · ");
	assert.match(line, /↳ 1 queued: next task/);
});

test("parseInput: ! и !! и слэш-команды", () => {
	assert.deepEqual(parseInput("!echo hi"), { kind: "bash", command: "echo hi", excludeFromContext: false });
	assert.deepEqual(parseInput("!!echo hi"), { kind: "bash", command: "echo hi", excludeFromContext: true });
	assert.deepEqual(parseInput("/theme nord"), { kind: "command", name: "theme", argument: "nord" });
	assert.deepEqual(parseInput("привет"), { kind: "prompt", text: "привет" });
	assert.deepEqual(parseInput("!"), { kind: "prompt", text: "" });
});

test("история промптов: ↑/↓ с сохранением черновика", () => {
	const history = new PromptHistory();
	history.add("one");
	history.add("two");
	assert.equal(history.prev("черновик"), "two");
	assert.equal(history.prev("two"), "one");
	assert.equal(history.prev("one"), undefined);
	assert.equal(history.next(), "two");
	assert.equal(history.next(), "черновик");
	assert.equal(history.next(), undefined);
});

test("OSC 52: base64 и tmux-обёртка", () => {
	const seq = osc52("hi");
	assert.equal(seq, "\x1b]52;c;aGk=\x07");
	const tmux = osc52("hi", { tmux: true });
	assert.ok(tmux.startsWith("\x1bPtmux;\x1b\x1b]52;c;aGk="));
});

test("shell_result обновляет строку тулза, toggleDock переключает док", () => {
	let state = base();
	state = applyEvent(state, { type: "tool_call", id: "x", name: "bash", args: { command: "echo hi", shell: true, excludeFromContext: true } });
	state = applyEvent(state, { type: "shell_result", id: "x", ok: true, output: "hi", durationMs: 12, exitCode: 0 });
	const tool = state.blocks.find((block) => block.kind === "tool");
	assert.ok(tool && tool.kind === "tool");
	assert.equal(tool.status, "ok");
	assert.equal(tool.output, "hi");
	assert.equal(state.dockExpanded, false);
	state = toggleDock(state);
	assert.equal(state.dockExpanded, true);
});

test("dock: task/subagent jobs не попадают в bg job", async () => {
	const { isRealBackgroundJob } = await import("../src/format/dock.ts");
	assert.equal(isRealBackgroundJob({ id: "b", command: "npm test", status: "running", startedAt: 1, type: "bash" }), true);
	assert.equal(isRealBackgroundJob({ id: "t", command: "task", status: "running", startedAt: 1, type: "task" }), false);
});

test("bg jobs: субагент с agentId не считается фоновой bash-джобой", () => {
	let state = applyEvent(base(), {
		type: "job_update",
		job: { id: "bg_19", command: "timeout 240", status: "running", startedAt: Date.now() - 2_000, type: "bash", cancellable: true },
	});
	state = applyEvent(state, {
		type: "job_update",
		job: { id: "a1", command: "Audit rpc", status: "running", startedAt: Date.now() - 1_000, agentId: "a1" },
	});
	const line = dockLine(state, Date.now()).segments.join(" · ");
	assert.match(line, /⚙ 1 bg job: timeout 240/);
	assert.ok(!line.includes("2 bg jobs"), line);
});
