/**
 * Convert `get_messages` output into transcript blocks so switching sessions
 * replaces the whole on-screen transcript with the selected history.
 */
import type { Block, SessionState, ThinkingBlock, ToolBlock } from "../../../state/types.ts";
import { normalizeGoalState } from "../../../state/goal.ts";
import { truncateToolOutput } from "../../resilience/stream-sanitizer.ts";
import { compactToolDetails } from "../../../state/details.ts";

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : undefined;
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		const value = rec(block);
		if (!value) continue;
		if (typeof value.text === "string") parts.push(value.text);
		else if (typeof value.thinking === "string" && value.type === "thinking") continue;
	}
	return parts.join("\n").trim();
}

function timestampOf(value: unknown, fallback: number): number {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const parsed = Date.parse(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return fallback;
}

export type HistoryContext = {
	/** Context window of the current model, used for the per-turn footer. */
	contextWindow?: number;
};

/**
 * Build blocks from omp messages. The caller owns resetting the transcript;
 * this function is pure and deterministic.
 */
export function blocksFromHistory(messages: readonly unknown[], context: HistoryContext = {}): Block[] {
	const blocks: Block[] = [];
	const toolBlocks = new Map<string, ToolBlock>();
	let counter = 0;

	for (const raw of messages) {
		const message = rec(raw);
		if (!message) continue;
		const role = typeof message.role === "string" ? message.role : "";
		const at = timestampOf(message.timestamp, Date.now());
		const id = `history-${counter++}`;

		if (role === "compactionSummary") {
			const summary = typeof message.summary === "string" ? message.summary : textOf(message.content);
			const tokensBefore = Number(message.tokensBefore);
			const tokensAfter = Number(message.tokensAfter);
			const method = typeof message.method === "string" ? message.method : undefined;
			blocks.push({
				kind: "tool",
				id,
				name: "compact",
				args: { mode: "manual", ...(method ? { method } : {}) },
				status: "ok",
				output: truncateToolOutput(summary, { maxLines: 500, maxBytes: 64 * 1024 }).text,
				details: compactToolDetails({
					mode: "manual",
					...(method ? { method } : {}),
					...(Number.isFinite(tokensBefore) ? { before: tokensBefore, tokensBefore } : {}),
					...(Number.isFinite(tokensAfter) ? { after: tokensAfter, tokensAfter } : {}),
					summary,
				}),
				expanded: false,
			});
			continue;
		}

		if (role === "user") {
			const text = textOf(message.content);
			if (text) blocks.push({ kind: "user", id, text });
			continue;
		}

		if (role === "toolResult") {
			const callId = String(message.toolCallId ?? "");
			const text = textOf(message.content);
			const output = truncateToolOutput(text, { maxLines: 500, maxBytes: 64 * 1024 }).text;
			const target = callId ? toolBlocks.get(callId) : undefined;
			const status: ToolBlock["status"] = message.isError === true ? "error" : "ok";
			const details = message.details;
			if (target) {
				target.status = status;
				target.output = output;
				target.details = compactToolDetails(details);
			} else {
				const block: ToolBlock = {
					kind: "tool",
					id: callId || id,
					name: typeof message.toolName === "string" ? message.toolName : "tool",
					args: {},
					status,
					output,
					details: compactToolDetails(details),
					expanded: false,
				};
				blocks.push(block);
			}
			continue;
		}

		if (role !== "assistant") continue;
		const content = Array.isArray(message.content) ? message.content : [];
		let lastAssistantId: string | undefined;
		for (let index = 0; index < content.length; index += 1) {
			const part = rec(content[index]);
			if (!part) continue;
			const type = typeof part.type === "string" ? part.type : "";
			if (type === "thinking" && typeof part.thinking === "string" && part.thinking.trim()) {
				const partDuration = Number(part.durationMs ?? part.duration ?? 0);
				const ttft = Number(message.ttft ?? 0);
				const messageDuration = Number(message.duration ?? 0);
				const durationMs =
					Number.isFinite(partDuration) && partDuration > 0
						? partDuration
						: Number.isFinite(ttft) && ttft > 0
							? ttft
							: Number.isFinite(messageDuration) && messageDuration > 0
								? messageDuration
								: 0;
				const thinking: ThinkingBlock = {
					kind: "thinking",
					id: `${id}:th:${index}`,
					text: part.thinking,
					startedAt: at,
					endedAt: at + durationMs,
					durationMs,
					expanded: false,
				};
				blocks.push(thinking);
				continue;
			}
			if (type === "text" && typeof part.text === "string" && part.text.trim()) {
				const assistantId = `${id}:tx:${index}`;
				lastAssistantId = assistantId;
				blocks.push({ kind: "assistant", id: assistantId, text: part.text, startedAt: at, endedAt: at });
				continue;
			}
			if (type === "toolCall") {
				const callId = typeof part.id === "string" ? part.id : `${id}:tool:${index}`;
				const block: ToolBlock = {
					kind: "tool",
					id: callId,
					name: typeof part.name === "string" ? part.name : "tool",
					args: part.arguments ?? {},
					status: "pending",
					output: "",
					expanded: false,
				};
				toolBlocks.set(callId, block);
				blocks.push(block);
			}
		}

		if (lastAssistantId) {
			const usage = rec(message.usage);
			const outputTokens = Number(usage?.output ?? usage?.outputTokens ?? 0);
			const snapshot = rec(message.contextSnapshot);
			const contextUsed = Number(snapshot?.promptTokens ?? 0);
			const model = typeof message.model === "string" ? message.model : "omp";
			const durationMs = Number(message.duration ?? 0);
			const target = blocks.find((block) => block.id === lastAssistantId && block.kind === "assistant");
			if (target && target.kind === "assistant") {
				target.metrics = {
					mode: "build",
					model,
					durationMs: Number.isFinite(durationMs) ? durationMs : 0,
					outputTokens: Number.isFinite(outputTokens) ? outputTokens : 0,
					contextUsed: Number.isFinite(contextUsed) ? contextUsed : 0,
					contextLimit: context.contextWindow ?? 0,
				};
			}
		}
	}

	return blocks;
}

/** Map a raw `get_state` payload to the UI session fields. */
export function sessionStateFromSnapshot(data: unknown, fallbackCwd?: string): SessionState {
	const snapshot = rec(data) ?? {};
	const model = rec(snapshot.model);
	const usage = rec(snapshot.contextUsage);
	const provider = typeof model?.provider === "string" ? model.provider : undefined;
	const modelId = typeof model?.id === "string" ? model.id : undefined;
	const result: SessionState = {};
	// omp id часто уже содержит провайдера (deepseek/...), тогда provider/...
	// даёт двойной префикс. Добавляем provider только к короткому id.
	if (modelId) result.model = modelId.includes("/") ? modelId : [provider, modelId].filter(Boolean).join("/");
	else if (provider) result.model = provider;
	if (typeof snapshot.thinkingLevel === "string") result.thinkingLevel = snapshot.thinkingLevel;
	if (typeof usage?.tokens === "number") result.contextUsed = usage.tokens;
	if (typeof usage?.contextWindow === "number") result.contextWindow = usage.contextWindow;
	else if (typeof model?.contextWindow === "number") result.contextWindow = model.contextWindow;
	if (typeof snapshot.autoCompactionEnabled === "boolean") result.autoCompaction = snapshot.autoCompactionEnabled;
	if (typeof snapshot.sessionName === "string") result.sessionName = snapshot.sessionName;
	if (typeof snapshot.sessionId === "string") result.sessionId = snapshot.sessionId;
	if (typeof snapshot.isSettled === "boolean") result.isSettled = snapshot.isSettled;
	if (typeof snapshot.isCompacting === "boolean") result.isCompacting = snapshot.isCompacting;
	if (typeof snapshot.planModeEnabled === "boolean") result.planModeEnabled = snapshot.planModeEnabled;
	{
		const goal = normalizeGoalState(snapshot.goal);
		if (goal !== undefined) result.goal = goal;
	}
	if (typeof snapshot.fastModeEnabled === "boolean") result.fastModeEnabled = snapshot.fastModeEnabled;
	if (typeof snapshot.fastModeActive === "boolean") result.fastModeActive = snapshot.fastModeActive;
	if (typeof snapshot.slowModeSupported === "boolean") result.slowModeSupported = snapshot.slowModeSupported;
	if (typeof snapshot.slowModeEnabled === "boolean") result.slowModeEnabled = snapshot.slowModeEnabled;
	if (snapshot.usageLimit && typeof snapshot.usageLimit === "object") {
		const limit = snapshot.usageLimit as Rec;
		result.usageLimit = {
			...(typeof limit.stage === "string" ? { stage: limit.stage } : {}),
			...(typeof limit.resetsAtSec === "number" ? { resetsAtSec: limit.resetsAtSec } : {}),
			...(typeof limit.allowanceLeftPercent === "number" ? { allowanceLeftPercent: limit.allowanceLeftPercent } : {}),
			...(typeof limit.extraUsage === "boolean" ? { extraUsage: limit.extraUsage } : {}),
		};
	} else if (snapshot.usageLimit === null) result.usageLimit = null;
	if (typeof snapshot.continueShortcuts === "boolean") result.continueShortcuts = snapshot.continueShortcuts;
	if (typeof snapshot.tokensPerSecond === "number") result.tokensPerSecond = snapshot.tokensPerSecond;
	if (fallbackCwd) result.cwd = fallbackCwd;
	return result;
}
