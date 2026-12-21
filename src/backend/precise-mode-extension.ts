/**
 * omp extension: precise mode fallback for shigma-code.
 *
 * omp 19.6.1 не отдаёт в RPC-режиме классификатор/Jev-режим precise, поэтому
 * shigma-code подключает это расширение (`--extension`) и переключает его
 * локальной командой `/precise on|off`. Режим prompt-only: в системный
 * промпт добавляется требование к точности и проверке фактов, инструменты не
 * фильтруются и не блокируются.
 */

type PreciseExtensionApi = {
	registerCommand(
		name: string,
		options: { description?: string; handler: (args: string) => void | Promise<void> },
	): void;
	on(event: string, handler: (event: unknown) => unknown): void;
};

const PRECISE_SYSTEM_PROMPT = [
	"Precise mode is active.",
	"Be rigorous and exact: verify assumptions against the actual code, files and command output before answering.",
	"Prefer minimal, well-targeted changes; quote paths, symbols and observed results accurately.",
	"Do not guess, extrapolate or claim results that were not actually observed; if something is unknown, inspect it or state that it is unverified.",
	"Double-check edits and summarize only what was actually done.",
].join(" ");

export default function preciseModeExtension(pi: PreciseExtensionApi): void {
	let enabled = false;

	pi.registerCommand("precise", {
		description: "Toggle precise mode (rigorous, verified answers)",
		handler: (args: string) => {
			const raw = String(args ?? "")
				.trim()
				.toLowerCase();
			const next = raw === "on" ? true : raw === "off" ? false : !enabled;
			enabled = next;
		},
	});

	// Режим принадлежит одному транскрипту: смена/очистка сессии его сбрасывает.
	pi.on("session_switch", () => {
		enabled = false;
	});
	pi.on("session_clear", () => {
		enabled = false;
	});

	pi.on("before_agent_start", (event: unknown) => {
		if (!enabled) return undefined;
		let base: string[] = [];
		if (event && typeof event === "object" && "systemPrompt" in event) {
			const candidate = event.systemPrompt;
			if (Array.isArray(candidate)) base = candidate.filter((part): part is string => typeof part === "string");
		}
		return { systemPrompt: [...base, PRECISE_SYSTEM_PROMPT] };
	});
}
