/**
 * omp extension: vibe mode for shigma-code.
 *
 * omp's interactive `/vibe` is TUI-only: RPC hosts have no `/vibe` builtin and
 * no `sessionModes` access. This extension exposes `/vibe on|off` over RPC and
 * appends the director prompt to the top-level session's system prompt; tools
 * themselves are not filtered or blocked. Subagents keep their full coding
 * tools: the prompt only applies to the top-level (`kind === "main"`) session.
 */

type ExtensionContextLike = {
	agent?: { kind?: string };
};

type VibeExtensionApi = {
	registerCommand(
		name: string,
		options: { description?: string; handler: (args: string) => void | Promise<void> },
	): void;
	on(event: string, handler: (event: unknown, ctx?: ExtensionContextLike) => unknown): void;
};

const VIBE_SYSTEM_PROMPT = [
	"<vibe-mode>",
	"Vibe mode ON. You are DIRECTOR: delegate all implementation work to worker subagents via the `task` tool.",
	"NEVER edit files, run shell/bash, patch files, or build anything yourself; do not use write, edit, apply_patch, eval, or bash tools directly. Verify work by reading files.",
	"Workers are full coding agents: give each task a complete self-contained brief with files, constraints and acceptance criteria.",
	"Run independent workstreams concurrently (one `task` call with multiple tasks or separate task calls); use `wait` when you cannot proceed without a result.",
	"On each result, read the touched files to verify claims before building on them. Use `todo` for your own bookkeeping.",
	"Final outcome is yours: verify with `read`; do not take a worker's word for it.",
	"</vibe-mode>",
].join(" ");

export default function vibeModeExtension(pi: VibeExtensionApi): void {
	let enabled = false;

	const isMain = (ctx?: ExtensionContextLike): boolean => ctx?.agent?.kind !== "sub";

	pi.registerCommand("vibe", {
		description: "Toggle vibe mode (director delegates work to worker subagents)",
		handler: (args: string) => {
			const raw = String(args ?? "")
				.trim()
				.toLowerCase();
			const next = raw === "on" ? true : raw === "off" ? false : !enabled;
			enabled = next;
		},
	});

	// omp native vibe belongs to one transcript: new/switch clears it.
	pi.on("session_switch", () => {
		enabled = false;
	});
	pi.on("session_clear", () => {
		enabled = false;
	});

	pi.on("before_agent_start", (event: unknown, ctx?: ExtensionContextLike) => {
		if (!enabled || !isMain(ctx)) return undefined;
		let base: string[] = [];
		if (event && typeof event === "object" && "systemPrompt" in event) {
			const candidate = event.systemPrompt;
			if (Array.isArray(candidate)) base = candidate.filter((part): part is string => typeof part === "string");
		}
		return { systemPrompt: [...base, VIBE_SYSTEM_PROMPT] };
	});
}
