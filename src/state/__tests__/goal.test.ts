import assert from "node:assert/strict";
import test from "node:test";
import { goalIndicator, normalizeGoalState } from "../goal.ts";

test("goal state: null/undefined не ломают нормализацию", () => {
	assert.equal(normalizeGoalState(null), null);
	assert.equal(normalizeGoalState(null, { enabled: true }), null);
	assert.equal(normalizeGoalState(undefined), undefined);
});

test("goal state: GoalModeState из RPC даёт поля цели и wrapper-флаги", () => {
	const state = {
		enabled: true,
		mode: "active",
		goal: {
			objective: "ship it",
			status: "active",
			tokenBudget: 5000,
			tokensUsed: 1200,
			timeUsedSeconds: 90,
		},
	};
	assert.deepEqual(normalizeGoalState(state), {
		objective: "ship it",
		state: "active",
		status: "active",
		enabled: true,
		mode: "active",
		tokenBudget: 5000,
		tokensUsed: 1200,
		timeUsedSeconds: 90,
	});
});

test("goal state: голый Goal + отдельный GoalModeState", () => {
	const goal = { objective: "finish", status: "paused", tokensUsed: 3, tokenBudget: 100 };
	const mode = { enabled: false, mode: "exiting", goal };
	assert.deepEqual(normalizeGoalState(goal, mode), {
		objective: "finish",
		state: "paused",
		status: "paused",
		enabled: false,
		mode: "exiting",
		tokenBudget: 100,
		tokensUsed: 3,
	});
});

test("goal state: legacy плоский снимок сохраняет state/status/budget/tokens", () => {
	assert.deepEqual(normalizeGoalState({ objective: "finish", state: "active", tokenBudget: 100, tokensUsed: 3 }), {
		objective: "finish",
		state: "active",
		status: "active",
		tokenBudget: 100,
		tokensUsed: 3,
	});
});

test("goal state: legacy title и snake_case поля", () => {
	assert.deepEqual(normalizeGoalState({ title: "old goal", token_budget: 50, tokens_used: 10 }), {
		objective: "old goal",
		tokenBudget: 50,
		tokensUsed: 10,
	});
});

test("goal indicator: активная цель с токенами показывает компактный бюджет", () => {
	assert.deepEqual(
		goalIndicator({ objective: "x", status: "active", enabled: true, tokensUsed: 1200, tokenBudget: 2000 }),
		{ label: "Goal 1.2k/2k", tone: "accent" },
	);
	assert.deepEqual(goalIndicator({ objective: "x", status: "active", enabled: true, tokensUsed: 500 }), {
		label: "Goal 500",
		tone: "accent",
	});
	assert.deepEqual(goalIndicator({ objective: "x", status: "active", enabled: true }), {
		label: "Goal",
		tone: "accent",
	});
});

test("goal indicator: тона статусов и скрытие dropped/null", () => {
	assert.deepEqual(goalIndicator({ objective: "x", status: "paused", enabled: false }), {
		label: "Goal",
		tone: "warn",
	});
	assert.deepEqual(goalIndicator({ objective: "x", status: "budget-limited", enabled: true }), {
		label: "Goal",
		tone: "warn",
	});
	assert.deepEqual(goalIndicator({ objective: "x", status: "complete", enabled: true }), {
		label: "Goal",
		tone: "success",
	});
	assert.equal(goalIndicator({ objective: "x", status: "dropped", enabled: true }), undefined);
	assert.equal(goalIndicator(null), undefined);
	assert.equal(goalIndicator(undefined), undefined);
});

test("goal indicator: legacy-цель видна, явный enabled=false скрывает active", () => {
	assert.deepEqual(goalIndicator({ objective: "x", state: "active" }), {
		label: "Goal",
		tone: "accent",
	});
	assert.equal(goalIndicator({ objective: "x", status: "active", enabled: false }), undefined);
});
