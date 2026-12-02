import assert from "node:assert/strict";
import test from "node:test";
import {
	TextSelection,
	copyText,
	finishSelection,
	osc52,
	performCtrlC,
	resolveCtrlCAction,
} from "../selection.ts";
import type { TranscriptLine } from "../types.ts";

const LINES: TranscriptLine[] = [
	{ text: "   1 │ function hello(name) {", gutter: 6 },
	{ text: "   2 │   return `hi ${name}`;", gutter: 6 },
	{ text: "   3 │ }", gutter: 6 },
	{ text: "─────", selectable: false },
	{ text: " ● Ran echo hello", gutter: 0 },
];

test("selection: извлечение по колонкам, гуттер и non-selectable", () => {
	const selection = new TextSelection();
	selection.begin({ row: 0, col: 7 });
	selection.update({ row: 1, col: 22 });
	assert.equal(selection.finish(), true);
	const extracted = selection.extract(LINES);
	assert.equal(extracted.text.split("\n")[0], "function hello(name) {");
	assert.ok(extracted.text.includes("return"));
	assert.equal(extracted.spans.length, 2);
	assert.equal(extracted.spans[0]?.start, 7);
	assert.ok(extracted.chars > 20);
	assert.equal(extracted.lines, 2);
});

test("selection: старт в гуттере обрезается, пустая строка не ломает", () => {
	const selection = new TextSelection();
	selection.begin({ row: 0, col: 0 });
	selection.update({ row: 0, col: 8 });
	const extracted = selection.extract(LINES);
	// col0..8 → "  " (гуттер) + "fun"? slice(6,8) = " f"? Проверяем отсутствие номера.
	assert.ok(!extracted.text.includes("1 │"), extracted.text);
	assert.ok(extracted.text.trim().startsWith("f"), extracted.text);
});

test("selection: невыделяемая строка пропускается", () => {
	const selection = new TextSelection();
	selection.begin({ row: 2, col: 7 });
	selection.update({ row: 3, col: 7 });
	const extracted = selection.extract(LINES);
	assert.equal(extracted.text, "}");
});

test("selection: highlightSegments считает спаны строки", () => {
	const selection = new TextSelection();
	selection.begin({ row: 0, col: 7 });
	selection.update({ row: 0, col: 15 });
	const spans = selection.spansForRow(LINES, 0);
	assert.equal(spans.length, 1);
	assert.deepEqual(spans[0], { row: 0, start: 7, end: 15 });
});

test("ctrl+c: выделение копируется, abort/exit не вызываются", () => {
	const calls: string[] = [];
	const action = resolveCtrlCAction({ selectionText: "hello", isStreaming: true, inputText: "draft" });
	assert.equal(action.kind, "copy");
	if (action.kind === "copy") assert.equal(action.status, "Copied 5 chars");
	performCtrlC(
		{ selectionText: "hello", isStreaming: true, inputText: "draft" },
		{
			copy: () => {
				calls.push("copy");
			},
			abort: () => calls.push("abort"),
			clearInput: () => calls.push("clear"),
			exit: () => calls.push("exit"),
			clearSelection: () => calls.push("clear-selection"),
		},
	);
	assert.deepEqual(calls, ["copy", "clear-selection"]);
});

test("ctrl+c: матрица приоритетов abort → clear → exit", () => {
	assert.equal(resolveCtrlCAction({ isStreaming: true, inputText: "draft" }).kind, "abort");
	assert.equal(resolveCtrlCAction({ isStreaming: false, inputText: "draft" }).kind, "clear-input");
	assert.equal(resolveCtrlCAction({}).kind, "exit");
	const calls: string[] = [];
	performCtrlC({ isStreaming: true }, { abort: () => calls.push("abort"), exit: () => calls.push("exit") });
	assert.deepEqual(calls, ["abort"]);
});

test("OSC52: UTF-8/кириллица, tmux-обёртка", () => {
	const sequence = osc52("привет");
	const payload = sequence.slice("\x1b]52;c;".length, -1);
	assert.equal(Buffer.from(payload, "base64").toString("utf8"), "привет");
	assert.ok(sequence.startsWith("\x1b]52;c;"));
	assert.ok(sequence.endsWith("\x07"));
	const tmux = osc52("x", { tmux: true });
	assert.ok(tmux.startsWith("\x1bPtmux;\x1b\x1b]52;c;"));
	assert.ok(tmux.endsWith("\x1b\\"));
});

test("copyText пишет OSC52 и возвращает статус", () => {
	const writes: string[] = [];
	const result = copyText("hi", { write: (data) => writes.push(data), env: {} });
	assert.equal(result.ok, true);
	assert.equal(result.status, "Copied 2 chars");
	assert.equal(writes.length, 1);
	assert.equal(Buffer.from(writes[0]!.slice("\x1b]52;c;".length, -1), "base64").toString("utf8"), "hi");
});

test("finishSelection копирует при copyOnSelect", () => {
	const selection = new TextSelection();
	selection.begin({ row: 0, col: 7 });
	selection.update({ row: 0, col: 15 });
	let copied = "";
	const result = finishSelection(selection, LINES, {
		copyOnSelect: true,
		copy: (text) => {
			copied = text;
			return { ok: true, chars: text.length, status: "Copied x chars", sequence: "" };
		},
		clear: () => selection.clear(),
	});
	assert.equal(result.copied, true);
	assert.equal(copied, "function");
	assert.equal(selection.active, false);
});
