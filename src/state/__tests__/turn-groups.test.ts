import assert from "node:assert/strict";
import test from "node:test";
import type { Block, UiState } from "../types.ts";
import { initialState, toggleTurnGroups } from "../reducer.ts";
import { formatTurnGroupHeader } from "../../ui/transcript.ts";
import { BUILTIN_THEMES } from "../../themes/builtin.ts";
import {
	collapseCompletedTurns,
	expandTurnGroups,
	shouldCollapseTurn,
	summarizeTurnGroup,
	turnGroupSummarySegments,
} from "../turn-groups.ts";

function state(blocks: Block[]): UiState {
	return { ...initialState(), blocks };
}

function thinking(id: string, text = "thinking", ms = 1200): Block {
	return { kind: "thinking", id, text, startedAt: 0, endedAt: ms, durationMs: ms, expanded: false };
}

function tool(id: string, name: string, status: "ok" | "error" = "ok", args: unknown = {}): Block {
	return { kind: "tool", id, name, args, status, output: "", expanded: false };
}

function answer(id = "a1", endedAt: number | undefined = 1): Block {
	return { kind: "assistant", id, text: "done", startedAt: 0, endedAt };
}

test("summary: Thought, files, patterns, commands и failed", () => {
	const steps: Block[] = [
		thinking("t1", "x".repeat(40), 1200),
		tool("r1", "read"),
		tool("e1", "edit"),
		tool("s1", "grep"),
		tool("b1", "bash", "error"),
	];
	const counts = summarizeTurnGroup(steps);
	assert.equal(counts.reads, 1);
	assert.equal(counts.edits, 1);
	assert.equal(counts.searches, 1);
	assert.equal(counts.commands, 1);
	assert.equal(counts.failed, 1);
	assert.equal(counts.thinkingTokens, 10);
	const summary = turnGroupSummarySegments(steps).join(" · ");
	assert.match(summary, /Thought for 1\.2s/);
	assert.match(summary, /read 1 file/);
	assert.match(summary, /edited 1 file/);
	assert.match(summary, /searched 1 pattern/);
	assert.match(summary, /ran 1 command/);
	assert.match(summary, /1 failed/);
	assert.match(summary, /10 thinking tok/);
});

test("порог: 3 блока, 2 тулза или thinking+тулз", () => {
	assert.equal(shouldCollapseTurn([thinking("t")]), false);
	assert.equal(shouldCollapseTurn([tool("a", "read")]), false);
	assert.equal(shouldCollapseTurn([thinking("t"), tool("a", "read")]), true);
	assert.equal(shouldCollapseTurn([tool("a", "read"), thinking("t")]), true);
	assert.equal(shouldCollapseTurn([tool("a", "read"), tool("b", "grep")]), true);
	assert.equal(shouldCollapseTurn([thinking("t"), tool("a", "read"), tool("b", "wait")]), true);
});

test("прерванная короткая серия thinking+tool сворачивается", () => {
	const collapsed = collapseCompletedTurns(
		state([
			{ kind: "user", id: "u1", text: "go" },
			thinking("t1"),
			tool("r1", "bash"),
			{ kind: "assistant", id: "err", text: "Error: Interrupted by user", startedAt: 0, endedAt: 1 },
			{ kind: "user", id: "u2", text: "next" },
		]),
	);
	const group = collapsed.blocks.find((block) => block.kind === "turnGroup");
	assert.ok(group && group.kind === "turnGroup");
	assert.deepEqual(group.steps.map((step) => step.id), ["t1", "r1"]);
	assert.equal(group.expanded, false);
});

test("завершённый ход сворачивается, активный — нет", () => {
	const completed = collapseCompletedTurns(
		state([
			{ kind: "user", id: "u1", text: "go" },
			thinking("t1"),
			tool("r1", "read"),
			tool("g1", "grep"),
			tool("e1", "edit"),
			answer("a1"),
		]),
	);
	const group = completed.blocks.find((block) => block.kind === "turnGroup");
	assert.ok(group && group.kind === "turnGroup");
	assert.equal(group.steps.length, 4);
	assert.equal(completed.blocks[0]?.kind, "user");
	assert.equal(completed.blocks[1]?.kind, "turnGroup");
	assert.equal(completed.blocks[2]?.kind, "assistant");

	const active = state([
		{ kind: "user", id: "u1", text: "go" },
		thinking("t1"),
		tool("r1", "read"),
		tool("g1", "grep"),
	]);
	assert.equal(collapseCompletedTurns(active), active);
});

test("!cmd и Asked остаются снаружи, failed тулз входит в группу", () => {
	const completed = collapseCompletedTurns(
		state([
			{ kind: "user", id: "u1", text: "go" },
			thinking("t1"),
			tool("shell", "bash", "ok", { shell: true }),
			tool("ask", "ask"),
			tool("r1", "read"),
			tool("bad", "bash", "error"),
			answer("a1"),
		]),
	);
	const group = completed.blocks.find((block) => block.kind === "turnGroup");
	assert.ok(group && group.kind === "turnGroup");
	assert.deepEqual(group.steps.map((step) => step.id), ["r1", "bad"]);
	// Порог по вхождению: 2 тулза внутри, несмотря на исключённые снаружи.
	assert.ok(completed.blocks.some((block) => block.kind === "tool" && (block.id === "shell" || block.id === "ask")));
});

test("незавершённый ответ не считается финальным: серия не сворачивается", () => {
	const active = state([
		{ kind: "user", id: "u1", text: "go" },
		thinking("t1"),
		tool("r1", "read"),
		tool("g1", "grep"),
		{ kind: "assistant", id: "streaming", text: "streaming", startedAt: 0 },
	]);
	assert.equal(collapseCompletedTurns(active), active);
});

test("промежуточный ответ сохраняет порядок: шаги после него не уезжают выше", () => {
	const comments: Block = { kind: "assistant", id: "comment", text: "checking", startedAt: 0, endedAt: 2 };
	const collapsed = collapseCompletedTurns(
		state([
			{ kind: "user", id: "u1", text: "go" },
			thinking("t1"),
			tool("r1", "read"),
			tool("e1", "edit"),
			comments,
			thinking("t2"),
			tool("g1", "grep"),
			tool("s1", "search"),
			answer("a1"),
		]),
	);
	const groups = collapsed.blocks.filter((block) => block.kind === "turnGroup");
	assert.equal(groups.length, 2);
	assert.deepEqual(groups[0]!.kind === "turnGroup" ? groups[0]!.steps.map((step) => step.id) : [], ["t1", "r1", "e1"]);
	assert.deepEqual(groups[1]!.kind === "turnGroup" ? groups[1]!.steps.map((step) => step.id) : [], ["t2", "g1", "s1"]);
	const commentIndex = collapsed.blocks.findIndex((block) => block.id === "comment");
	const groupIndexes = collapsed.blocks
		.map((block, index) => (block.kind === "turnGroup" ? index : -1))
		.filter((index) => index >= 0);
	assert.ok(groupIndexes[0]! < commentIndex && commentIndex < groupIndexes[1]!, collapsed.blocks.map((block) => block.id).join(", "));
});

test("expandTurnGroups возвращает исходные блоки", () => {
	const collapsed = collapseCompletedTurns(
		state([
			{ kind: "user", id: "u1", text: "go" },
			thinking("t1"),
			tool("r1", "read"),
			tool("g1", "grep"),
			answer("a1"),
		]),
	);
	const expanded = expandTurnGroups(collapsed);
	assert.ok(!expanded.blocks.some((block) => block.kind === "turnGroup"));
	assert.deepEqual(expanded.blocks.map((block) => block.id), ["u1", "t1", "r1", "g1", "a1"]);
});

test("header: failed подсвечен warn, одна строка с ▸ expand", () => {
	const group: Block = {
		kind: "turnGroup",
		id: "turn:u1",
		expanded: false,
		steps: [thinking("t1"), tool("r1", "read"), tool("bad", "bash", "error")],
	};
	const colors = BUILTIN_THEMES["claude-dark"]!.colors;
	const header = formatTurnGroupHeader(group, colors, false, 100);
	assert.ok(header.text.startsWith("✻ Thought for"), header.text);
	assert.ok(header.text.includes("1 failed"), header.text);
	assert.ok(header.text.includes("▸ expand"), header.text);
	assert.ok(header.parts.some((part) => part.text === "1 failed" && part.fg === colors.warn), header.text);
	const expanded = formatTurnGroupHeader(group, colors, true, 100);
	assert.ok(expanded.text.includes("▾ collapse"), expanded.text);
});

test("Ctrl+H переключает все серии шагов в обе стороны", () => {
	const stateWithGroups: UiState = {
		...initialState(),
		blocks: [
			{ kind: "user", id: "u1", text: "go" },
			{ kind: "turnGroup", id: "turn:u1:a", expanded: true, steps: [thinking("t1"), tool("r1", "read")] },
			{ kind: "turnGroup", id: "turn:u2:b", expanded: false, steps: [thinking("t2"), tool("r2", "read")] },
			answer("a1"),
		],
	};
	const collapsed = toggleTurnGroups(stateWithGroups);
	assert.equal(collapsed.blocks[1]!.kind === "turnGroup" ? collapsed.blocks[1]!.expanded : undefined, false);
	assert.equal(collapsed.blocks[2]!.kind === "turnGroup" ? collapsed.blocks[2]!.expanded : undefined, false);
	const expanded = toggleTurnGroups(collapsed);
	assert.equal(expanded.blocks[1]!.kind === "turnGroup" ? expanded.blocks[1]!.expanded : undefined, true);
	assert.equal(expanded.blocks[2]!.kind === "turnGroup" ? expanded.blocks[2]!.expanded : undefined, true);
	assert.equal(expanded.blocks.length, stateWithGroups.blocks.length, "порядок и блоки не меняются");
});

test("прерванный ход перед следующим user сворачивается, активный последний — нет", () => {
	const collapsed = collapseCompletedTurns(
		state([
			{ kind: "user", id: "u1", text: "go" },
			thinking("t1"),
			tool("r1", "read"),
			tool("r2", "grep"),
			{ kind: "user", id: "u2", text: "stop and next" },
			thinking("t2"),
			tool("r3", "read"),
			tool("r4", "grep"),
		]),
	);
	const group = collapsed.blocks.find((block) => block.kind === "turnGroup");
	assert.ok(group && group.kind === "turnGroup");
	assert.deepEqual(group.steps.map((step) => step.id), ["t1", "r1", "r2"]);
	assert.ok(collapsed.blocks.some((block) => block.id === "t2"));
	assert.ok(collapsed.blocks.some((block) => block.id === "r4"));
	assert.equal(collapsed.blocks.filter((block) => block.kind === "turnGroup").length, 1);
});

test("прерванный ход с промежуточным assistant сворачивает шаги и после него", () => {
	const collapsed = collapseCompletedTurns(
		state([
			{ kind: "user", id: "u1", text: "go" },
			thinking("t1"),
			tool("r1", "read"),
			tool("r2", "grep"),
			{ kind: "assistant", id: "comment", text: "working", startedAt: 0, endedAt: 1 },
			tool("r3", "read"),
			tool("r4", "grep"),
			thinking("t2"),
			{ kind: "user", id: "u2", text: "next" },
		]),
	);
	const groups = collapsed.blocks.filter((block) => block.kind === "turnGroup");
	assert.equal(groups.length, 2);
	assert.deepEqual(groups[0]!.kind === "turnGroup" ? groups[0]!.steps.map((step) => step.id) : [], ["t1", "r1", "r2"]);
	assert.deepEqual(groups[1]!.kind === "turnGroup" ? groups[1]!.steps.map((step) => step.id) : [], ["r3", "r4", "t2"]);
	assert.ok(collapsed.blocks.some((block) => block.id === "comment" && block.kind === "assistant"));
});
