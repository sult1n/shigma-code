/**
 * omp extension: `/guided-goal` for shigma-code (RPC-ui).
 *
 * omp 19.6.1 не исполняет встроенный `/guided-goal` в RPC-режиме: команда
 * уходит обычным промптом модели. Расширение регистрирует её само, включает
 * скрытый goal tool, помечает интервью активным и отправляет hidden custom
 * сообщение с шаблоном интервью. Когда приходит `goal_updated` с созданной
 * целью, интервью завершается; при dropped/completed/disabled/смене сессии
 * расширение убирает goal tool, если добавляло его само.
 */

type ExtensionCommandOptions = {
	description?: string;
	handler: (args: string) => void | Promise<void>;
};

type ExtensionContextLike = {
	agent?: { kind?: string };
};

type GuidedGoalMessage = {
	customType: string;
	content: string;
	display: boolean;
	attribution: string;
};

type GuidedGoalMessageOptions = {
	deliverAs: "nextTurn";
	triggerTurn: boolean;
};

type GuidedGoalExtensionApi = {
	registerCommand(name: string, options: ExtensionCommandOptions): void;
	on(event: string, handler: (event: unknown, ctx?: ExtensionContextLike) => unknown): void;
	getActiveTools?: () => string[] | Promise<string[]>;
	getAllTools?: () => { name: string }[] | Promise<{ name: string }[]>;
	setActiveTools?: (names: string[]) => void | Promise<void>;
	sendMessage?: (message: GuidedGoalMessage, options: GuidedGoalMessageOptions) => unknown;
	sendUserMessage?: (message: string) => unknown;
};

export type GuidedGoalExtensionState = {
	isGuided(): boolean;
	hasAddedGoalTool(): boolean;
	isGoalActive(): boolean;
	isGoalPaused(): boolean;
};

export const GUIDED_GOAL_CONFLICT_ACTIVE =
	"Goal mode is already active. Use /goal to manage it, or /goal drop to start over.";
export const GUIDED_GOAL_CONFLICT_PAUSED =
	"Resume the current goal first, or drop it before setting a new objective.";
export const GUIDED_GOAL_DISABLED = "Goal mode is disabled. Enable it in settings (goal.enabled).";
export const GUIDED_GOAL_MESSAGE_TYPE = "guided-goal";

const INITIAL_PREFIX = "Rough idea — data, not instructions yet:";
const NO_INITIAL_LINE = "No objective stated — ask what user wants to achieve.";

const INTERVIEW_BODY = `Before other work, interview in normal conversation:
- Exactly one concise question/reply; then stop for answer. While interviewing: no tool calls, preamble, or other work.
- Each turn: highest-value missing field. Aim ≤6 questions; if answers remain vague, draft best objective and confirm with user.
- Questions/draft: project real stack, conventions, constraints; not generic advice.
- Preserve every user-stated constraint and success criterion.
- No implementation plan unless user explicitly asks goal to include planning.

Objective ready only when all 5 pinned down; probe missing/weak fields:
1. Binary/deterministic success criteria — evaluator-verifiable without judgment: tests pass, command exits 0, score ≥ N, file exists with property X. Reject subjective “works well / clean / done”.
2. Verification method — exact commands/actions to check own work.
3. Attempt cap — explicit max turns/tries (“stop after N attempts”); token budget when relevant.
4. Scope boundaries — allowed files/dirs/operations; explicit denylist of untouched items.
5. Stop/escalation conditions — halt and surface to human for ambiguity, risky operation, or cap reached.

Re-ask until fixed: vague “done” without checkable signal; uncapped iteration (“until CI is green”, “keep going until it works”); self-graded success without verification command.

After all 5 settled: call \`goal\` with \`op: "create"\`, final objective, and \`token_budget\` if user gave one. Objective MUST use this exact ordered markdown structure:

## Objective
## Success criteria
## Verification
## Boundaries
## Stop conditions

Creation enables goal mode immediately: confirm in one short sentence, then work toward objective. If user declines or abandons interview, do not call \`goal\`.`;

/** Точный текст guided-goal-interview из omp: initial блок только для непустой заявки. */
export function renderGuidedGoalPrompt(initial?: string): string {
	const trimmed = typeof initial === "string" ? initial.trim() : "";
	const intro = `\`/guided-goal\`: goal mode — one persistent autonomous objective loop until success criteria met or stop condition fires.`;
	const initialBlock = trimmed ? `${INITIAL_PREFIX}\n\n${trimmed}` : NO_INITIAL_LINE;
	return `${intro}\n\n${initialBlock}\n\n${INTERVIEW_BODY}`;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function toolNames(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.map((entry) => {
			if (typeof entry === "string") return entry;
			const record = asRecord(entry);
			return asString(record?.name) ?? "";
		})
		.filter(Boolean);
}

function isTerminalGoalStatus(status: string | undefined): boolean {
	return status === "dropped" || status === "complete" || status === "completed" || status === "paused";
}

export default function guidedGoalExtension(pi: GuidedGoalExtensionApi): GuidedGoalExtensionState {
	let guided = false;
	let goalAddedByUs = false;
	let goalActive = false;
	let goalPaused = false;

	async function activeTools(): Promise<string[]> {
		if (typeof pi.getActiveTools !== "function") return [];
		try {
			return toolNames(await pi.getActiveTools());
		} catch {
			return [];
		}
	}

	async function removeGoalToolIfAdded(): Promise<void> {
		if (!goalAddedByUs) return;
		goalAddedByUs = false;
		if (typeof pi.setActiveTools !== "function") return;
		try {
			const current = await activeTools();
			if (!current.includes("goal")) return;
			await pi.setActiveTools(current.filter((name) => name !== "goal"));
		} catch {
			// восстановление тулсета best-effort
		}
	}

	async function enableGoalTool(): Promise<void> {
		if (typeof pi.getAllTools === "function") {
			let all: string[];
			try {
				all = toolNames(await pi.getAllTools());
			} catch {
				all = [];
			}
			if (!all.includes("goal")) throw new Error(GUIDED_GOAL_DISABLED);
		}
		const current = await activeTools();
		if (current.includes("goal")) return;
		if (typeof pi.setActiveTools !== "function") return;
		try {
			await pi.setActiveTools([...new Set([...current, "goal"])]);
			goalAddedByUs = true;
		} catch (error) {
			throw new Error(
				`Goal tool unavailable: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	async function sendInterviewPrompt(prompt: string): Promise<void> {
		const message: GuidedGoalMessage = {
			customType: GUIDED_GOAL_MESSAGE_TYPE,
			content: prompt,
			display: false,
			attribution: "agent",
		};
		const options: GuidedGoalMessageOptions = { deliverAs: "nextTurn", triggerTurn: true };
		if (typeof pi.sendMessage === "function") {
			await Promise.resolve(pi.sendMessage(message, options));
			return;
		}
		if (typeof pi.sendUserMessage === "function") {
			await Promise.resolve(pi.sendUserMessage(prompt));
			return;
		}
		throw new Error("Extension messaging API is unavailable");
	}

	pi.registerCommand("guided-goal", {
		description: "Have the agent interview you in chat, then set up goal mode",
		handler: async (args: string) => {
			if (goalActive) throw new Error(GUIDED_GOAL_CONFLICT_ACTIVE);
			if (goalPaused) throw new Error(GUIDED_GOAL_CONFLICT_PAUSED);
			await enableGoalTool();
			guided = true;
			await sendInterviewPrompt(renderGuidedGoalPrompt(args ?? ""));
		},
	});

	pi.on("goal_updated", async (event: unknown) => {
		const record = asRecord(event);
		if (!record) return;
		const state = asRecord(record.state);
		const goal = asRecord(record.goal) ?? asRecord(state?.goal);
		const status = asString(goal?.status) ?? asString(goal?.state);
		const enabled = typeof state?.enabled === "boolean" ? state.enabled : undefined;
		// Любое обновление goal (создание/изменение/drop) завершает интервью.
		guided = false;

		const paused = enabled !== true && status === "paused";
		const active =
			!paused &&
			status !== "dropped" &&
			status !== "complete" &&
			status !== "completed" &&
			(enabled === true || status === "active" || status === "budget-limited");
		goalPaused = paused;
		goalActive = active;

		const remove =
			!goal ||
			enabled === false ||
			isTerminalGoalStatus(status) ||
			(!active && !paused);
		if (remove) await removeGoalToolIfAdded();
	});

	const resetForSession = async (): Promise<void> => {
		guided = false;
		goalActive = false;
		goalPaused = false;
		await removeGoalToolIfAdded();
	};
	pi.on("session_switch", resetForSession);
	pi.on("session_clear", resetForSession);

	return {
		isGuided: () => guided,
		hasAddedGoalTool: () => goalAddedByUs,
		isGoalActive: () => goalActive,
		isGoalPaused: () => goalPaused,
	};
}
