/**
 * omp extension: plan mode fallback for shigma-code.
 *
 * omp < 19.8.3 has no native RPC plan mode, so shigma-code loads this file
 * explicitly (`--extension`) and toggles it through the local `/plan on|off`
 * command. While enabled, the extension appends a read-only planning prompt
 * to the system prompt; tools themselves are not filtered or blocked.
 * On omp >= 19.8.3 shigma-code uses the native `/plan`.
 */

type PlanExtensionApi = {
	registerCommand(
		name: string,
		options: { description?: string; handler: (args: string) => void | Promise<void> },
	): void;
	on(event: string, handler: (event: unknown) => unknown): void;
};

const PLAN_SYSTEM_PROMPT = [
	"Plan mode is active.",
	"The working tree is read-only: do not create, edit, delete, rename, or overwrite files.",
	"Do not run mutating shell commands (redirections, sed -i, git commit, package installs, etc.).",
	"Use read, glob, grep and read-only shell commands only for investigation.",
	"Then present a concrete, ordered implementation plan and wait for the user to approve it or turn plan mode off.",
	"Do not claim that any changes were made.",
].join(" ");

export default function planModeExtension(pi: PlanExtensionApi): void {
	let enabled = false;

	pi.registerCommand("plan", {
		description: "Toggle plan mode (agent plans before executing)",
		handler: (args: string) => {
			const raw = String(args ?? "")
				.trim()
				.toLowerCase();
			const next = raw === "on" ? true : raw === "off" ? false : !enabled;
			enabled = next;
		},
	});

	pi.on("before_agent_start", (event: unknown) => {
		if (!enabled) return undefined;
		let base: string[] = [];
		if (event && typeof event === "object" && "systemPrompt" in event) {
			const candidate = event.systemPrompt;
			if (Array.isArray(candidate)) base = candidate.filter((part): part is string => typeof part === "string");
		}
		return { systemPrompt: [...base, PLAN_SYSTEM_PROMPT] };
	});
}
