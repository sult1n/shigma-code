import assert from "node:assert/strict";
import test from "node:test";
import {
	TextSelection,
	displayColumnToIndex,
	displayWidth,
	indexToDisplayColumn,
	isDragGesture,
	wrapLogicalLine,
} from "../selection.ts";
import type { TranscriptLine } from "../types.ts";

test("displayWidth: кириллица = 1, CJK и эмодзи = 2", () => {
	assert.equal(displayWidth("привет"), 6);
	assert.equal(displayWidth("日本語"), 6);
	assert.equal(displayWidth("😀"), 2);
	assert.equal(displayWidth("✅"), 2);
	assert.equal(displayWidth("❤️"), 2);
	assert.equal(displayWidth("a😀б"), 4);
	assert.equal(displayWidth("e\u0301"), 1); // combining accent
});

test("displayColumnToIndex/indexToDisplayColumn: границы колонок и суррогаты", () => {
	const text = "a😀б";
	assert.equal(displayColumnToIndex(text, 0), 0);
	assert.equal(displayColumnToIndex(text, 1), 1);
	assert.equal(displayColumnToIndex(text, 2), 1); // внутри широкого эмодзи
	assert.equal(displayColumnToIndex(text, 3), 3);
	assert.equal(displayColumnToIndex(text, 4), 4);
	assert.equal(displayColumnToIndex(text, 99), text.length);

	assert.equal(indexToDisplayColumn(text, 0), 0);
	assert.equal(indexToDisplayColumn(text, 1), 1);
	assert.equal(indexToDisplayColumn(text, 2), 1); // середина суррогатной пары
	assert.equal(indexToDisplayColumn(text, 3), 3);
	assert.equal(indexToDisplayColumn(text, 4), 4);

	const cyrillic = "привет";
	assert.equal(indexToDisplayColumn(cyrillic, 3), 3);
	assert.equal(displayColumnToIndex(cyrillic, 3), 3);
});

test("wrapLogicalLine: ряды, soft-wrap продолжения и гуттер", () => {
	assert.deepEqual(wrapLogicalLine("abcdef", 3), [
		{ start: 0, end: 3 },
		{ start: 3, end: 6, softWrap: true },
	]);

	const text = "   1 │ hello";
	const rows = wrapLogicalLine(text, 10, 6);
	assert.equal(rows[0]?.start, 6);
	assert.equal(text.slice(rows[0]!.start, rows[0]!.end), " hel");
	assert.equal(rows[1]?.softWrap, true);
	assert.equal(rows.map((row) => text.slice(row.start, row.end)).join(""), " hello");
	assert.ok(rows.every((row) => !text.slice(row.start, row.end).includes("1 │")));

	assert.deepEqual(wrapLogicalLine("", 5), [{ start: 0, end: 0 }]);
});

test("selection extract: soft-wrap продолжения склеиваются без \\n", () => {
	const lines: TranscriptLine[] = [
		{ text: "hello ", gutter: 0 },
		{ text: "world", softWrap: true },
		{ text: "next", gutter: 0 },
	];
	const selection = new TextSelection();
	selection.begin({ row: 0, col: 0 });
	selection.update({ row: 2, col: 4 });
	const extracted = selection.extract(lines);
	assert.equal(extracted.text, "hello world\nnext");
	assert.equal(extracted.spans.length, 3);
	assert.equal(extracted.lines, 3);
});

test("selection extract: логическая строка, разбитая wrapLogicalLine", () => {
	const logical = "abcdef";
	const rows = wrapLogicalLine(logical, 3);
	const lines: TranscriptLine[] = rows.map((row) => ({
		text: logical.slice(row.start, row.end),
		softWrap: row.softWrap,
		gutter: 0,
	}));
	const selection = new TextSelection();
	selection.begin({ row: 0, col: 0 });
	selection.update({ row: lines.length - 1, col: lines[lines.length - 1]!.text.length });
	assert.equal(selection.extract(lines).text, "abcdef");
});

test("selection extract: гуттер не попадает в текст, spans остаются", () => {
	const lines: TranscriptLine[] = [{ text: "   1 │ hello", gutter: 6 }];
	const selection = new TextSelection();
	selection.begin({ row: 0, col: 0 });
	selection.update({ row: 0, col: 12 });
	const extracted = selection.extract(lines);
	assert.equal(extracted.text, " hello");
	assert.ok(!extracted.text.includes("1 │"));
	assert.deepEqual(extracted.spans, [{ row: 0, start: 6, end: 12 }]);
	assert.deepEqual(selection.spansForRow(lines, 0), [{ row: 0, start: 6, end: 12 }]);
});

test("isDragGesture: порог по максимальной оси", () => {
	assert.equal(isDragGesture({ x: 1, y: 1 }, { x: 1, y: 1 }), false);
	assert.equal(isDragGesture({ x: 1, y: 1 }, { x: 2, y: 1 }), false);
	assert.equal(isDragGesture({ x: 1, y: 1 }, { x: 3, y: 1 }), true);
	assert.equal(isDragGesture({ x: 0, y: 0 }, { x: 0, y: 2 }), true);
	assert.equal(isDragGesture({ x: 0, y: 0 }, { x: 0, y: 3 }, 3), false);
	assert.equal(isDragGesture({ x: 0, y: 0 }, { x: 1, y: 0 }, 0), true);
});
