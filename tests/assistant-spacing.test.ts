import assert from "node:assert/strict";
import test from "node:test";
import type { Block, UiState } from "../src/state/types.ts";
import { BUILTIN_THEMES } from "../src/themes/builtin.ts";
import { buildTranscriptLines, displayWidth, renderMarkdownLines, type ViewLine } from "../src/ui/transcript.ts";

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

function assistant(id: string, text: string): Block {
	return {
		kind: "assistant",
		id,
		text,
		startedAt: 0,
		metrics: {
			mode: "default",
			model: "deepseek-v4",
			durationMs: 1200,
			outputTokens: 100,
			contextUsed: 1000,
			contextLimit: 128000,
		},
	};
}

function isSpacer(line: ViewLine | undefined): boolean {
	return line?.kind === "spacer";
}

function assertNoDoubleSpacers(lines: readonly ViewLine[]): void {
	for (let index = 1; index < lines.length; index += 1) {
		assert.ok(
			!(isSpacer(lines[index - 1]) && isSpacer(lines[index])),
			`double spacer at rows ${index - 1}-${index}:\n${lines.map((line) => line.text).join("\n")}`,
		);
	}
}

test("assistant: футер примыкает к ответу, после него ровно один отступ", () => {
	const lines = buildTranscriptLines(state([assistant("a1", "first paragraph\n\nsecond paragraph")]), colors, 80);
	const footerIndex = lines.findIndex((line) => line.text.includes("└ shigma code"));

	assert.ok(footerIndex > 1, lines.map((line) => line.text).join("\n"));
	assert.equal(lines[footerIndex - 1]?.kind, "assistant", "no blank line between answer and footer");
	assert.equal(lines[footerIndex + 1]?.kind, "spacer", "one blank line after footer");
	assert.equal(footerIndex + 1, lines.length - 1, "trailing spacer is the last row");
	assertNoDoubleSpacers(lines);
});

test("assistant: blank line before first content is preserved once", () => {
	const lines = buildTranscriptLines(state([assistant("a1", "hello")]), colors, 80);
	const firstContent = lines.findIndex((line) => line.kind === "assistant");

	assert.equal(firstContent, 1, "one lead spacer before the answer");
	assert.equal(lines[0]?.kind, "spacer");
	assert.equal(lines[1]?.text, "● hello");
});

test("markdown: заголовки # / ## / ### рендерятся жирным без решёток", () => {
	const rendered = renderMarkdownLines("## 1. Как добавлять\n\nbody\n\n### detail", colors);
	const texts = rendered.map((parts) => parts.map((part) => part.text).join(""));
	assert.ok(texts.includes("1. Как добавлять"), texts.join("\n"));
	assert.ok(texts.includes("detail"), texts.join("\n"));
	assert.ok(!texts.some((text) => text.includes("##") || text.includes("###")), texts.join("\n"));
	const heading = rendered.find((parts) => parts.map((part) => part.text).join("") === "1. Как добавлять");
	assert.equal(heading?.[0]?.bold, true);
});

test("markdown: blanks between paragraphs, code fences, tables and lists", () => {
	const rendered = renderMarkdownLines(
		[
			"alpha",
			"",
			"beta",
			"",
			"```ts",
			"const x = 1;",
			"```",
			"",
			"| Name | Value |",
			"| --- | --- |",
			"| a | 1 |",
			"",
			"- one",
			"- two",
		].join("\n"),
		colors,
	);
	const texts = rendered.map((parts) => parts.map((part) => part.text).join(""));

	assert.equal(rendered[0]?.length === 0, false, "no leading spacer");
	assert.equal(rendered[rendered.length - 1]?.length === 0, false, "no trailing spacer");
	assert.equal(texts.filter((text) => text === "").length, 4, texts.join("\n"));

	const indexOf = (needle: string) => {
		const index = texts.findIndex((text) => text.includes(needle));
		assert.ok(index >= 0, `${needle} missing`);
		return index;
	};
	const spacerBefore = (needle: string) => {
		const index = indexOf(needle);
		assert.ok(index > 0, `${needle} missing`);
		assert.equal(rendered[index - 1]?.length, 0, `${needle} needs a blank before it`);
	};
	const spacerAfter = (needle: string) => {
		const index = indexOf(needle);
		assert.ok(index < rendered.length - 1, `${needle} missing`);
		assert.equal(rendered[index + 1]?.length, 0, `${needle} needs a blank after it`);
	};

	spacerBefore("beta");
	spacerAfter("beta");
	spacerBefore("const x = 1;");
	spacerAfter("const x = 1;");
	// Таблица — настоящая сетка: перед шапкой идёт верхняя рамка, после
	// последней строки — нижняя; пустые строки не разрывают таблицу.
	const tableTop = texts.findIndex((text) => text.startsWith("┌"));
	assert.ok(tableTop > 0, texts.join("\n"));
	assert.equal(rendered[tableTop - 1]?.length, 0, "blank before table top border");
	assert.ok(texts[tableTop + 1]?.includes("Name"), texts.join("\n"));
	assert.ok(texts[tableTop + 2]?.startsWith("├"), texts.join("\n"));
	const tableBottom = texts.findIndex((text) => text.startsWith("└"));
	assert.ok(tableBottom > tableTop, texts.join("\n"));
	assert.equal(rendered[tableBottom + 1]?.length, 0, "blank after table");
	const tableRows = texts.map((text, index) => ({ text, index })).filter((entry) => entry.text.includes("│"));
	assert.equal(tableRows.length, 2, "header and one body row");
	assert.equal(tableRows[1]!.index, tableRows[0]!.index + 2, "header separator stays packed");
	assert.ok(!texts.includes("---"));

	// list items stay packed together
	spacerBefore("- one");
	assert.equal(indexOf("- two"), indexOf("- one") + 1);
});

test("markdown: consecutive blocks never produce double blank lines", () => {
	const lines = buildTranscriptLines(
		state([
			assistant("a1", "answer\n\nmore"),
			{ kind: "user", id: "u1", text: "next" },
			assistant("a2", "again"),
		]),
		colors,
		80,
	);
	const footerIndex = lines.findIndex((line) => line.text.includes("└ shigma code"));
	const userIndex = lines.findIndex((line) => line.text === "> next");
	const secondFooterIndex = lines.findIndex((line, index) => index > userIndex && line.text.includes("└ shigma code"));

	assert.ok(footerIndex > 0 && userIndex > footerIndex, lines.map((line) => line.text).join("\n"));
	// footer → spacer → строка `> next`: ровно один отступ над плашкой.
	assert.equal(userIndex, footerIndex + 2, "one blank between footer and user prompt");
	assert.notEqual(lines[userIndex - 1]?.bg, colors.userBg, "no top padding background");
	assert.ok(secondFooterIndex > userIndex, lines.map((line) => line.text).join("\n"));
	assertNoDoubleSpacers(lines);
});

test("assistant: narrow footer keeps tok/s and context without clipping", () => {
	const block: Block = {
		kind: "assistant",
		id: "a-narrow",
		text: "hello",
		startedAt: 0,
		metrics: {
			mode: "default",
			model: "deepseek/deepseek-v4.1-flash-1017-free",
			durationMs: 8800,
			outputTokens: 184,
			contextUsed: 1200,
			contextLimit: 128000,
		},
	};
	const width = 74;
	const lines = buildTranscriptLines(state([block]), colors, width);
	const footerStart = lines.findIndex((line) => line.kind === "assistant" && line.text.includes("shigma code"));
	assert.ok(footerStart >= 0, lines.map((line) => line.text).join("\n"));
	const footer = [lines[footerStart]!, lines[footerStart + 1]!];
	const text = footer.map((line) => line.text).join("\n");

	assert.equal(footer[1]?.kind, "assistant", text);
	assert.ok(text.includes("tok/s"), `rate must stay intact:\n${text}`);
	assert.ok(text.includes("128k"), `context must stay visible:\n${text}`);
	for (const line of footer) {
		assert.ok(displayWidth(line.text) <= width, `footer line is clipped (${displayWidth(line.text)} > ${width}):\n${line.text}`);
	}
});
