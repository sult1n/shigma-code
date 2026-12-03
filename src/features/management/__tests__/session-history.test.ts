import assert from "node:assert/strict";
import test from "node:test";
import { blocksFromHistory } from "../services/session-history.ts";

test("history: Thinking duration uses ttft instead of startedAt=endedAt", () => {
	const blocks = blocksFromHistory([
		{
			role: "assistant",
			timestamp: 1000,
			ttft: 1800,
			duration: 5000,
			model: "demo/model",
			usage: { output: 120 },
			content: [{ type: "thinking", thinking: "long reasoning" }],
		},
	]);
	const thinking = blocks.find((block) => block.kind === "thinking");
	assert.ok(thinking && thinking.kind === "thinking");
	assert.equal(thinking.startedAt, 1000);
	assert.equal(thinking.endedAt, 2800);
	assert.equal(thinking.durationMs, 1800);
});

test("history: Thinking without timing hides the duration", () => {
	const blocks = blocksFromHistory([
		{
			role: "assistant",
			timestamp: 1000,
			model: "demo/model",
			content: [{ type: "thinking", thinking: "unknown timing" }],
		},
	]);
	const thinking = blocks.find((block) => block.kind === "thinking");
	assert.ok(thinking && thinking.kind === "thinking");
	assert.equal(thinking.durationMs, 0);
});
