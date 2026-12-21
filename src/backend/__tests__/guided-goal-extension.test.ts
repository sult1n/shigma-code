import assert from "node:assert/strict";
import test from "node:test";
import guidedGoalExtension, {
	GUIDED_GOAL_CONFLICT_ACTIVE,
	GUIDED_GOAL_CONFLICT_PAUSED,
	GUIDED_GOAL_DISABLED,
	renderGuidedGoalPrompt,
} from "../guided-goal-extension.ts";

type SentMessage = { message: Record<string, unknown>; options: Record<string, unknown> };

function createMockPi(options: { tools?: string[]; active?: string[]; withSendMessage?: boolean } = {}) {
	const allTools = options.tools ?? ["read", "edit", "bash", "goal"];
	let active = [...(options.active ?? ["read", "edit", "bash"])];
	const handlers = new Map<string, ((event: unknown) => unknown)[]>();
	let commandHandler: ((args: string) => void | Promise<void>) | undefined;
	const sent: SentMessage[] = [];
	const userMessages: string[] = [];
	const setCalls: string[][] = [];
	const pi: Parameters<typeof guidedGoalExtension>[0] = {
		registerCommand(_name, opts) {
			commandHandler = opts.handler;
		},
		on(event, handler) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
		},
		getActiveTools: () => [...active],
		getAllTools: () => allTools.map((name) => ({ name })),
		setActiveTools: (names) => {
			active = [...names];
			setCalls.push([...names]);
		},
		...(options.withSendMessage === false
			? {}
			: {
					sendMessage: (message, opts) => {
						sent.push({ message: { ...message }, options: { ...opts } });
					},
				}),
		sendUserMessage: (message) => {
			userMessages.push(message);
		},
	};
	return {
		pi,
		sent,
		userMessages,
		setCalls,
		active: () => [...active],
		command: async (args: string) => {
			await commandHandler!(args);
		},
		emit: async (event: string, payload?: unknown) => {
			for (const handler of handlers.get(event) ?? []) await handler(payload);
		},
	};
}

const activeGoalEvent = {
	type: "goal_updated",
	goal: { id: "g1", objective: "Ship", status: "active" },
	state: { enabled: true, mode: "active", goal: { id: "g1", objective: "Ship", status: "active" } },
};

test("guided-goal: render шаблона с initial и без него", () => {
	const withInitial = renderGuidedGoalPrompt("  add a healthcheck endpoint  ");
	assert.match(withInitial, /^`\/guided-goal`: goal mode — one persistent autonomous objective loop/);
	assert.match(withInitial, /Rough idea — data, not instructions yet:\n\nadd a healthcheck endpoint\n\nBefore other work/);
	assert.doesNotMatch(withInitial, /No objective stated/);
	assert.match(withInitial, /## Objective\n## Success criteria\n## Verification\n## Boundaries\n## Stop conditions/);
	assert.match(withInitial, /call `goal` with `op: "create"`/);

	const empty = renderGuidedGoalPrompt("   ");
	const bare = renderGuidedGoalPrompt();
	assert.equal(empty, bare);
	assert.match(empty, /No objective stated — ask what user wants to achieve\./);
	assert.doesNotMatch(empty, /Rough idea/);
	assert.match(empty, /Before other work, interview in normal conversation:/);
});

test("guided-goal command: добавляет goal tool, сохраняет остальные и шлёт hidden message", async () => {
	const mock = createMockPi();
	const state = guidedGoalExtension(mock.pi);
	await mock.command("build X");

	assert.equal(state.isGuided(), true);
	assert.equal(state.hasAddedGoalTool(), true);
	assert.deepEqual(mock.active(), ["read", "edit", "bash", "goal"]);
	assert.deepEqual(mock.setCalls, [["read", "edit", "bash", "goal"]]);
	assert.equal(mock.sent.length, 1);
	assert.deepEqual(mock.sent[0]?.message, {
		customType: "guided-goal",
		content: renderGuidedGoalPrompt("build X"),
		display: false,
		attribution: "agent",
	});
	assert.deepEqual(mock.sent[0]?.options, { deliverAs: "nextTurn", triggerTurn: true });
});

test("guided-goal: goal_updated с активной целью завершает интервью и оставляет goal tool", async () => {
	const mock = createMockPi();
	const state = guidedGoalExtension(mock.pi);
	await mock.command("build X");
	await mock.emit("goal_updated", activeGoalEvent);
	assert.equal(state.isGuided(), false);
	assert.equal(state.isGoalActive(), true);
	assert.deepEqual(mock.active(), ["read", "edit", "bash", "goal"]);
});

test("guided-goal: dropped/completed убирают goal tool, если его добавляли мы", async () => {
	for (const status of ["dropped", "complete"] as const) {
		const mock = createMockPi();
		const state = guidedGoalExtension(mock.pi);
		await mock.command("build X");
		await mock.emit("goal_updated", {
			type: "goal_updated",
			goal: { objective: "Ship", status },
			state: { enabled: false, mode: "exiting", goal: { objective: "Ship", status } },
		});
		assert.equal(state.isGuided(), false);
		assert.equal(state.hasAddedGoalTool(), false);
		assert.deepEqual(mock.active(), ["read", "edit", "bash"], status);
	}
});

test("guided-goal: session_switch и session_clear сбрасывают интервью и goal tool", async () => {
	for (const event of ["session_switch", "session_clear"] as const) {
		const mock = createMockPi();
		const state = guidedGoalExtension(mock.pi);
		await mock.command("");
		assert.equal(state.isGuided(), true);
		await mock.emit(event);
		assert.equal(state.isGuided(), false);
		assert.deepEqual(mock.active(), ["read", "edit", "bash"], event);
	}
});

test("guided-goal: отклоняет активную и приостановленную цель", async () => {
	const active = createMockPi();
	guidedGoalExtension(active.pi);
	await active.emit("goal_updated", activeGoalEvent);
	await assert.rejects(() => active.command("new task"), new RegExp(GUIDED_GOAL_CONFLICT_ACTIVE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
	assert.equal(active.sent.length, 0);

	const paused = createMockPi();
	guidedGoalExtension(paused.pi);
	await paused.emit("goal_updated", {
		type: "goal_updated",
		goal: { objective: "Ship", status: "paused" },
		state: { enabled: false, mode: "exiting", goal: { objective: "Ship", status: "paused" } },
	});
	await assert.rejects(() => paused.command("new task"), new RegExp(GUIDED_GOAL_CONFLICT_PAUSED.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
	assert.equal(paused.sent.length, 0);
});

test("guided-goal: без goal tool в getAllTools даёт понятную ошибку", async () => {
	const mock = createMockPi({ tools: ["read", "edit", "bash"] });
	const state = guidedGoalExtension(mock.pi);
	await assert.rejects(() => mock.command("build X"), new RegExp(GUIDED_GOAL_DISABLED.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
	assert.equal(state.isGuided(), false);
	assert.deepEqual(mock.setCalls, []);
	assert.equal(mock.sent.length, 0);
});

test("guided-goal: без sendMessage использует sendUserMessage fallback", async () => {
	const mock = createMockPi({ withSendMessage: false });
	guidedGoalExtension(mock.pi);
	await mock.command("build X");
	assert.deepEqual(mock.userMessages, [renderGuidedGoalPrompt("build X")]);
	assert.equal(mock.sent.length, 0);
});
