import assert from "node:assert/strict";
import test from "node:test";
import { initialState, toggleAll, toggleThinkingVisibility } from "../reducer.ts";

test("Ctrl+O toggles only tools, Ctrl+T toggles only thinking", () => {
	let state = initialState();
	state = {
		...state,
		blocks: [
			{ kind: "tool", id: "t", name: "read", args: {}, status: "ok", output: "", expanded: false },
			{ kind: "thinking", id: "th", text: "x", startedAt: 1, endedAt: 2, expanded: false },
		],
	};
	const toolsOpen = toggleAll(state);
	assert.equal(toolsOpen.defaultToolsExpanded, true);
	assert.equal(toolsOpen.blocks[0]!.kind === "tool" && toolsOpen.blocks[0]!.expanded, true);
	assert.equal(toolsOpen.blocks[1]!.kind === "thinking" && toolsOpen.blocks[1]!.expanded, false);

	const thinkingOpen = toggleThinkingVisibility(state);
	assert.equal(thinkingOpen.defaultThinkingExpanded, true);
	assert.equal(thinkingOpen.blocks[0]!.kind === "tool" && thinkingOpen.blocks[0]!.expanded, false);
	assert.equal(thinkingOpen.blocks[1]!.kind === "thinking" && thinkingOpen.blocks[1]!.expanded, true);
});
