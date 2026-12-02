import assert from "node:assert/strict";
import test from "node:test";
import type { Block, UiState } from "../../state/types.ts";
import { BUILTIN_THEMES } from "../../themes/builtin.ts";
import { buildTranscriptLines, renderMarkdownLines } from "../transcript.ts";

const colors = BUILTIN_THEMES["claude-dark"]!.colors;

function state(blocks: Block[]): UiState {
	return {
		blocks,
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
}

function flatten(parts: readonly { text: string }[]): string {
	return parts.map((part) => part.text).join("");
}

test("assistant: маркер `● ` и отступ 2 пробела у следующих строк", () => {
	const lines = buildTranscriptLines(
		state([{ kind: "assistant", id: "a1", text: "hello\nworld", startedAt: 0 }]),
		colors,
		80,
	);
	const assistant = lines.filter((line) => line.kind === "assistant");

	assert.equal(assistant[0]?.text, "● hello");
	assert.equal(assistant[0]?.gutter, 2);
	assert.equal(assistant[0]?.parts[0]?.text, "● ");
	assert.equal(assistant[0]?.parts[0]?.fg, colors.fg);

	assert.equal(assistant[1]?.text, "  world");
	assert.equal(assistant[1]?.gutter, 2);
});

test("assistant: мягкий перенос продолжается с двумя пробелами", () => {
	const long = "x".repeat(120);
	const lines = buildTranscriptLines(
		state([{ kind: "assistant", id: "a1", text: long, startedAt: 0 }]),
		colors,
		40,
	);
	const assistant = lines.filter((line) => line.kind === "assistant");

	assert.ok(assistant.length > 1);
	assert.ok(assistant[0]?.text.startsWith("● "));
	assert.equal(assistant[0]?.gutter, 2);
	assert.equal(assistant[1]?.softWrap, true);
	assert.ok(assistant[1]?.text.startsWith("  "));
	assert.equal(assistant[1]?.gutter, 2);
});

test("user: плашка ровно по тексту, `> ` на первой строке и gutter 2", () => {
	const lines = buildTranscriptLines(
		state([{ kind: "user", id: "u1", text: "hello\nsecond" }]),
		colors,
		80,
	);
	const user = lines.filter((line) => line.kind === "user");

	assert.equal(user.length, 2);

	assert.equal(user[0]?.text, "> hello");
	assert.equal(user[0]?.bg, colors.userBg);
	assert.equal(user[0]?.gutter, 2);
	assert.equal(user[0]?.parts[0]?.text, "> ");

	assert.equal(user[1]?.text, "  second");
	assert.equal(user[1]?.bg, colors.userBg);
	assert.equal(user[1]?.gutter, 2);
	assert.ok(user.every((line) => line.text !== ""), "no blank user plate rows");
});

test("user: одна строка промпта — ровно одна строка плашки", () => {
	const lines = buildTranscriptLines(state([{ kind: "user", id: "u1", text: "hello" }]), colors, 80);
	const user = lines.filter((line) => line.kind === "user");

	assert.equal(user.length, 1);
	assert.equal(user[0]?.text, "> hello");
	assert.equal(user[0]?.bg, colors.userBg);
	assert.equal(user[0]?.gutter, 2);
	assert.equal(user[0]?.parts[0]?.text, "> ");
});

test("inline code: бэктики убраны, часть окрашена inlineCode", () => {
	const rendered = renderMarkdownLines("run `npm test` now", colors);
	const parts = rendered[0] ?? [];

	assert.equal(flatten(parts), "run npm test now");
	assert.ok(parts.some((part) => part.text === "npm test" && part.fg === colors.inlineCode));
	assert.ok(!flatten(parts).includes("`"));
});

test("table: нет `|---|` и сырых `|`, шапка жирная, разделитель `│`", () => {
	const rendered = renderMarkdownLines("| Name | Value |\n| --- | --- |\n| alpha | 1 |\n| beta | 2 |", colors);
	const flat = rendered.map(flatten);

	assert.equal(rendered.length, 3);
	assert.ok(flat.every((line) => !line.includes("|")));
	assert.ok(flat.every((line) => line.includes("│")));
	assert.ok(!flat.some((line) => line.includes("---")));

	const header = rendered[0] ?? [];
	assert.ok(header.some((part) => part.text === "Name" && part.bold === true));
	assert.ok(header.some((part) => part.text === "Value" && part.bold === true));
});

test("code fence: строки ``` убраны, код окрашен codeBlock без рамки", () => {
	const rendered = renderMarkdownLines("```ts\nconst x = 1;\n```", colors);

	assert.equal(rendered.length, 1);
	const parts = rendered[0] ?? [];
	assert.equal(flatten(parts), "const x = 1;");
	assert.ok(parts.every((part) => part.fg === colors.codeBlock));
	assert.ok(!flatten(parts).includes("```"));
});
