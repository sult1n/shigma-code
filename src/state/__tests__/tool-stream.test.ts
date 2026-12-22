import assert from "node:assert/strict";
import test from "node:test";
import { applyEvent, finishOpenBlocks, initialState } from "../reducer.ts";

test("tool stream: tool_call_stream создаёт composing-блок и обновляет rawArgs", () => {
	let state = initialState();
	state = applyEvent(state, {
		type: "tool_call_stream",
		id: "tc-1",
		name: "write",
		rawArgs: '{"path":"src/a.ts"',
		at: 100,
	});
	assert.equal(state.blocks.length, 1);
	const first = state.blocks[0]!;
	assert.equal(first.kind, "tool");
	if (first.kind !== "tool") return;
	assert.equal(first.status, "pending");
	assert.equal(first.name, "write");
	assert.deepEqual(first.streaming, { rawArgs: '{"path":"src/a.ts"' });

	state = applyEvent(state, {
		type: "tool_call_stream",
		id: "tc-1",
		name: "write",
		rawArgs: '{"path":"src/a.ts","content":"hello"}',
		at: 110,
	});
	assert.equal(state.blocks.length, 1);
	const updated = state.blocks[0]!;
	assert.equal(updated.kind, "tool");
	if (updated.kind === "tool") {
		assert.equal(updated.streaming?.rawArgs, '{"path":"src/a.ts","content":"hello"}');
	}
});

test("tool stream: tool_call закрывает composing, tool_result сохраняет результат", () => {
	let state = applyEvent(initialState(), {
		type: "tool_call_stream",
		id: "tc-1",
		name: "bash",
		rawArgs: '{"command":"echo hi"',
		at: 100,
	});
	state = applyEvent(state, {
		type: "tool_call",
		id: "tc-1",
		name: "bash",
		args: { command: "echo hi" },
	});
	const block = state.blocks[0]!;
	assert.equal(block.kind, "tool");
	if (block.kind !== "tool") return;
	assert.equal(block.streaming, undefined);
	assert.deepEqual(block.args, { command: "echo hi" });
	assert.equal(block.status, "pending");

	state = applyEvent(state, { type: "tool_result", id: "tc-1", ok: true, output: "hi", durationMs: 12 });
	const done = state.blocks[0]!;
	assert.equal(done.kind, "tool");
	if (done.kind === "tool") {
		assert.equal(done.status, "ok");
		assert.equal(done.output, "hi");
		assert.equal(done.streaming, undefined);
	}
});

test("tool stream: tool_call с реальным id подхватывает provisional composing-блок", () => {
	let state = applyEvent(initialState(), {
		type: "tool_call_stream",
		id: "m1:tc:0",
		name: "read",
		rawArgs: '{"path":"src/rpc.ts"',
		at: 100,
	});
	state = applyEvent(state, {
		type: "tool_call_stream",
		id: "tc-real",
		previousId: "m1:tc:0",
		name: "read",
		rawArgs: '{"path":"src/rpc.ts"}',
		at: 110,
	});
	assert.equal(state.blocks.length, 1);
	const renamed = state.blocks[0]!;
	assert.equal(renamed.kind, "tool");
	if (renamed.kind === "tool") {
		assert.equal(renamed.id, "tc-real");
		assert.equal(renamed.streaming?.rawArgs, '{"path":"src/rpc.ts"}');
	}

	const merged = applyEvent(
		applyEvent(initialState(), {
			type: "tool_call_stream",
			id: "m2:tc:0",
			name: "read",
			rawArgs: '{"path":"src/other.ts"',
			at: 200,
		}),
		{ type: "tool_call", id: "tc-real", name: "read", args: { path: "src/other.ts" } },
	);
	assert.equal(merged.blocks.length, 1);
	const tool = merged.blocks[0]!;
	assert.equal(tool.kind, "tool");
	if (tool.kind === "tool") {
		assert.equal(tool.id, "tc-real");
		assert.equal(tool.streaming, undefined);
		assert.deepEqual(tool.args, { path: "src/other.ts" });
	}
});

test("tool stream: finishOpenBlocks закрывает незавершённый composing как отменённый", () => {
	const state = applyEvent(initialState(), {
		type: "tool_call_stream",
		id: "tc-1",
		name: "write",
		rawArgs: '{"path":"src/a.ts"',
		at: 100,
	});
	const finished = finishOpenBlocks(state, 500);
	const block = finished.blocks[0]!;
	assert.equal(block.kind, "tool");
	if (block.kind === "tool") {
		assert.equal(block.streaming, undefined);
		assert.equal(block.status, "error");
		assert.equal(block.output, "Cancelled");
	}
});
