import assert from "node:assert/strict";
import test from "node:test";
import { buildTranscriptLines } from "../transcript.ts";
import { BUILTIN_THEMES } from "../../themes/builtin.ts";
import type { UiState } from "../../state/types.ts";

test("thinking header hides unknown duration instead of 1ms", () => {
	const state: UiState = {
		blocks: [{ kind: "thinking", id: "t", text: "reasoning", startedAt: 1000, endedAt: 1000, expanded: false }],
		session: {},
		todos: [],
		subagents: [],
		jobs: [],
		dockExpanded: false,
		defaultToolsExpanded: false,
		defaultThinkingExpanded: false,
		steering: [],
		followUp: [],
	};
	const lines = buildTranscriptLines(state, BUILTIN_THEMES["claude-dark"]!.colors, 100, 5000);
	const header = lines.find((line) => line.text.includes("Thinking"));
	assert.ok(header, lines.map((line) => line.text).join("\n"));
	assert.ok(!header!.text.includes("1ms"), header!.text);
	assert.ok(!header!.text.includes("0ms"), header!.text);
	assert.ok(header!.text.includes("Thinking"), header!.text);
});

test("thinking body wraps by words and keeps one left border", () => {
	const text =
		"The user asks about greeting and presentation and implementation details that should wrap across several lines without breaking any individual word such as greeting or presentation or implementation into meaningless fragments.";
	const state: UiState = {
		blocks: [{ kind: "thinking", id: "t", text, startedAt: 1000, endedAt: 5800, durationMs: 4800, expanded: true }],
		session: {},
		todos: [],
		subagents: [],
		jobs: [],
		dockExpanded: false,
		defaultToolsExpanded: false,
		defaultThinkingExpanded: false,
		steering: [],
		followUp: [],
	};
	const lines = buildTranscriptLines(state, BUILTIN_THEMES["claude-dark"]!.colors, 80);
	const body = lines.filter((line) => line.kind === "thinking" && line.text.startsWith("  │ "));
	assert.ok(body.length > 1, lines.map((line) => line.text).join("\n"));
	const words = new Set(text.split(/\s+/));
	for (const line of body) {
		assert.equal(line.text.slice(0, 4), "  │ ", line.text);
		assert.equal(line.parts[0]?.text, "  │ ", line.text);
		for (const token of line.text.slice(4).split(/\s+/)) {
			assert.ok(words.has(token), `word split in Thinking: ${token}\n${line.text}`);
		}
	}
	assert.equal(body.map((line) => line.text.slice(4)).join(" "), text);
});

test("tool details keep the same left border when wrapped", () => {
	const state: UiState = {
		blocks: [
			{
				kind: "tool",
				id: "bash",
				name: "bash",
				args: { command: "printf long" },
				status: "ok",
				output: "word ".repeat(80),
				expanded: true,
			},
		],
		session: {},
		todos: [],
		subagents: [],
		jobs: [],
		dockExpanded: false,
		defaultToolsExpanded: false,
		defaultThinkingExpanded: false,
		steering: [],
		followUp: [],
	};
	const lines = buildTranscriptLines(state, BUILTIN_THEMES["claude-dark"]!.colors, 60);
	const details = lines.filter((line) => line.kind === "tool" && line.text.startsWith("  │ "));
	assert.ok(details.length > 1, lines.map((line) => line.text).join("\n"));
	for (const line of details) assert.equal(line.text.slice(0, 4), "  │ ", line.text);
});
