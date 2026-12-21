/**
 * omp extension: vibe mode for shigma-code.
 *
 * omp's interactive `/vibe` is TUI-only: RPC hosts have no `/vibe` builtin and
 * no `sessionModes` access. This extension exposes `/vibe on|off` over RPC,
 * appends the director prompt to the top-level session's system prompt, and
 * provides persistent worker tools (`vibe_spawn`, `vibe_send`, `vibe_wait`,
 * `vibe_kill`, `vibe_list`) backed by headless `omp --mode rpc-ui` child
 * processes. Existing coding tools are never filtered or blocked.
 */
import { VibeWorkerRuntime, type VibeWorkerSnapshot, type WorkerSpawner } from "./vibe-worker-runtime.ts";

type AgentKindContext = { agent?: { kind?: string } };

type RosterJob = {
	append?: (messages: Record<string, unknown>[]) => void;
	setActivity?: (text: string) => void;
	signal?: AbortSignal;
};

type RosterHandle = { close?: () => void | Promise<void> };

type ExtensionContextLike = AgentKindContext & {
	startAgent?: (spec: Record<string, unknown>, run: (job: RosterJob) => Promise<string | void>) => RosterHandle | Promise<RosterHandle>;
};

type VibeToolDefinition = {
	name: string;
	label: string;
	description: string;
	parameters: Record<string, unknown>;
	defaultInactive?: boolean;
	execute: (
		toolCallId: string,
		params: unknown,
		signal: AbortSignal,
		onUpdate: unknown,
		ctx?: ExtensionContextLike,
	) => Promise<{ content: { type: "text"; text: string }[]; details?: unknown; isError?: boolean }>;
};

type VibeExtensionApi = {
	registerCommand(
		name: string,
		options: { description?: string; handler: (args: string) => void | Promise<void> },
	): void;
	registerTool?: (definition: VibeToolDefinition) => void;
	on(event: string, handler: (event: unknown, ctx?: ExtensionContextLike) => unknown): void;
	getActiveTools?: () => string[] | Promise<string[]>;
	setActiveTools?: (names: string[]) => void | Promise<void>;
};

const VIBE_TOOL_NAMES = ["vibe_spawn", "vibe_send", "vibe_wait", "vibe_kill", "vibe_list"] as const;

const VIBE_SYSTEM_PROMPT = [
	"<vibe-mode>",
	"Vibe mode ON. You are DIRECTOR: use the available tools yourself (including `read`, `edit`, and `bash`) when appropriate, and delegate independent or large implementation workstreams to persistent workers.",
	"Use `vibe_spawn` to create fast/good persistent workers, `vibe_send` to steer a running worker or send the next turn, `vibe_wait` to collect results, `vibe_kill` to stop a worker, and `vibe_list` to inspect workers.",
	"You may read, edit files, and run shell/bash commands directly when it is appropriate; delegate independent or large workstreams to workers via `vibe_spawn`/`vibe_send`/`vibe_wait`/`vibe_kill`/`vibe_list`. Verify work by reading files and checking worker results.",
	"Workers are full coding agents: give each task a complete self-contained brief with files, constraints and acceptance criteria.",
	"Run independent workstreams concurrently across workers; use `vibe_wait` when you cannot proceed without a result. On each result, read the touched files to verify claims before building on them. Use `todo` for your own bookkeeping.",
	"Only if the vibe_* tools are unavailable, fall back to the `task` tool for delegation.",
	"Final outcome is yours: verify with `read`; do not take a worker's word for it.",
	"</vibe-mode>",
].join(" ");

export type VibeExtensionOptions = {
	spawn?: WorkerSpawner;
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	readyTimeoutMs?: number;
	killTimeoutMs?: number;
};

function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function toolError(message: string) {
	return { content: [{ type: "text" as const, text: message }], details: { error: message }, isError: true };
}

function snapshotLine(worker: VibeWorkerSnapshot, includeOutput = false): string {
	const parts = [
		`id=${worker.id}`,
		`name=${worker.name}`,
		`flavor=${worker.flavor}`,
		`status=${worker.status}`,
		`currentRunningTurn=${worker.currentRunningTurn ?? "none"}`,
		`lastError=${worker.lastError ?? "none"}`,
	];
	if (includeOutput) parts.push(`output=${worker.lastOutput ?? ""}`);
	return parts.join(" ");
}

export default function vibeModeExtension(pi: VibeExtensionApi, options: VibeExtensionOptions = {}): void {
	let enabled = false;
	let savedActiveTools: string[] | undefined;
	let toolsApplied = false;
	const rosterJobs = new Map<string, RosterJob>();
	const rosterHandles = new Map<string, RosterHandle>();

	const runtime = new VibeWorkerRuntime({
		spawn: options.spawn,
		cwd: options.cwd,
		env: options.env,
		readyTimeoutMs: options.readyTimeoutMs,
		killTimeoutMs: options.killTimeoutMs,
		onEvent: (event) => {
			if (event.type !== "worker_output") return;
			const job = rosterJobs.get(event.workerId);
			if (!job?.append) return;
			try {
				job.append([{ role: "assistant", content: [{ type: "text", text: event.text }], timestamp: Date.now() }]);
			} catch {
				// roster updates are best effort
			}
		},
	});

	const isMain = (ctx?: ExtensionContextLike): boolean => ctx?.agent?.kind !== "sub";

	async function applyTools(): Promise<void> {
		if (typeof pi.getActiveTools !== "function" || typeof pi.setActiveTools !== "function") return;
		try {
			const currentRaw = await pi.getActiveTools();
			if (!Array.isArray(currentRaw)) return;
			const current = currentRaw.map(String);
			if (!toolsApplied) savedActiveTools = [...current];
			const next = [...new Set([...current, ...VIBE_TOOL_NAMES])];
			await pi.setActiveTools(next);
			toolsApplied = true;
		} catch {
			// toolset updates are best effort; tools still enforce `enabled` in execute
		}
	}

	async function restoreTools(): Promise<void> {
		if (!toolsApplied) return;
		const previous = savedActiveTools;
		toolsApplied = false;
		savedActiveTools = undefined;
		if (!previous || typeof pi.setActiveTools !== "function") return;
		try {
			await pi.setActiveTools(previous);
		} catch {
			// ignore restore failure
		}
	}

	async function closeRoster(id: string): Promise<void> {
		rosterJobs.delete(id);
		const handle = rosterHandles.get(id);
		rosterHandles.delete(id);
		if (!handle?.close) return;
		try {
			await handle.close();
		} catch {
			// ignore roster close failure
		}
	}

	async function closeAllRosters(): Promise<void> {
		const ids = new Set([...rosterJobs.keys(), ...rosterHandles.keys()]);
		await Promise.all([...ids].map((id) => closeRoster(id)));
	}

	async function cleanupWorkers(): Promise<void> {
		await runtime.stopAll();
		await closeAllRosters();
	}

	async function attachRoster(ctx: ExtensionContextLike | undefined, worker: VibeWorkerSnapshot, instruction: string): Promise<void> {
		if (typeof ctx?.startAgent !== "function" || !isMain(ctx)) return;
		try {
			const handle = await ctx.startAgent(
				{
					name: worker.name,
					agent: `vibe-${worker.flavor}`,
					description: `Vibe ${worker.flavor} worker ${worker.id}`,
					task: instruction,
					onMessage: async (message: unknown) => {
						const text = typeof asRecord(message).text === "string" ? String(asRecord(message).text).trim() : "";
						if (text) runtime.send(worker.id, text);
					},
					onFollowUp: async (message: unknown) => {
						const text = typeof asRecord(message).text === "string" ? String(asRecord(message).text).trim() : "";
						if (!text) return "";
						try {
							runtime.send(worker.id, text);
							const done = await runtime.whenIdle(worker.id);
							if (!done) return "";
							if (done.lastError) return `Worker error: ${done.lastError}`;
							return done.lastOutput ?? "";
						} catch (error) {
							return `Worker error: ${error instanceof Error ? error.message : String(error)}`;
						}
					},
				},
				async (job) => {
					rosterJobs.set(worker.id, job);
					job.setActivity?.("waiting for worker");
					const done = await runtime.whenIdle(worker.id);
					if (!done) return "";
					if (done.lastError) return `Worker error: ${done.lastError}`;
					return done.lastOutput ?? "";
				},
			);
			if (handle) rosterHandles.set(worker.id, handle);
		} catch {
			// Agent Hub roster is best effort; tools and worker process keep working.
		}
	}

	pi.registerCommand("vibe", {
		description: "Toggle vibe mode (use tools directly or delegate work to persistent fast/good workers)",
		handler: async (args: string) => {
			const raw = String(args ?? "")
				.trim()
				.toLowerCase();
			const next = raw === "on" ? true : raw === "off" ? false : !enabled;
			if (next) {
				enabled = true;
				await applyTools();
			} else {
				enabled = false;
				await restoreTools();
				await cleanupWorkers();
			}
		},
	});

	// omp native vibe belongs to one transcript: new/switch clears it.
	pi.on("session_switch", async () => {
		enabled = false;
		await restoreTools();
		await cleanupWorkers();
	});
	pi.on("session_clear", async () => {
		enabled = false;
		await restoreTools();
		await cleanupWorkers();
	});
	pi.on("session_shutdown", async () => {
		enabled = false;
		await cleanupWorkers();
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

	if (typeof pi.registerTool !== "function") return;

	const tools: VibeToolDefinition[] = [
		{
			name: "vibe_spawn",
			label: "Spawn vibe worker",
			description:
				"Spawn a persistent worker process (headless omp) and start its first turn in the background. flavor is a fast/good role label; the worker uses omp's configured model. Use vibe_wait to collect results.",
			parameters: {
				type: "object",
				properties: {
					flavor: { type: "string", enum: ["fast", "good"], description: "Worker role label: fast or good (default good)." },
					name: { type: "string", description: "Optional unique worker name." },
					instruction: { type: "string", description: "Complete self-contained brief for the worker's first turn." },
				},
				required: ["instruction"],
				additionalProperties: false,
			},
			defaultInactive: true,
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				if (!enabled) return toolError("Vibe mode is not active.");
				try {
					const raw = asRecord(params);
					const instruction = typeof raw.instruction === "string" ? raw.instruction.trim() : "";
					if (!instruction) return toolError("instruction is required.");
					const worker = runtime.spawn({ instruction, flavor: raw.flavor, name: raw.name });
					await attachRoster(ctx, worker, instruction);
					const current = runtime.list().find((entry) => entry.id === worker.id) ?? worker;
					const text = `Spawned vibe worker ${current.name} (${current.id}) with flavor ${current.flavor}; status=${current.status}. Flavor is a role label; omp's configured model is used. The first turn runs in the background; use vibe_wait to collect it.`;
					return { content: [{ type: "text", text }], details: { worker: current } };
				} catch (error) {
					return toolError(error instanceof Error ? error.message : String(error));
				}
			},
		},
		{
			name: "vibe_send",
			label: "Send to vibe worker",
			description:
				"Send a message to a persistent worker (by id or name). If the worker is busy, the message is steered into the current turn; otherwise it starts a new turn in the same process.",
			parameters: {
				type: "object",
				properties: {
					worker: { type: "string", description: "Worker id or name." },
					message: { type: "string", description: "Message to steer into the current turn or start a new turn." },
				},
				required: ["worker", "message"],
				additionalProperties: false,
			},
			defaultInactive: true,
			execute: async (_toolCallId, params, _signal, _onUpdate) => {
				if (!enabled) return toolError("Vibe mode is not active.");
				try {
					const raw = asRecord(params);
					const result = runtime.send(String(raw.worker ?? ""), raw.message);
					const verb = result.action === "steered" ? "Steered into active turn" : "Started new turn";
					return {
						content: [{ type: "text", text: `${verb} on worker ${result.name} (${result.worker}); status=${result.status}${result.turnId ? ` turn=${result.turnId}` : ""}.` }],
						details: result,
					};
				} catch (error) {
					return toolError(error instanceof Error ? error.message : String(error));
				}
			},
		},
		{
			name: "vibe_wait",
			label: "Wait for vibe workers",
			description:
				"Wait for current turns of the specified workers (or all running workers) to finish, or until timeout. Returns statuses and truncated last output.",
			parameters: {
				type: "object",
				properties: {
					workers: { type: "array", items: { type: "string" }, description: "Worker ids or names to wait for. Omit for all workers." },
					timeoutSeconds: { type: "number", description: "Timeout in seconds (default 30, max 300)." },
				},
				additionalProperties: false,
			},
			defaultInactive: true,
			execute: async (_toolCallId, params, _signal, _onUpdate) => {
				if (!enabled) return toolError("Vibe mode is not active.");
				try {
					const raw = asRecord(params);
					if (raw.workers !== undefined && !Array.isArray(raw.workers)) return toolError("workers must be an array of worker ids or names.");
					const result = await runtime.wait({ workers: raw.workers, timeoutSeconds: raw.timeoutSeconds });
					const text =
						result.workers.length === 0
							? "No vibe workers."
							: `${result.timedOut ? "Wait timed out." : "Wait finished."}\n${result.workers.map((worker) => snapshotLine(worker, true)).join("\n")}`;
					return { content: [{ type: "text", text }], details: result };
				} catch (error) {
					return toolError(error instanceof Error ? error.message : String(error));
				}
			},
		},
		{
			name: "vibe_kill",
			label: "Kill vibe worker",
			description: "Stop and remove a persistent worker process (by id or name). Waits until the process has exited.",
			parameters: {
				type: "object",
				properties: {
					worker: { type: "string", description: "Worker id or name." },
				},
				required: ["worker"],
				additionalProperties: false,
			},
			defaultInactive: true,
			execute: async (_toolCallId, params, _signal, _onUpdate) => {
				if (!enabled) return toolError("Vibe mode is not active.");
				try {
					const raw = asRecord(params);
					const result = await runtime.kill(String(raw.worker ?? ""));
					await closeRoster(result.id);
					const text = `Killed vibe worker ${result.name} (${result.id}); killed=${result.killed}; status=${result.status}.`;
					return { content: [{ type: "text", text }], details: result };
				} catch (error) {
					return toolError(error instanceof Error ? error.message : String(error));
				}
			},
		},
		{
			name: "vibe_list",
			label: "List vibe workers",
			description: "List active persistent vibe workers with id, name, flavor, status, currentRunningTurn and lastError.",
			parameters: {
				type: "object",
				properties: {},
				additionalProperties: false,
			},
			defaultInactive: true,
			execute: async () => {
				if (!enabled) return toolError("Vibe mode is not active.");
				const workers = runtime.list();
				const text = workers.length === 0 ? "No vibe workers." : workers.map((worker) => snapshotLine(worker)).join("\n");
				return { content: [{ type: "text", text }], details: { workers } };
			},
		},
	];

	for (const tool of tools) pi.registerTool(tool);
}
