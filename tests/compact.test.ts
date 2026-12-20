import assert from "node:assert/strict";
import test from "node:test";
import { OmpRpcBackend, parseCompactionResult } from "../src/backend/rpc.ts";
import { RpcActions } from "../src/features/management/services/rpc-actions.ts";
import { applyEvent, initialState } from "../src/state/reducer.ts";
import { summarizeTool } from "../src/format/tools.ts";
import { startPty } from "./harness/pty.ts";
import type { BackendEvent } from "../src/state/types.ts";

type CompactionStart = Extract<BackendEvent, { type: "compaction_start" }>;
type CompactionEnd = Extract<BackendEvent, { type: "compaction_end" }>;

function fakeBackend() {
	const backend = new OmpRpcBackend();
	const events: BackendEvent[] = [];
	const sent: Array<Record<string, unknown>> = [];
	backend.onEvent((event) => events.push(event));
	(backend as unknown as { send(frame: Record<string, unknown>): void }).send = (frame) => {
		sent.push(frame);
	};
	const dispatch = (frame: Record<string, unknown>) =>
		(backend as unknown as { handleFrame(frame: Record<string, unknown>): void }).handleFrame(frame);
	return { backend, events, sent, dispatch };
}

test("manual compaction: start/end делят стабильный id, токены и summary", () => {
	const { dispatch, events, sent } = fakeBackend();

	dispatch({ type: "manual_compaction_start" });
	const start = events.find((event): event is CompactionStart => event.type === "compaction_start");
	assert.ok(start);
	assert.equal(start.mode, "manual");

	dispatch({
		type: "manual_compaction_end",
		result: { summary: "Compacted history", firstKeptEntryId: "e1", tokensBefore: 12_300 },
		aborted: false,
	});
	const end = events.find((event): event is CompactionEnd => event.type === "compaction_end");
	assert.ok(end);
	assert.equal(end.id, start.id);
	assert.equal(end.mode, "manual");
	assert.equal(end.tokensBefore, 12_300);
	assert.equal(end.tokensAfter, undefined);
	assert.equal(end.summary, "Compacted history");
	assert.equal(end.aborted, undefined);
	assert.ok(sent.some((frame) => frame.type === "get_state"), "после end нужен get_state");
});

test("compaction: skipped не превращается в error и не даёт notice", () => {
	const { dispatch, events } = fakeBackend();

	dispatch({
		type: "response",
		id: "c1",
		command: "compact",
		success: false,
		error: "Nothing to compact (session too small)",
	});
	assert.equal(events.filter((event) => event.type === "notice").length, 0, "skip не должен быть error-notice");

	dispatch({ type: "manual_compaction_start" });
	dispatch({
		type: "manual_compaction_end",
		skipped: true,
		errorMessage: "compact: error",
		result: {},
	});
	const end = events.find((event): event is CompactionEnd => event.type === "compaction_end");
	assert.ok(end);
	assert.equal(end.skipped, true);
	assert.equal(end.error, undefined);
});

test("compaction: summary-объект и tokensAfter поддерживаются", () => {
	const { dispatch, events } = fakeBackend();

	dispatch({ type: "manual_compaction_start", mode: "soft" });
	dispatch({
		type: "manual_compaction_end",
		result: {
			summary: {
				summary: "Nested summary",
				fromId: "e0",
				tokensBefore: 20_000,
				tokensAfter: 4_000,
				method: "soft",
			},
		},
		aborted: false,
	});

	const end = events.find((event): event is CompactionEnd => event.type === "compaction_end");
	assert.ok(end);
	assert.equal(end.summary, "Nested summary");
	assert.equal(end.tokensBefore, 20_000);
	assert.equal(end.tokensAfter, 4_000);
});

test("auto compaction: reason/action и результат", () => {
	const { dispatch, events } = fakeBackend();

	dispatch({ type: "auto_compaction_start", reason: "context-full", action: "context-full" });
	const start = events.find((event): event is CompactionStart => event.type === "compaction_start");
	assert.ok(start);
	assert.equal(start.mode, "auto");
	assert.equal(start.reason, "context-full");
	assert.equal(start.action, "context-full");

	dispatch({
		type: "auto_compaction_end",
		action: "context-full",
		result: { summary: "Auto summary", tokensBefore: 50_000, tokensAfter: 9_000 },
		aborted: false,
		willRetry: false,
	});
	const end = events.find((event): event is CompactionEnd => event.type === "compaction_end");
	assert.ok(end);
	assert.equal(end.id, start.id);
	assert.equal(end.mode, "auto");
	assert.equal(end.tokensBefore, 50_000);
	assert.equal(end.tokensAfter, 9_000);
});

test("compaction: отмена не превращается в error, а ошибка без aborted — да", () => {
	const { dispatch, events } = fakeBackend();

	dispatch({ type: "manual_compaction_start" });
	dispatch({ type: "manual_compaction_end", aborted: true, errorMessage: "Compaction cancelled" });

	const aborted = events.find((event): event is CompactionEnd => event.type === "compaction_end");
	assert.ok(aborted);
	assert.equal(aborted.aborted, true);
	assert.equal(aborted.error, undefined);

	dispatch({ type: "manual_compaction_start" });
	dispatch({ type: "manual_compaction_end", aborted: false, errorMessage: "provider exploded" });
	const failed = events.filter((event): event is CompactionEnd => event.type === "compaction_end").at(-1);
	assert.ok(failed);
	assert.equal(failed.error, "provider exploded");
});

test("compaction: no-op сообщения omp распознаются как skipped без notice", () => {
	const { dispatch, events } = fakeBackend();
	for (const message of [
		"Already compacted",
		"Nothing to shake",
		"Nothing to compact with Spotlight",
		"Nothing to compact with smolscan (fewer than 2 turns)",
	]) {
		dispatch({ type: "manual_compaction_start" });
		dispatch({ type: "manual_compaction_end", skipped: true, errorMessage: message });
		dispatch({ type: "response", id: "c1", command: "compact", success: false, error: message });
	}
	const ends = events.filter((event): event is CompactionEnd => event.type === "compaction_end");
	assert.equal(ends.length, 4);
	assert.equal(ends.every((event) => event.skipped === true && event.error === undefined), true);
	assert.equal(events.filter((event) => event.type === "notice").length, 0);
});

test("compaction: mode из manual_compaction_start сохраняется, warning мапится в warn", () => {
	const { dispatch, events } = fakeBackend();

	dispatch({ type: "manual_compaction_start", mode: "soft" });
	dispatch({ type: "notice", level: "warning", message: "soft compaction failed; trying next" });
	const start = events.find((event): event is CompactionStart => event.type === "compaction_start");
	assert.ok(start);
	assert.equal(start.method, "soft");
	const notice = events.find((event) => event.type === "notice");
	assert.ok(notice && notice.type === "notice");
	assert.equal(notice.level, "warn");
});

test("compaction: get_state обновляет isCompacting", () => {
	const { dispatch, events } = fakeBackend();

	dispatch({
		type: "response",
		id: "s1",
		command: "get_state",
		success: true,
		data: { isCompacting: true, planModeEnabled: true, contextUsage: { tokens: 10, contextWindow: 100 } },
	});
	const state = events.find((event) => event.type === "state_update");
	assert.ok(state && state.type === "state_update");
	assert.equal(state.state.isCompacting, true);
	assert.equal(state.state.planModeEnabled, true);
});

test("parseCompactionResult: строка, вложенный объект и top-level токены", () => {
	assert.deepEqual(parseCompactionResult({ summary: "plain", tokensBefore: 100 }), {
		summary: "plain",
		tokensBefore: 100,
	});
	assert.deepEqual(parseCompactionResult({ summary: { summary: "nested", tokensBefore: 1, tokensAfter: 2 } }), {
		summary: "nested",
		tokensBefore: 1,
		tokensAfter: 2,
	});
	assert.deepEqual(parseCompactionResult({ shortSummary: "short" }), { summary: "short" });
	assert.deepEqual(parseCompactionResult(undefined), {});
});

test("slash compact передаёт customInstructions только когда они есть", async () => {
	const { backend, sent } = fakeBackend();

	await backend.slash("compact", "keep decisions");
	await backend.slash("compact", "");

	const first = sent.find((frame) => frame.type === "compact");
	assert.ok(first);
	assert.equal(first.customInstructions, "keep decisions");
	const second = sent.filter((frame) => frame.type === "compact")[1];
	assert.ok(second);
	assert.equal("customInstructions" in second, false);
});

test("RpcActions.compact отправляет customInstructions", async () => {
	const sent: Array<Record<string, unknown>> = [];
	const listeners = new Set<(frame: Record<string, unknown>) => void>();
	const transport = {
		send(frame: Record<string, unknown>) {
			sent.push(frame);
			const response = { type: "response", id: frame.id, command: frame.type, success: true, data: {} };
			for (const listener of listeners) listener(response);
		},
		subscribe(listener: (frame: Record<string, unknown>) => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
	const actions = new RpcActions(transport as never, { negotiateV2: false });
	await actions.compact("focus on the API");
	const frame = sent.find((entry) => entry.type === "compact");
	assert.ok(frame);
	assert.equal(frame.customInstructions, "focus on the API");
	actions.dispose();
});

test("summarizeTool: pending/done/skipped/aborted/failed", () => {
	assert.deepEqual(summarizeTool("compact", {}, undefined, "pending"), {
		label: "Compacting context",
		kind: "other",
		detail: "shift+esc to cancel",
	});

	assert.equal(
		summarizeTool("compact", {}, { before: 12_300, after: 4_100, summary: "s" }, "ok").label,
		"Compacted context (12.3k → 4.1k)",
	);
	assert.equal(summarizeTool("compact", {}, { before: 12_300, after: 4_100, skipped: true }, "ok").detail, "skipped");
	assert.equal(summarizeTool("compact", {}, { before: 12_300, after: 4_100, aborted: true }, "error").detail, "cancelled");
	assert.equal(summarizeTool("compact", {}, { error: "boom" }, "error").detail, "failed");
});

test("PTY mock: /compact показывает live line и tool block", { timeout: 60_000 }, async () => {
	const app = startPty({
		cols: 100,
		rows: 30,
		cwd: process.cwd(),
		delayScale: 0.1,
		extraEnv: { SHIGMA_MOCK_COMPACT: "1" },
	});
	try {
		await app.waitForText("In short", 20_000);
		await app.type("/compact keep decisions");
		await app.key("enter");
		const screen = await app.waitForText("Compacted context (12.3k → 4.1k)", 20_000);
		assert.ok(screen.some((line) => line.includes("4.1k / 128k")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("reducer: synthetic compact tool_call/tool_result даёт обычный tool block", () => {
	let state = initialState();
	state = applyEvent(state, { type: "tool_call", id: "compact:1", name: "compact", args: { mode: "manual" } });
	state = applyEvent(state, {
		type: "tool_call",
		id: "compact:1",
		name: "compact",
		args: { mode: "manual", before: 12_300, after: 4_100 },
	});
	assert.equal(state.blocks.length, 1, "повторный tool_call обновляет args, а не дублирует блок");
	state = applyEvent(state, {
		type: "tool_result",
		id: "compact:1",
		ok: true,
		output: "Summary text",
		details: { before: 12_300, after: 4_100, summary: "Summary text" },
	});

	const block = state.blocks[0];
	assert.ok(block);
	assert.equal(block.kind, "tool");
	if (block.kind !== "tool") return;
	assert.equal(block.status, "ok");
	assert.equal(block.output, "Summary text");
	const summary = summarizeTool(block.name, block.args, block.details, block.status);
	assert.equal(summary.label, "Compacted context (12.3k → 4.1k)");
	assert.equal(summary.kind, "other");
});
