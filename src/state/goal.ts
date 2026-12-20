/**
 * Нормализация goal-состояния omp: `GoalModeState` { enabled, mode, goal },
 * плоский `Goal` { objective, status, tokensUsed, ... } и legacy-снимок
 * { objective, state, tokenBudget, tokensUsed } сводятся к `SessionState["goal"]`.
 */
import type { SessionState } from "./types.ts";
import { formatTokens } from "./metrics.ts";

type Rec = Record<string, unknown>;

export type GoalIndicator = {
	label: string;
	tone: "accent" | "warn" | "success" | "dim";
};

function rec(value: unknown): Rec | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : undefined;
}

function nonEmptyString(...values: unknown[]): string | undefined {
	for (const value of values) {
		if (typeof value === "string" && value.trim()) return value;
	}
	return undefined;
}

function finiteNumber(...values: unknown[]): number | undefined {
	for (const value of values) {
		if (typeof value === "number" && Number.isFinite(value)) return value;
		if (typeof value === "string" && value.trim()) {
			const parsed = Number(value);
			if (Number.isFinite(parsed)) return parsed;
		}
	}
	return undefined;
}

/**
 * Приводит `Goal` / `GoalModeState` из RPC (`goal`, `get_state.goal`,
 * `goal_updated.goal/state`) либо legacy-снимок к `SessionState["goal"]`.
 * `null` — цель отсутствует; `undefined` — поле не передано.
 */
export function normalizeGoalState(
	rawGoal: unknown,
	rawModeState?: unknown,
): SessionState["goal"] | undefined {
	if (rawGoal === null) return null;
	const goalRecord = rec(rawGoal);
	const modeRecord = rec(rawModeState);
	let wrapper: Rec | undefined;
	let goal: Rec | undefined;
	// GoalModeState сам содержит вложенный goal; plain Goal — нет.
	if (goalRecord && rec(goalRecord.goal)) {
		wrapper = goalRecord;
		goal = rec(goalRecord.goal);
	} else if (goalRecord) {
		goal = goalRecord;
		wrapper = modeRecord;
	} else if (modeRecord && rec(modeRecord.goal)) {
		wrapper = modeRecord;
		goal = rec(modeRecord.goal);
	} else if (modeRecord) {
		goal = modeRecord;
	}
	if (!goal) return undefined;

	const objective = nonEmptyString(goal.objective, goal.title);
	const status = nonEmptyString(goal.status, goal.state);
	const state = status;
	const tokenBudget = finiteNumber(goal.tokenBudget, goal.token_budget);
	const tokensUsed = finiteNumber(goal.tokensUsed, goal.tokens_used);
	const timeUsedSeconds = finiteNumber(goal.timeUsedSeconds, goal.time_used_seconds);
	const enabled = wrapper && typeof wrapper.enabled === "boolean" ? wrapper.enabled : undefined;
	const mode = nonEmptyString(wrapper?.mode);

	return {
		...(objective !== undefined ? { objective } : {}),
		...(state !== undefined ? { state } : {}),
		...(status !== undefined ? { status } : {}),
		...(enabled !== undefined ? { enabled } : {}),
		...(mode !== undefined ? { mode } : {}),
		...(tokenBudget !== undefined ? { tokenBudget } : {}),
		...(tokensUsed !== undefined ? { tokensUsed } : {}),
		...(timeUsedSeconds !== undefined ? { timeUsedSeconds } : {}),
	};
}

/** Индикатор цели для строки статуса/футера; `undefined` — не показывать. */
export function goalIndicator(goal: SessionState["goal"]): GoalIndicator | undefined {
	if (!goal) return undefined;
	const status = goal.status ?? goal.state;
	if (status === "dropped") return undefined;
	const visible =
		goal.enabled === true ||
		status === "paused" ||
		status === "budget-limited" ||
		(status !== undefined && goal.enabled !== false);
	if (!visible) return undefined;

	let label = "Goal";
	if (goal.tokensUsed !== undefined) {
		label += ` ${formatTokens(goal.tokensUsed)}`;
		if (goal.tokenBudget !== undefined) label += `/${formatTokens(goal.tokenBudget)}`;
	}
	const tone: GoalIndicator["tone"] =
		status === "paused" || status === "budget-limited"
			? "warn"
			: status === "complete"
				? "success"
				: "accent";
	return { label, tone };
}
