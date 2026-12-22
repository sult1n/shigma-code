import assert from "node:assert/strict";
import test from "node:test";
import type { Block, ToolBlock, UiState } from "../../state/types.ts";
import type { ToolDisplayVariant } from "../../format/tool-display.ts";
import { BUILTIN_THEMES } from "../../themes/builtin.ts";
import { buildTranscriptLines } from "../transcript.ts";

const colors = BUILTIN_THEMES["claude-dark"]!.colors;

function state(blocks: Block[], toolDisplayVariant?: ToolDisplayVariant): UiState {
	return {
		blocks,
		session: {},
		todos: [],
		subagents: [],
		jobs: [],
		dockExpanded: false,
		defaultToolsExpanded: false,
		defaultThinkingExpanded: false,
		...(toolDisplayVariant !== undefined ? { toolDisplayVariant } : {}),
		steering: [],
		followUp: [],
	};
}

function composingWrite(): ToolBlock {
	const raw =
		'{"path":"src/a.ts","content":"line1\\nline2\\nline3\\nline4\\nline5\\nline6';
	return {
		kind: "tool",
		id: "t1",
		name: "write",
		args: {},
		status: "pending",
		output: "",
		expanded: false,
		streaming: { rawArgs: raw },
	};
}

function toolLines(variant: ToolDisplayVariant | undefined): string[] {
	return buildTranscriptLines(state([composingWrite()], variant), colors, 100)
		.filter((line) => line.kind === "tool")
		.map((line) => line.text);
}

test("tool display: variant 1 — только live-строка заголовка", () => {
	const lines = toolLines(1);
	assert.equal(lines.length, 1);
	assert.match(lines[0]!, /^● Write src\/a\.ts  \(writing · 6 lines · \d+ B\)$/);
});

test("tool display: variant 2 (default) — заголовок + последние 3 строки preview", () => {
	for (const variant of [undefined, 2] as const) {
		const lines = toolLines(variant);
		assert.equal(lines.length, 4);
		assert.ok(lines.some((line) => line.includes("line4")), lines.join("\n"));
		assert.ok(lines.some((line) => line.includes("line5")), lines.join("\n"));
		assert.ok(lines.some((line) => line.includes("line6")), lines.join("\n"));
		assert.ok(!lines.some((line) => line.includes("line1")), lines.join("\n"));
		assert.ok(lines.at(-1)!.endsWith("▎"), lines.at(-1));
		assert.equal(lines[1]!.indexOf("│"), 2);
	}
});

test("tool display: variant 3 — весь стримящийся body", () => {
	const lines = toolLines(3);
	assert.equal(lines.length, 7);
	for (let line = 1; line <= 6; line += 1) {
		assert.ok(lines.some((entry) => entry.includes(`line${line}`)), lines.join("\n"));
	}
});

test("tool display: variant 4 — composing-тул скрыт из ленты", () => {
	assert.deepEqual(toolLines(4), []);
});

test("tool display: после tool_execution_start preview сворачивается до раскрытия", () => {
	const finished: ToolBlock = {
		kind: "tool",
		id: "t1",
		name: "write",
		args: { path: "src/a.ts", content: "line1\nline2\nline3\nline4\nline5\nline6" },
		status: "ok",
		output: "",
		details: {},
		expanded: false,
	};
	const collapsed = buildTranscriptLines(state([finished], 2), colors, 100).filter((line) => line.kind === "tool");
	assert.equal(collapsed.length, 1);
	assert.ok(collapsed[0]!.text.startsWith("● Wrote src/a.ts"));
	const expanded = buildTranscriptLines(
		state([{ ...finished, expanded: true }], 2),
		colors,
		100,
	).filter((line) => line.kind === "tool");
	assert.ok(expanded.some((line) => line.text.includes("line1")), expanded.map((line) => line.text).join("\n"));
});

test("tool display: edit diff в tail красится в success/warn, bash — в thinking", () => {
	const editRaw = JSON.stringify({
		path: "src/a.ts",
		old_string: "old line\nold two",
		new_string: "new line\nnew two\nnew three",
	});
	const edit: ToolBlock = {
		kind: "tool",
		id: "e1",
		name: "edit",
		args: {},
		status: "pending",
		output: "",
		expanded: false,
		streaming: { rawArgs: editRaw },
	};
	const editLines = buildTranscriptLines(state([edit], 2), colors, 100).filter((line) => line.kind === "tool");
	assert.equal(editLines.length, 4);
	assert.ok(editLines[1]!.text.includes("+ new line"));
	assert.equal(editLines[1]!.parts[1]?.fg, colors.success);
	assert.ok(editLines[2]!.text.includes("+ new two"));
	assert.ok(editLines[3]!.text.includes("+ new three"));

	const bash: ToolBlock = {
		kind: "tool",
		id: "b1",
		name: "bash",
		args: {},
		status: "pending",
		output: "",
		expanded: false,
		streaming: { rawArgs: '{"command":"echo alpha\\necho beta"' },
	};
	const bashLines = buildTranscriptLines(state([bash], 2), colors, 100).filter((line) => line.kind === "tool");
	assert.equal(bashLines[1]!.text, "  │ echo alpha");
	assert.equal(bashLines[1]!.parts[1]?.fg, colors.thinking);
	assert.ok(bashLines[2]!.text.includes("echo beta"));
});
