/** Dock above input: однострочная сводка и парсер `!` / `!!`. */
import type { JobInfo, SubagentInfo, TodoPhase, UiState } from "../state/types.ts";

export type DockSummary = {
	/** Готовые сегменты для склеивания через " · "; пустые не показываем. */
	segments: string[];
	hasContent: boolean;
};

function todoCounts(phases: readonly TodoPhase[]): { done: number; total: number } {
	let done = 0;
	let total = 0;
	for (const phase of phases) {
		for (const task of phase.tasks) {
			total += 1;
			if (task.status === "completed") done += 1;
		}
	}
	return { done, total };
}

function currentTodo(phases: readonly TodoPhase[]): string | undefined {
	for (const phase of phases) {
		for (const task of phase.tasks) {
			if (task.status === "in_progress") return task.content;
		}
	}
	return undefined;
}

function runningAgents(agents: readonly SubagentInfo[]): SubagentInfo[] {
	return agents.filter((agent) => agent.status === "running");
}

function runningJobs(jobs: readonly JobInfo[]): JobInfo[] {
	return jobs.filter((job) => job.status === "running" && isRealBackgroundJob(job));
}

/** task/subagent-джобы принадлежат agents, а не вкладке bg job. */
export function isRealBackgroundJob(job: JobInfo): boolean {
	return job.type !== "task" && job.type !== "subagent" && job.type !== "agent" && job.agentId === undefined;
}

function seconds(ms: number): string {
	const value = Math.max(0, Math.round(ms / 1000));
	return `${value}s`;
}

/** `☑ Todos 2/4: задача · ⚡ 2 agents (14s) · ⚙ 1 bg job: cmd (24s)` */
export function dockLine(state: UiState, now = Date.now()): DockSummary {
	const segments: string[] = [];
	const { done, total } = todoCounts(state.todos);
	if (total > 0) {
		const current = currentTodo(state.todos);
		segments.push(`☑ Todos ${done}/${total}${current ? `: ${current}` : ""}`);
	}
	const agents = runningAgents(state.subagents);
	if (agents.length > 0) {
		const oldest = Math.min(...agents.map((agent) => agent.startedAt));
		segments.push(`⚡ ${agents.length} agent${agents.length === 1 ? "" : "s"} (${seconds(now - oldest)})`);
	}
	const jobs = runningJobs(state.jobs);
	if (jobs.length > 0) {
		const job = jobs[0]!;
		const extra = jobs.length > 1 ? ` +${jobs.length - 1}` : "";
		segments.push(`⚙ ${jobs.length} bg job${jobs.length === 1 ? "" : "s"}: ${shortCommand(job.command)} (${seconds(now - job.startedAt)})${extra}`);
	}
	const queue = [...state.steering, ...state.followUp];
	if (queue.length > 0) {
		segments.push(`↳ ${queue.length} queued: ${shortCommand(queue[0]!)}`);
	}
	return { segments, hasContent: segments.length > 0 };
}

function shortCommand(command: string, limit = 40): string {
	const one = command.replace(/\s+/g, " ").trim();
	return one.length > limit ? `${one.slice(0, limit - 1)}…` : one;
}

export type ParsedInput =
	| { kind: "prompt"; text: string }
	| { kind: "command"; name: string; argument: string }
	| { kind: "bash"; command: string; excludeFromContext: boolean };

/**
 * Разбирает ввод: `!cmd` — bash в контексте, `!!cmd` — без контекста,
 * `/name args` — слэш-команда, всё остальное — промпт.
 */
export function parseInput(raw: string): ParsedInput {
	const text = raw.trim();
	if (!text) return { kind: "prompt", text: "" };
	if (text.startsWith("!!")) {
		const command = text.slice(2).trim();
		return command
			? { kind: "bash", command, excludeFromContext: true }
			: { kind: "prompt", text: "" };
	}
	if (text.startsWith("!")) {
		const command = text.slice(1).trim();
		return command ? { kind: "bash", command, excludeFromContext: false } : { kind: "prompt", text: "" };
	}
	if (text.startsWith("/")) {
		const [name, ...rest] = text.slice(1).split(/\s+/);
		return { kind: "command", name: name ?? "", argument: rest.join(" ") };
	}
	return { kind: "prompt", text };
}
