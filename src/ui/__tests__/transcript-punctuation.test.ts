import assert from "node:assert/strict";
import test from "node:test";
import type { Block, UiState } from "../../state/types.ts";
import { BUILTIN_THEMES } from "../../themes/builtin.ts";
import { buildTranscriptLines, displayWidth, wrapWordSegments, wrapWordText } from "../transcript.ts";

const colors = BUILTIN_THEMES["claude-dark"]!.colors;
const PUNCTUATION_ONLY = /^[.,:;!?…)\]}»"'`]+$/;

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

function assertNoPunctuationOnlyLines(lines: readonly string[]): void {
	for (const line of lines) {
		const body = line.trim();
		assert.ok(!PUNCTUATION_ONLY.test(body), `line contains only punctuation: ${JSON.stringify(line)}`);
	}
}

test("wrapWordText: RDR2.exe. moves as one token when only the dot overflows", () => {
	// Ширина ровно под «или сам » + «RDR2.exe», поэтому точка уже не влезает.
	const prefix = "или сам ";
	const word = "RDR2.exe";
	const width = displayWidth(prefix) + displayWidth(word);
	const lines = wrapWordText(`${prefix}${word}.`, width);

	assert.deepEqual(lines, ["или сам", "RDR2.exe."]);
	assertNoPunctuationOnlyLines(lines);
	assert.ok(lines.includes("RDR2.exe."), "точка должна ехать вместе со словом");
});

test("wrapWordText: `foo.ts`. with a closing backtick stays a single token", () => {
	const token = "`foo.ts`.";
	// Ширина ровно под `foo.ts` (с бэктиками), но не под точку после него.
	const width = displayWidth("`foo.ts`");
	const lines = wrapWordText(token, width);

	assert.deepEqual(lines, [token]);
	assertNoPunctuationOnlyLines(lines);
});

test("wrapWordText: long URL/path keeps its trailing punctuation on the last chunk", () => {
	const url = "https://example.com/very/long/path/file.ts";
	const lines = wrapWordText(`${url}.`, 16);

	assertNoPunctuationOnlyLines(lines);
	assert.ok(lines.at(-1)?.endsWith("file.ts."), `хвост URL потерял точку: ${JSON.stringify(lines)}`);
	assert.equal(lines.join(""), `${url}.`);
});

test("wrapWordSegments: trailing punctuation stays inside the word range", () => {
	const text = "abc RDR2.exe.";
	const width = displayWidth("abc RDR2.exe");
	const segments = wrapWordSegments(text, width);

	assert.deepEqual(
		segments.map((segment) => segment.text),
		["abc", "RDR2.exe."],
	);
	assertNoPunctuationOnlyLines(segments.map((segment) => segment.text));
	// Диапазоны пригодны для clipParts: пунктуация не выпадает из текста.
	assert.equal(segments.map((segment) => text.slice(segment.start, segment.end)).join(""), "abcRDR2.exe.");
});

test("assistant: `foo.ts` followed by a dot wraps as one token and never leaves a lone dot", () => {
	const lines = buildTranscriptLines(
		state([{ kind: "assistant", id: "a1", text: "check `foo.ts`.", startedAt: 0 }]),
		colors,
		// textWidth 16 → у ассистента лимит 14: «● check foo.ts.» не влезает,
		// а старое посимвольное резание оставляло точку отдельной строкой.
		16,
	);
	const assistant = lines.filter((line) => line.kind === "assistant").map((line) => line.text);

	assert.deepEqual(assistant, ["● check", "  foo.ts."]);
	assertNoPunctuationOnlyLines(assistant);
});

test("assistant: RDR2.exe. at the exact boundary moves whole to the next line", () => {
	const text = "When the assistant talks about the game it always writes ... или сам RDR2.exe.";
	// Полная строка с маркером «● » — 80 клеток; лимит переноса (width - 2)
	// выставляем ровно на позицию точки, чтобы воспроизвести живой баг.
	const lines = buildTranscriptLines(
		state([{ kind: "assistant", id: "a1", text, startedAt: 0 }]),
		colors,
		displayWidth(`● ${text}`) - 1 + 2,
	);
	const assistant = lines.filter((line) => line.kind === "assistant").map((line) => line.text);

	assertNoPunctuationOnlyLines(assistant);
	assert.ok(
		assistant.some((line) => line.includes("RDR2.exe.")),
		`RDR2.exe. должен быть одной строкой:\n${assistant.join("\n")}`,
	);
	assert.ok(
		!assistant.some((line) => line.trim() === "RDR2.exe"),
		`слово не должно остаться без точки:\n${assistant.join("\n")}`,
	);
});
