/**
 * `/goal` в management: адаптация omp TUI-команды к RPC `goal`
 * (`get`/`create`/`resume`/`pause`/`drop`).
 */
import { normalizeGoalState } from "../../../state/goal.ts";
import type { SessionState } from "../../../state/types.ts";
import type { RpcActions } from "./rpc-actions.ts";

type GoalView = NonNullable<SessionState["goal"]>;

export interface GoalUi {
	notice(message: string): void;
	pick(title: string, items: readonly string[], options?: { subtitle?: string }): Promise<string | undefined>;
	input(title: string, options?: { initial?: string; placeholder?: string }): Promise<string | undefined>;
	confirm(title: string, message: string): Promise<boolean>;
	show(title: string, lines: readonly string[], subtitle?: string): void;
}

export type GoalSubcommand = "set" | "show" | "pause" | "resume" | "drop" | "budget";

const GOAL_SUBCOMMANDS: Record<GoalSubcommand, true> = {
	set: true,
	show: true,
	pause: true,
	resume: true,
	drop: true,
	budget: true,
};

/** Первый токен — известная подкоманда (регистр не важен), иначе весь аргумент — objective. */
export function parseGoalSubcommand(argument: string): { sub: GoalSubcommand | undefined; rest: string } {
	const trimmed = argument.trim();
	if (!trimmed) return { sub: undefined, rest: "" };
	const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
	if (!match) return { sub: undefined, rest: trimmed };
	const first = match[1]!.toLowerCase();
	if (Object.hasOwn(GOAL_SUBCOMMANDS, first)) {
		return { sub: first as GoalSubcommand, rest: match[2]?.trim() ?? "" };
	}
	return { sub: undefined, rest: trimmed };
}

function shortObjective(objective: string): string {
	return objective.length > 48 ? `${objective.slice(0, 47)}…` : objective;
}

function statusOf(goal: GoalView): string {
	return goal.status ?? goal.state ?? "unknown";
}

function isPausedGoal(goal: GoalView): boolean {
	return statusOf(goal) === "paused" || goal.enabled === false;
}

function isActiveGoal(goal: GoalView): boolean {
	if (isPausedGoal(goal)) return false;
	const status = statusOf(goal);
	return goal.enabled === true || status === "active" || status === "budget-limited";
}

function formatCoarseDuration(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.round(minutes / 60);
	if (hours < 48) return `${hours}h`;
	return `${Math.round(hours / 24)}d`;
}

function formatCount(value: number): string {
	return Math.max(0, Math.round(value)).toLocaleString("en-US");
}

export class GoalCommand {
	private readonly actions: Pick<RpcActions, "goal">;
	private readonly ui: GoalUi;

	constructor(actions: Pick<RpcActions, "goal">, ui: GoalUi) {
		this.actions = actions;
		this.ui = ui;
	}

	async run(argument: string): Promise<void> {
		try {
			const { sub, rest } = parseGoalSubcommand(argument);
			switch (sub) {
				case "set":
					await this.setGoal(rest);
					return;
				case "show":
					await this.showGoal();
					return;
				case "pause":
					await this.pauseGoal();
					return;
				case "resume":
					await this.resumeGoal();
					return;
				case "drop":
					await this.dropGoal();
					return;
				case "budget":
					await this.editBudget(rest);
					return;
				case undefined:
					if (rest) await this.setGoal(rest);
					else await this.handleMenu();
					return;
			}
		} catch (error) {
			this.ui.notice(`Goal: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private async fetchGoal(): Promise<GoalView | null> {
		const result = await this.actions.goal("get");
		return normalizeGoalState(result.goal, result.state) ?? null;
	}

	private async handleMenu(): Promise<void> {
		const current = await this.fetchGoal();
		if (!current) {
			await this.promptAndCreate();
			return;
		}
		const title = `Goal: ${shortObjective(current.objective ?? "")} (${statusOf(current)})`;
		if (isPausedGoal(current)) {
			const choice = await this.ui.pick(title, ["Resume", "Show details", "Drop"]);
			if (choice === "Resume") await this.resumeGoal();
			else if (choice === "Show details") await this.showGoal();
			else if (choice === "Drop") await this.confirmAndDrop();
			return;
		}
		if (isActiveGoal(current)) {
			const choice = await this.ui.pick(title, ["Show details", "Pause", "Drop"]);
			if (choice === "Show details") await this.showGoal();
			else if (choice === "Pause") await this.pauseGoal();
			else if (choice === "Drop") await this.confirmAndDrop();
			return;
		}
		await this.promptAndCreate();
	}

	private async promptAndCreate(): Promise<void> {
		const objective = await this.ui.input("Goal objective");
		const trimmed = objective?.trim() ?? "";
		if (!trimmed) return;
		await this.actions.goal("create", { objective: trimmed });
		this.ui.notice("Goal mode enabled.");
	}

	private async setGoal(rest: string): Promise<void> {
		let objective = rest.trim();
		if (!objective) {
			const entered = await this.ui.input("Goal objective");
			objective = entered?.trim() ?? "";
			if (!objective) return;
		}
		const current = await this.fetchGoal();
		if (current && isPausedGoal(current)) {
			this.ui.notice("Resume the current goal first, or drop it before setting a new objective.");
			return;
		}
		if (current && isActiveGoal(current)) {
			await this.actions.goal("drop");
		}
		await this.actions.goal("create", { objective });
		this.ui.notice(`Goal set: ${shortObjective(objective)}`);
	}

	private async showGoal(): Promise<void> {
		const current = await this.fetchGoal();
		if (!current) {
			this.ui.notice("No goal set.");
			return;
		}
		const used = current.tokensUsed ?? 0;
		const budget = current.tokenBudget;
		const tokens =
			budget !== undefined
				? `${formatCount(used)} / ${formatCount(budget)} (${formatCount(Math.max(0, budget - used))} left)`
				: `${formatCount(used)} (no budget)`;
		const lines = [
			`Objective: ${current.objective ?? ""}`,
			`Status: ${statusOf(current)}${current.enabled === false ? " (paused)" : ""}`,
			`Tokens: ${tokens}`,
			`Time spent: ${formatCoarseDuration((current.timeUsedSeconds ?? 0) * 1000)}`,
		];
		this.ui.show("Goal", lines);
	}

	private async pauseGoal(): Promise<void> {
		const current = await this.fetchGoal();
		if (!current || !isActiveGoal(current)) {
			this.ui.notice("No active goal to pause.");
			return;
		}
		await this.actions.goal("pause");
		this.ui.notice("Goal paused.");
	}

	private async resumeGoal(): Promise<void> {
		const current = await this.fetchGoal();
		if (!current || !isPausedGoal(current)) {
			this.ui.notice("No paused goal to resume.");
			return;
		}
		await this.actions.goal("resume");
		this.ui.notice("Goal mode resumed.");
	}

	private async dropGoal(): Promise<void> {
		const current = await this.fetchGoal();
		if (!current) {
			this.ui.notice("No goal to drop.");
			return;
		}
		await this.confirmAndDrop();
	}

	private async confirmAndDrop(): Promise<void> {
		const confirmed = await this.ui.confirm(
			"Drop goal?",
			"This removes the goal record. Accumulated usage stays in the session log.",
		);
		if (!confirmed) return;
		await this.actions.goal("drop");
		this.ui.notice("Goal dropped.");
	}

	private async editBudget(rest: string): Promise<void> {
		let value = rest.trim();
		if (!value) {
			const entered = await this.ui.input("Goal budget (number, `off`, or empty to cancel)");
			if (entered === undefined) return;
			value = entered.trim();
			if (!value) return;
		}
		const lower = value.toLowerCase();
		const numeric = /^\d+$/.test(lower) ? Number(lower) : Number.NaN;
		const valid = lower === "off" || (Number.isSafeInteger(numeric) && numeric > 0);
		if (!valid) {
			this.ui.notice('Goal budget must be a positive integer or "off".');
			return;
		}
		this.ui.notice("Goal budget cannot be changed through omp RPC; use the omp TUI or the goal tool.");
	}
}
