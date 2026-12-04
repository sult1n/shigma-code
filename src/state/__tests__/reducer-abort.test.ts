import assert from "node:assert/strict";
import test from "node:test";
import { applyEvent, finishOpenBlocks, initialState } from "../reducer.ts";

test("finishOpenBlocks: закрывает только незавершённый thinking и фиксирует duration", () => {
	const start = applyEvent(initialState(), { type: "thinking_start", id: "th1", at: 1_000 });
	const running = applyEvent(start, { type: "thinking_delta", id: "th1", delta: "hello", at: 1_200 });
	const ended = finishOpenBlocks(running, 3_000);
	const block = ended.blocks[0];
	assert.equal(block?.kind, "thinking");
	if (block?.kind !== "thinking") return;
	assert.equal(block.endedAt, 3_000);
	assert.equal(block.durationMs, 2_000);
	// Идемпотентно: повторный abort не меняет уже закрытый блок.
	const again = finishOpenBlocks(ended, 9_000);
	assert.equal(again, ended);
});

test("finishOpenBlocks: не трогает завершённые блоки и пустое состояние", () => {
	const empty = initialState();
	assert.equal(finishOpenBlocks(empty, 5_000), empty);
	const state = applyEvent(empty, { type: "thinking_start", id: "th1", at: 1_000 });
	const ended = applyEvent(state, { type: "thinking_end", id: "th1", at: 2_000 });
	assert.equal(finishOpenBlocks(ended, 5_000), ended);
});
