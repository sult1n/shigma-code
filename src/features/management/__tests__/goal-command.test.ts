import assert from "node:assert/strict";
import test from "node:test";
import type { OmpGoal, OmpGoalModeState, OmpGoalResult } from "../types.ts";
import { GoalCommand, parseGoalSubcommand, type GoalUi } from "../services/goal-command.ts";

type Call = { op: "get" | "create" | "resume" | "pause" | "drop"; options: { objective?: string; tokenBudget?: number } };

class FakeUi implements GoalUi {
	notices: string[] = [];
	picks: Array<{ title: string; items: readonly string[]; options?: { subtitle?: string } }> = [];
	inputs: Array<{ title: string; options?: { initial?: string; placeholder?: string } }> = [];
	confirms: Array<{ title: string; message: string }> = [];
	shows: Array<{ title: string; lines: readonly string[]; subtitle?: string }> = [];
	pickResult: string | undefined;
	inputResult: string | undefined;
	confirmResult = false;

	notice(message: string): void {
		this.notices.push(message);
	}
	async pick(title: string, items: readonly string[], options?: { subtitle?: string }): Promise<string | undefined> {
		this.picks.push({ title, items, options });
		return this.pickResult;
	}
	async input(title: string, options?: { initial?: string; placeholder?: string }): Promise<string | undefined> {
		this.inputs.push({ title, options });
		return this.inputResult;
	}
	async confirm(title: string, message: string): Promise<boolean> {
		this.confirms.push({ title, message });
		return this.confirmResult;
	}
	show(title: string, lines: readonly string[], subtitle?: string): void {
		this.shows.push({ title, lines, subtitle });
	}
}

function harness(initial?: { goal?: OmpGoal | null; state?: OmpGoalModeState | null }) {
	const calls: Call[] = [];
	let goal: OmpGoal | null = initial?.goal ?? null;
	let mode: OmpGoalModeState | null = initial?.state ?? (goal ? { enabled: true, mode: "active", goal } : null);
	const actions = {
		async goal(
			op: Call["op"],
			options: { objective?: string; tokenBudget?: number } = {},
		): Promise<OmpGoalResult> {
			calls.push({ op, options });
			if (op === "get") return { goal, state: mode };
			if (op === "create") {
				goal = {
					objective: options.objective,
					status: "active",
					tokensUsed: 0,
					...(options.tokenBudget !== undefined ? { tokenBudget: options.tokenBudget } : {}),
					timeUsedSeconds: 0,
				};
				mode = { enabled: true, mode: "active", goal };
				return { goal, state: mode };
			}
			if (op === "drop") {
				goal = null;
				mode = null;
				return { goal: null, state: null };
			}
			if (goal) {
				goal = { ...goal, status: op === "pause" ? "paused" : "active" };
				mode = { enabled: op !== "pause", mode: op === "pause" ? "exiting" : "active", goal };
			}
			return { goal, state: mode };
		},
	};
	const ui = new FakeUi();
	return { actions, ui, calls, command: new GoalCommand(actions, ui) };
}

const activeGoal: OmpGoal = {
	objective: "finish the task",
	status: "active",
	tokensUsed: 3,
	tokenBudget: 100,
	timeUsedSeconds: 90,
};

test("parseGoalSubcommand: известная подкоманда без учёта регистра, иначе весь текст — objective", () => {
	assert.deepEqual(parseGoalSubcommand(""), { sub: undefined, rest: "" });
	assert.deepEqual(parseGoalSubcommand("  SET  ship it  "), { sub: "set", rest: "ship it" });
	assert.deepEqual(parseGoalSubcommand("show"), { sub: "show", rest: "" });
	assert.deepEqual(parseGoalSubcommand("budget 100"), { sub: "budget", rest: "100" });
	assert.deepEqual(parseGoalSubcommand("ship the release"), { sub: undefined, rest: "ship the release" });
});

test("goal без аргумента при отсутствии цели спрашивает objective и создаёт", async () => {
	const { command, ui, calls } = harness();
	ui.inputResult = "  ship it  ";
	await command.run("");
	assert.deepEqual(calls.map((call) => call.op), ["get", "create"]);
	assert.deepEqual(calls[1]!.options, { objective: "ship it" });
	assert.equal(ui.inputs[0]?.title, "Goal objective");
	assert.deepEqual(ui.notices, ["Goal mode enabled."]);
});

test("goal без аргумента: отмена ввода не создаёт цель", async () => {
	const { command, ui, calls } = harness();
	ui.inputResult = "   ";
	await command.run("");
	assert.deepEqual(calls.map((call) => call.op), ["get"]);
	assert.deepEqual(ui.notices, []);
});

test("goal без аргумента: активная цель открывает меню Show/Pause/Drop", async () => {
	const { command, ui, calls } = harness({ goal: activeGoal });
	ui.pickResult = "Pause";
	await command.run("");
	assert.equal(ui.picks[0]?.title, "Goal: finish the task (active)");
	assert.deepEqual(ui.picks[0]?.items, ["Show details", "Pause", "Drop"]);
	assert.deepEqual(calls.map((call) => call.op), ["get", "get", "pause"]);
	assert.deepEqual(ui.notices, ["Goal paused."]);
});

test("goal без аргумента: меню Drop требует подтверждение", async () => {
	const { command, ui, calls } = harness({ goal: activeGoal });
	ui.pickResult = "Drop";
	ui.confirmResult = false;
	await command.run("");
	assert.equal(ui.confirms[0]?.title, "Drop goal?");
	assert.equal(ui.confirms[0]?.message, "This removes the goal record. Accumulated usage stays in the session log.");
	assert.ok(!calls.some((call) => call.op === "drop"));
	assert.deepEqual(ui.notices, []);

	ui.confirmResult = true;
	await command.run("");
	assert.ok(calls.some((call) => call.op === "drop"));
	assert.deepEqual(ui.notices, ["Goal dropped."]);
});

test("goal без аргумента: приостановленная цель даёт меню Resume/Show/Drop", async () => {
	const paused = { ...activeGoal, status: "paused" as const };
	const { command, ui, calls } = harness({
		goal: paused,
		state: { enabled: false, mode: "exiting", goal: paused },
	});
	ui.pickResult = "Resume";
	await command.run("");
	assert.deepEqual(ui.picks[0]?.items, ["Resume", "Show details", "Drop"]);
	assert.equal(ui.picks[0]?.title, "Goal: finish the task (paused)");
	assert.ok(calls.some((call) => call.op === "resume"));
	assert.deepEqual(ui.notices, ["Goal mode resumed."]);
});

test("goal set: создаёт цель и сообщает короткий objective", async () => {
	const { command, ui, calls } = harness();
	await command.run("set ship it");
	assert.deepEqual(calls.map((call) => call.op), ["get", "create"]);
	assert.deepEqual(calls[1]!.options, { objective: "ship it" });
	assert.deepEqual(ui.notices, ["Goal set: ship it"]);

	const long = "x".repeat(60);
	await command.run(`  ${long}`);
	assert.deepEqual(ui.notices.at(-1), `Goal set: ${"x".repeat(47)}…`);
});

test("goal set: без objective спрашивает его; при отмене ничего не делает", async () => {
	const { command, ui, calls } = harness();
	ui.inputResult = "from prompt";
	await command.run("set");
	assert.equal(ui.inputs[0]?.title, "Goal objective");
	assert.deepEqual(calls.map((call) => call.op), ["get", "create"]);
	assert.deepEqual(calls[1]!.options, { objective: "from prompt" });

	const second = harness();
	await second.command.run("set");
	assert.deepEqual(second.calls, []);
	assert.deepEqual(second.ui.notices, []);
});

test("goal set: при активной цели сначала drop, затем create", async () => {
	const { command, ui, calls } = harness({ goal: activeGoal });
	await command.run("set new objective");
	assert.deepEqual(calls.map((call) => call.op), ["get", "drop", "create"]);
	assert.deepEqual(calls[2]!.options, { objective: "new objective" });
	assert.deepEqual(ui.notices, ["Goal set: new objective"]);
});

test("goal set: приостановленную цель нельзя заменять", async () => {
	const paused = { ...activeGoal, status: "paused" as const };
	const { command, ui, calls } = harness({
		goal: paused,
		state: { enabled: false, mode: "exiting", goal: paused },
	});
	await command.run("set another");
	assert.deepEqual(calls.map((call) => call.op), ["get"]);
	assert.deepEqual(ui.notices, ["Resume the current goal first, or drop it before setting a new objective."]);
});

test("goal show: детали с бюджетом, временем и пометкой paused", async () => {
	const { command, ui } = harness();
	await command.run("show");
	assert.deepEqual(ui.notices, ["No goal set."]);

	const paused = { ...activeGoal, status: "paused" as const };
	const second = harness({ goal: paused, state: { enabled: false, mode: "exiting", goal: paused } });
	await second.command.run("show");
	assert.equal(second.ui.shows[0]?.title, "Goal");
	assert.deepEqual(second.ui.shows[0]?.lines, [
		"Objective: finish the task",
		"Status: paused (paused)",
		"Tokens: 3 / 100 (97 left)",
		"Time spent: 2m",
	]);

	const noBudget = harness({
		goal: { objective: "plain", status: "active", tokensUsed: 1500 },
		state: { enabled: true, mode: "active", goal: { objective: "plain", status: "active", tokensUsed: 1500 } },
	});
	await noBudget.command.run("show");
	assert.ok(noBudget.ui.shows[0]?.lines.includes("Tokens: 1,500 (no budget)"));
});

test("goal pause: только активную цель, иначе notice", async () => {
	const empty = harness();
	await empty.command.run("pause");
	assert.deepEqual(empty.ui.notices, ["No active goal to pause."]);
	assert.ok(!empty.calls.some((call) => call.op === "pause"));

	const active = harness({ goal: activeGoal });
	await active.command.run("pause");
	assert.ok(active.calls.some((call) => call.op === "pause"));
	assert.deepEqual(active.ui.notices, ["Goal paused."]);
});

test("goal resume: только приостановленную цель, иначе notice", async () => {
	const active = harness({ goal: activeGoal });
	await active.command.run("resume");
	assert.deepEqual(active.ui.notices, ["No paused goal to resume."]);
	assert.ok(!active.calls.some((call) => call.op === "resume"));

	const paused = { ...activeGoal, status: "paused" as const };
	const pausedHarness = harness({ goal: paused, state: { enabled: false, mode: "exiting", goal: paused } });
	await pausedHarness.command.run("resume");
	assert.ok(pausedHarness.calls.some((call) => call.op === "resume"));
	assert.deepEqual(pausedHarness.ui.notices, ["Goal mode resumed."]);
});

test("goal drop: требует подтверждение и проверяет отсутствие цели", async () => {
	const empty = harness();
	await empty.command.run("drop");
	assert.deepEqual(empty.ui.notices, ["No goal to drop."]);
	assert.deepEqual(empty.ui.confirms, []);

	const { command, ui, calls } = harness({ goal: activeGoal });
	ui.confirmResult = true;
	await command.run("drop");
	assert.equal(ui.confirms[0]?.title, "Drop goal?");
	assert.ok(calls.some((call) => call.op === "drop"));
	assert.deepEqual(ui.notices, ["Goal dropped."]);
});

test("goal budget: валидирует N|off и не подменяет изменение drop/create", async () => {
	const { command, ui, calls } = harness({ goal: activeGoal });
	await command.run("budget 250");
	assert.deepEqual(ui.notices, ["Goal budget cannot be changed through omp RPC; use the omp TUI or the goal tool."]);
	await command.run("budget off");
	assert.deepEqual(ui.notices[1], "Goal budget cannot be changed through omp RPC; use the omp TUI or the goal tool.");
	await command.run("budget 0");
	assert.equal(ui.notices[2], 'Goal budget must be a positive integer or "off".');
	await command.run("budget nope");
	assert.equal(ui.notices[3], 'Goal budget must be a positive integer or "off".');
	ui.inputResult = "1000";
	await command.run("budget");
	assert.equal(ui.inputs[0]?.title, "Goal budget (number, `off`, or empty to cancel)");
	assert.equal(ui.notices[4], "Goal budget cannot be changed through omp RPC; use the omp TUI or the goal tool.");
	assert.deepEqual(calls, []);
});

test("goal: ошибки RPC показываются notice с префиксом Goal:", async () => {
	const ui = new FakeUi();
	const actions = {
		async goal(): Promise<OmpGoalResult> {
			throw new Error("rpc unavailable");
		},
	};
	const command = new GoalCommand(actions, ui);
	await command.run("show");
	assert.deepEqual(ui.notices, ["Goal: rpc unavailable"]);
});
