/**
 * omp extension: shigma-code prompt/context trimming.
 *
 * 1. Always adds a no-emoji instruction to the system prompt.
 * 2. Rewrites outgoing provider payloads:
 *    - drops the `o2ctl mcp` section from the bash tool when no MCP tools are active;
 *    - removes the long `(configured models: ...)` fallback chains from the task tool's
 *      `# Available Agents` list while keeping agent names, roles and capabilities.
 * 3. Prunes consumed/stale hidden context messages after each response:
 *    - completed/dropped goal context (while keeping the objective of an active goal);
 *    - completed/abandoned todo items (and the whole todo block when nothing is open);
 *    - already-delivered async subagent results, IRC messages, eval-state/date/todo reminders.
 *
 * The extension only changes what is sent to the LLM; the session transcript stays intact.
 */

type ExtensionContextLike = {
	sessionManager?: {
		getEntries?: () => unknown[];
		getBranch?: () => unknown[];
	};
};

type ExtensionApi = {
	on(event: string, handler: (event: unknown, ctx?: ExtensionContextLike) => unknown): void;
};

export type HarnessTuningOptions = {
	now?: () => number;
};

export const NO_EMOJI_INSTRUCTION = "Do not use emojis or emoticons in your responses.";

const EPHEMERAL_CUSTOM_TYPES: Record<string, true> = {
	"async-result": true,
	"async-notify": true,
	"launch-completion": true,
	"irc:incoming": true,
	"irc:relay": true,
	"irc:workpool": true,
	"eval-state-context": true,
	"mid-run-todo-nudge": true,
	"todo-error-reminder": true,
	"date-cwd-reminder": true,
};

const GOAL_CONTEXT_TYPES: Record<string, true> = {
	"goal-mode-context": true,
	"goal-context": true,
	goal_context: true,
};
const TODO_CONTEXT_TYPES: Record<string, true> = {
	todo_context: true,
	"todo-context": true,
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value : undefined;
}

function messageTimestamp(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const parsed = Date.parse(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return undefined;
}

/** Remove the MCP mount section from the bash tool description. */
export function stripMcpSection(description: string): string {
	const lines = description.split("\n");
	const start = lines.findIndex((line) => line.trim() === "MCP servers (ephemeral, this session):");
	if (start < 0) return description;
	let end = start + 1;
	while (end < lines.length) {
		const line = lines[end]!;
		if (line.startsWith("- ") || line.trim() === "") {
			end += 1;
			continue;
		}
		break;
	}
	const before = lines.slice(0, start);
	const after = lines.slice(end);
	if (before.length > 0 && after.length > 0 && before[before.length - 1]!.trim() !== "" && after[0]!.trim() !== "") {
		before.push("");
	}
	return [...before, ...after].join("\n").replace(/\n{3,}/g, "\n\n");
}

/** Remove auto-generated `(configured models: ...)` fallback chains from the task description. */
export function compactTaskDescription(description: string): string {
	const marker = "(configured models:";
	let out = "";
	let cursor = 0;
	for (;;) {
		const start = description.indexOf(marker, cursor);
		if (start < 0) {
			out += description.slice(cursor);
			break;
		}
		out += description.slice(cursor, start);
		let depth = 0;
		let end = start;
		for (; end < description.length; end += 1) {
			const char = description[end];
			if (char === "(") depth += 1;
			else if (char === ")") {
				depth -= 1;
				if (depth === 0) {
					end += 1;
					break;
				}
			}
		}
		cursor = end;
		out = out.replace(/[ \t]+$/, "");
	}
	return out;
}

export function transformToolDescription(name: string, description: string, hasMcpTools: boolean): string {
	if (name === "bash" && !hasMcpTools) return stripMcpSection(description);
	if (name === "task") return compactTaskDescription(description);
	return description;
}

function isMcpToolName(name: string): boolean {
	return /^mcp__/i.test(name) || /^mcp[_-]/i.test(name);
}

/** Walk provider tool definitions (OpenAI, Anthropic, Responses, Google) and collect names. */
function collectToolNames(payload: unknown): string[] {
	const names: string[] = [];
	const visitTools = (value: unknown): void => {
		if (!Array.isArray(value)) return;
		for (const item of value) {
			const record = asRecord(item);
			if (!record) continue;
			const fn = asRecord(record.function);
			if (typeof fn?.name === "string") names.push(fn.name);
			if (typeof record.name === "string") names.push(record.name);
			if (Array.isArray(record.functionDeclarations)) visitTools(record.functionDeclarations);
		}
	};
	const visit = (value: unknown, depth: number): void => {
		if (depth > 4) return;
		const record = asRecord(value);
		if (!record) return;
		for (const key of ["tools", "functions"]) {
			if (Array.isArray(record[key])) visitTools(record[key]);
		}
		if (Array.isArray(record.functionDeclarations)) visitTools(record.functionDeclarations);
		for (const key of ["payload", "request", "body"]) {
			const nested = asRecord(record[key]);
			if (nested) visit(nested, depth + 1);
		}
	};
	visit(payload, 0);
	return names;
}

function rewriteToolList(list: unknown, hasMcpTools: boolean, onChange: () => void): void {
	if (!Array.isArray(list)) return;
	const rewriteNamed = (record: Record<string, unknown>): void => {
		const name = asString(record.name);
		const description = asString(record.description);
		if (!name || !description) return;
		const next = transformToolDescription(name, description, hasMcpTools);
		if (next !== description) {
			record.description = next;
			onChange();
		}
	};
	for (const item of list) {
		const record = asRecord(item);
		if (!record) continue;
		const fn = asRecord(record.function);
		if (fn) rewriteNamed(fn);
		if (Array.isArray(record.functionDeclarations)) rewriteToolList(record.functionDeclarations, hasMcpTools, onChange);
		rewriteNamed(record);
	}
}

function transformSystemText(text: string, hasMcpTools: boolean): string {
	let out = text;
	if (!hasMcpTools) out = stripMcpSection(out);
	out = compactTaskDescription(out);
	return out;
}

function transformSystemField(value: unknown, hasMcpTools: boolean, onChange: () => void): unknown {
	if (typeof value === "string") {
		const next = transformSystemText(value, hasMcpTools);
		if (next !== value) onChange();
		return next;
	}
	if (!Array.isArray(value)) return value;
	let changed = false;
	const next = value.map((entry) => {
		if (typeof entry === "string") {
			const text = transformSystemText(entry, hasMcpTools);
			if (text !== entry) changed = true;
			return text;
		}
		const record = asRecord(entry);
		if (!record || typeof record.text !== "string") return entry;
		const text = transformSystemText(record.text, hasMcpTools);
		if (text === record.text) return entry;
		changed = true;
		return { ...record, text };
	});
	if (changed) onChange();
	return next;
}

function transformPayloadObject(payload: unknown, hasMcpTools: boolean, state: { changed: boolean }, depth = 0): unknown {
	const record = asRecord(payload);
	if (!record || depth > 4) return payload;
	const onChange = (): void => {
		state.changed = true;
	};
	for (const key of ["tools", "functions"]) {
		if (Array.isArray(record[key])) rewriteToolList(record[key], hasMcpTools, onChange);
	}
	if (Array.isArray(record.functionDeclarations)) rewriteToolList(record.functionDeclarations, hasMcpTools, onChange);
	for (const key of ["system", "instructions"]) {
		if (key in record) {
			const next = transformSystemField(record[key], hasMcpTools, onChange);
			if (next !== record[key]) record[key] = next;
		}
	}
	for (const key of ["payload", "request", "body"]) {
		const nested = asRecord(record[key]);
		if (nested) transformPayloadObject(nested, hasMcpTools, state, depth + 1);
	}
	return payload;
}

/** Rewrite a provider request payload in place and return it. */
export function transformProviderPayload<T>(payload: T): T {
	const names = collectToolNames(payload);
	const hasMcpTools = names.some(isMcpToolName);
	const state = { changed: false };
	transformPayloadObject(payload, hasMcpTools, state);
	return payload;
}

function taskHasOpenItems(inner: string): boolean {
	return inner.split("\n").some((line) => {
		const match = line.match(/^\s*-\s*\[([^\]]+)\]/);
		return Boolean(match && match[1] !== "completed" && match[1] !== "abandoned" && match[1] !== "cancelled");
	});
}

/** Strip completed/abandoned todo items; return null when no open item remains. */
export function sanitizeTodoBlock(block: string): string | null {
	const match = block.match(/^<todo_context>([\s\S]*?)<\/todo_context>$/);
	if (!match) return taskHasOpenItems(block) ? block : null;
	if (!taskHasOpenItems(match[1]!)) return null;
	const lines = match[1]!.replace(/^\n/, "").replace(/\n$/, "").split("\n");
	const prefix: string[] = [];
	const overall: string[] = [];
	let currentPhase: { header: string; body: string[] } | undefined;
	const phases: Array<{ header: string; body: string[] }> = [];
	const loose: string[] = [];
	let dropped = false;
	const flushPhase = (): void => {
		if (!currentPhase) return;
		phases.push(currentPhase);
		currentPhase = undefined;
	};
	for (const line of lines) {
		const taskMatch = line.match(/^\s*-\s*\[([^\]]+)\]/);
		if (taskMatch) {
			const status = taskMatch[1]!.trim().toLowerCase();
			if (status === "completed" || status === "abandoned" || status === "cancelled") {
				dropped = true;
				continue;
			}
			if (currentPhase) currentPhase.body.push(line);
			else loose.push(line);
			continue;
		}
		if (/^Overall:/.test(line)) {
			overall.push(line);
			continue;
		}
		if (/^\s*-\s+/.test(line)) {
			flushPhase();
			currentPhase = { header: line, body: [] };
			continue;
		}
		if (line.trim() === "") {
			if (currentPhase) currentPhase.body.push(line);
			else if (overall.length === 0) prefix.push(line);
			continue;
		}
		if (currentPhase) currentPhase.body.push(line);
		else if (overall.length === 0) prefix.push(line);
		else loose.push(line);
	}
	flushPhase();
	if (!dropped) return block;
	const keptPhases = phases.filter((phase) => phase.body.some((line) => /^\s*-\s*\[/.test(line)));
	if (loose.length === 0 && keptPhases.length === 0) return null;
	const outLines = [...prefix, ...overall];
	for (const phase of keptPhases) outLines.push(phase.header, ...phase.body);
	if (loose.length > 0) outLines.push(...loose);
	const body = outLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
	if (!body) return null;
	return `<todo_context>\n${body}\n</todo_context>`;
}

export function sanitizeGoalModeContent(content: string, goalActive: boolean | undefined): string | null {
	let out = content;
	if (goalActive === false) {
		out = out.replace(/<goal_context>[\s\S]*?<\/goal_context>/g, "");
	}
	const todoMatch = out.match(/<todo_context>[\s\S]*?<\/todo_context>/);
	if (todoMatch) {
		const sanitized = sanitizeTodoBlock(todoMatch[0]);
		if (sanitized === null) out = out.replace(todoMatch[0], "");
		else if (sanitized !== todoMatch[0]) out = out.replace(todoMatch[0], sanitized);
	}
	out = out.replace(/\n{3,}/g, "\n\n").trim();
	return out || null;
}

export type SanitizeContextOptions = {
	/** Messages older than this timestamp (ms) are consumed ephemeral context. */
	consumedBefore?: number;
	/** false = no active goal, true = active/paused goal, undefined = unknown (keep goal). */
	goalActive?: boolean;
};

/** Filter hidden custom context messages before they are sent to the model. */
export function sanitizeContextMessages(
	messages: readonly unknown[],
	options: SanitizeContextOptions = {},
): { messages: unknown[]; changed: boolean } {
	const cutoff = options.consumedBefore;
	let changed = false;
	const out: unknown[] = [];
	for (const message of messages) {
		const record = asRecord(message);
		if (!record || record.role !== "custom") {
			out.push(message);
			continue;
		}
		const customType = asString(record.customType) ?? "";
		const timestamp = messageTimestamp(record.timestamp);
		if (EPHEMERAL_CUSTOM_TYPES[customType] === true) {
			if (cutoff !== undefined && timestamp !== undefined && timestamp < cutoff) {
				changed = true;
				continue;
			}
			out.push(message);
			continue;
		}
		if (GOAL_CONTEXT_TYPES[customType] === true || TODO_CONTEXT_TYPES[customType] === true) {
			const content = typeof record.content === "string" ? record.content : undefined;
			if (content === undefined) {
				out.push(message);
				continue;
			}
			let next: string | null;
			if (TODO_CONTEXT_TYPES[customType] === true) {
				const match = content.match(/<todo_context>[\s\S]*?<\/todo_context>/);
				next = match ? sanitizeTodoBlock(match[0]) : taskHasOpenItems(content) ? content : null;
			} else {
				next = sanitizeGoalModeContent(content, options.goalActive);
			}
			if (next === null) {
				changed = true;
				continue;
			}
			if (next !== content) {
				changed = true;
				out.push({ ...record, content: next });
			} else {
				out.push(message);
			}
			continue;
		}
		out.push(message);
	}
	return { messages: out, changed };
}

function goalActiveFromEvent(event: unknown): boolean | undefined {
	const record = asRecord(event);
	if (!record) return undefined;
	const state = asRecord(record.state);
	const goal = asRecord(record.goal) ?? asRecord(state?.goal);
	if (!goal) return false;
	const status = (asString(goal.status) ?? asString(goal.state) ?? "").toLowerCase();
	if (status === "dropped" || status === "complete" || status === "completed" || status === "inactive") return false;
	if (state && state.enabled === false) return false;
	return true;
}

function goalActiveFromEntries(ctx: ExtensionContextLike | undefined): boolean | undefined {
	let entries: unknown[] | undefined;
	try {
		entries = ctx?.sessionManager?.getEntries?.() ?? ctx?.sessionManager?.getBranch?.();
	} catch {
		return undefined;
	}
	if (!Array.isArray(entries)) return undefined;
	for (let index = entries.length - 1; index >= 0; index -= 1) {
		const entry = asRecord(entries[index]);
		if (!entry || entry.type !== "mode_change") continue;
		const mode = asString(entry.mode);
		if (mode === "goal" || mode === "goal_paused") return true;
		const data = asRecord(entry.data);
		const goal = asRecord(data?.goal);
		if (goal) {
			const status = (asString(goal.status) ?? asString(goal.state) ?? "").toLowerCase();
			if (status === "complete" || status === "completed" || status === "dropped" || status === "inactive") return false;
			if (status === "active" || status === "paused" || status === "budget-limited") return true;
		}
		if (mode === "none" || mode === "plan" || mode === "vibe" || mode === "precise") return false;
	}
	return undefined;
}

export default function harnessTuningExtension(pi: ExtensionApi, options: HarnessTuningOptions = {}): void {
	const now = options.now ?? (() => Date.now());
	let consumedBefore = now();
	let trackedGoalActive: boolean | undefined;

	const resetCutoff = (): void => {
		consumedBefore = now();
		trackedGoalActive = undefined;
	};

	pi.on("before_agent_start", (event: unknown) => {
		const record = asRecord(event);
		if (!record) return undefined;
		const raw = record.systemPrompt;
		const current = Array.isArray(raw)
			? raw.filter((part): part is string => typeof part === "string")
			: typeof raw === "string"
				? [raw]
				: [];
		if (current.some((line) => line.includes("Do not use emojis"))) return undefined;
		return { systemPrompt: [...current, NO_EMOJI_INSTRUCTION] };
	});

	pi.on("before_provider_request", (event: unknown) => {
		const record = asRecord(event);
		if (!record || !("payload" in record)) return undefined;
		transformProviderPayload(record.payload);
		return record.payload;
	});

	pi.on("context", (event: unknown, ctx?: ExtensionContextLike) => {
		const record = asRecord(event);
		const messages = Array.isArray(record?.messages) ? record.messages : undefined;
		if (!messages) return undefined;
		const fromEntries = goalActiveFromEntries(ctx);
		const goalActive = trackedGoalActive ?? fromEntries;
		const result = sanitizeContextMessages(messages, { consumedBefore, goalActive });
		return result.changed ? { messages: result.messages } : undefined;
	});

	pi.on("goal_updated", (event: unknown) => {
		const active = goalActiveFromEvent(event);
		if (active !== undefined) trackedGoalActive = active;
	});

	pi.on("agent_end", () => {
		consumedBefore = now();
	});
	pi.on("session_start", resetCutoff);
	pi.on("session_switch", resetCutoff);
	pi.on("session_clear", resetCutoff);
}
