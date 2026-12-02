import assert from "node:assert/strict";
import test from "node:test";
import { buildTranscriptLines } from "../transcript.ts";
import { BUILTIN_THEMES } from "../../themes/builtin.ts";
import type { UiState } from "../../state/types.ts";

test("thinking header never renders 0ms for ended-at-start blocks", () => {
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
	assert.ok(header!.text.includes("1ms"), header!.text);
	assert.ok(!header!.text.includes("0ms"), header!.text);
});
