/**
 * omp extension: plan mode for shigma-code.
 *
 * omp 19.4.0 has no RPC command for plan mode, so shigma-code loads this file
 * explicitly (`--extension`) and toggles it through the local `/plan on|off`
 * command. While enabled, write-like tools are removed from the active set and
 * blocked by the tool_call hook; the agent gets a read-only planning prompt.
 */

type PlanExtensionApi = {
	registerCommand(
		name: string,
		options: { description?: string; handler: (args: string) => void | Promise<void> },
	): void;
	getActiveTools(): string[];
	setActiveTools(toolNames: string[]): Promise<void>;
	on(event: string, handler: (event: unknown) => unknown): void;
};

const MUTATING_TOOLS: Record<string, true> = {
	write: true,
	edit: true,
	multiedit: true,
	apply_patch: true,
	ast_edit: true,
	eval: true,
};

const PLAN_SYSTEM_PROMPT = [
	"Plan mode is active.",
	"The working tree is read-only: do not create, edit, delete, or rename files, and do not run state-changing commands.",
	"Investigate with read-only tools, then present a concrete, ordered implementation plan and wait for the user to approve it or turn plan mode off.",
	"Do not claim that any changes were made.",
].join(" ");

export default function planModeExtension(pi: PlanExtensionApi): void {
	let enabled = false;
	let previousTools: string[] | undefined;

	const filterTools = (tools: readonly string[]): string[] =>
		tools.filter((name) => MUTATING_TOOLS[name.toLowerCase()] !== true);

	const reapply = async (): Promise<void> => {
		if (!enabled) return;
		const current = pi.getActiveTools();
		if (current.some((name) => MUTATING_TOOLS[name.toLowerCase()] === true)) previousTools = [...current];
		await pi.setActiveTools(filterTools(current));
	};

	pi.registerCommand("plan", {
		description: "Toggle plan mode (agent plans before executing)",
		handler: async (args: string) => {
			const raw = String(args ?? "")
				.trim()
				.toLowerCase();
			const next = raw === "on" ? true : raw === "off" ? false : !enabled;
			if (next === enabled) return;
			if (next) {
				previousTools = pi.getActiveTools();
				await pi.setActiveTools(filterTools(previousTools));
				enabled = true;
			} else {
				enabled = false;
				if (previousTools) await pi.setActiveTools(previousTools);
				previousTools = undefined;
			}
		},
	});

	pi.on("session_start", reapply);
	pi.on("session_switch", reapply);
	pi.on("session_clear", reapply);

	pi.on("before_agent_start", (event: unknown) => {
		if (!enabled) return undefined;
		let base: string[] = [];
		if (event && typeof event === "object" && "systemPrompt" in event) {
			const candidate = event.systemPrompt;
			if (Array.isArray(candidate)) base = candidate.filter((part): part is string => typeof part === "string");
		}
		return { systemPrompt: [...base, PLAN_SYSTEM_PROMPT] };
	});

	pi.on("tool_call", (event: unknown) => {
		if (!enabled) return undefined;
		let name = "";
		if (event && typeof event === "object") {
			const record = event as { toolName?: unknown; name?: unknown };
			const raw = record.toolName ?? record.name;
			if (typeof raw === "string") name = raw.toLowerCase();
		}
		if (!Object.hasOwn(MUTATING_TOOLS, name)) return undefined;
		return {
			block: true,
			reason: "Plan mode is active: the working tree is read-only. Present an implementation plan instead of modifying files.",
		};
	});
}
