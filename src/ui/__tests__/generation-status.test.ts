import assert from "node:assert/strict";
import test from "node:test";
import {
	SPINNER_FRAMES,
	estimateStreamTokens,
	formatGenerationLine,
	statusPhase,
} from "../generation-status.ts";

test("SPINNER_FRAMES: десять кадров по порядку", () => {
	assert.deepEqual([...SPINNER_FRAMES], ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]);
});

test("formatGenerationLine: точная форма строки", () => {
	assert.equal(
		formatGenerationLine({ frame: 0, action: "Thinking", startedAt: 0, now: 6000, tokens: 1200 }),
		"⠋ Thinking... (6s · ↑ 1.2k tokens · esc to cancel)",
	);
});

test("formatGenerationLine: таймер, токены и кадр", () => {
	assert.equal(
		formatGenerationLine({ frame: 1, action: "Generating", startedAt: 1000, now: 7500, tokens: 14_200 }),
		"⠙ Generating... (6s · ↑ 14.2k tokens · esc to cancel)",
	);
	assert.equal(
		formatGenerationLine({ frame: 9, action: "Running bash", startedAt: 1000, now: 1999, tokens: 0 }),
		"⠏ Running bash... (0s · ↑ 0 tokens · esc to cancel)",
	);
	// Отрицательное время не уходит в минус.
	assert.equal(
		formatGenerationLine({ frame: 2, action: "Thinking", startedAt: 5000, now: 1000, tokens: 850 }),
		"⠹ Thinking... (0s · ↑ 850 tokens · esc to cancel)",
	);
});

test("formatGenerationLine: не дублирует готовое многоточие", () => {
	assert.equal(
		formatGenerationLine({ frame: 0, action: "Thinking...", startedAt: 0, now: 1000, tokens: 0 }),
		"⠋ Thinking... (1s · ↑ 0 tokens · esc to cancel)",
	);
});

test("formatGenerationLine: кадр зацикливается и переживает NaN", () => {
	assert.equal(
		formatGenerationLine({ frame: 10, action: "Thinking", startedAt: 0, now: 0, tokens: 0 }),
		"⠋ Thinking... (0s · ↑ 0 tokens · esc to cancel)",
	);
	assert.equal(
		formatGenerationLine({ frame: -1, action: "Thinking", startedAt: 0, now: 0, tokens: 0 }),
		"⠏ Thinking... (0s · ↑ 0 tokens · esc to cancel)",
	);
	assert.equal(
		formatGenerationLine({ frame: Number.NaN, action: "Thinking", startedAt: 0, now: 0, tokens: 0 }),
		"⠋ Thinking... (0s · ↑ 0 tokens · esc to cancel)",
	);
});

test("estimateStreamTokens: 4 символа на токен, не меньше нуля", () => {
	assert.equal(estimateStreamTokens(""), 0);
	assert.equal(estimateStreamTokens("abcd"), 1);
	assert.equal(estimateStreamTokens("abcde"), 1);
	assert.equal(estimateStreamTokens("abcdefgh"), 2);
	assert.equal(estimateStreamTokens("x".repeat(4000)), 1000);
});

test("statusPhase: приоритет фаз и простой", () => {
	assert.equal(statusPhase({ thinking: false, streaming: false }), undefined);
	assert.deepEqual(statusPhase({ thinking: true, streaming: false }), { action: "Thinking" });
	assert.deepEqual(statusPhase({ thinking: true, streaming: true }), { action: "Thinking" });
	assert.deepEqual(statusPhase({ thinking: false, streaming: true }), { action: "Generating" });
	assert.deepEqual(statusPhase({ thinking: false, streaming: false, pendingTool: "read" }), { action: "Running read" });
	assert.deepEqual(statusPhase({ thinking: false, streaming: false, pendingTool: "read", shell: true }), {
		action: "Running bash",
	});
	assert.deepEqual(statusPhase({ thinking: false, streaming: false, shell: true }), { action: "Running bash" });
});
