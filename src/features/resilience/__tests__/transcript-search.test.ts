import assert from "node:assert/strict";
import test from "node:test";
import {
	SearchBarController,
	TranscriptSearch,
	findMatches,
	formatSearchBar,
} from "../transcript-search.ts";
import type { SearchableBlock } from "../types.ts";

const BLOCKS: SearchableBlock[] = [
	{ kind: "user", id: "u1", text: "Почему падает parser? Error: unexpected token" },
	{ kind: "thinking", id: "th1", text: "Надо проверить error в потоке\nвторая строка\nтретья строка: ERROR снова", expanded: false },
	{ kind: "tool", id: "t1", name: "bash", args: { command: "grep -n error log.txt" }, output: "1:error one\n2:ok\n3:error three", expanded: false },
	{ kind: "assistant", id: "a1", text: "Исправил error в парсере." },
];

test("search: case-insensitive по всем блокам и полям", () => {
	const { matches } = findMatches(BLOCKS, "error");
	assert.ok(matches.length >= 6);
	assert.deepEqual(new Set(matches.map((match) => match.field)), new Set(["user", "thinking", "tool-header", "tool-output", "assistant"]));
	assert.ok(matches.some((match) => match.field === "thinking" && match.collapsed), "свёрнутый thinking помечен");
	assert.ok(matches.some((match) => match.field === "tool-output" && match.line === 2));
	assert.ok(matches.every((match) => match.text.slice(match.start, match.end).toLowerCase() === "error"));
});

test("search: regex и ошибка regex", () => {
	const { matches } = findMatches(BLOCKS, "err(or)?", { regex: true });
	assert.ok(matches.length > 0);
	const { error } = findMatches(BLOCKS, "([", { regex: true });
	assert.ok(error);
});

test("search: навигация next/prev с переносом", () => {
	const search = new TranscriptSearch(BLOCKS);
	const result = search.search("error");
	assert.ok(result.total > 2);
	const first = search.current;
	assert.equal(result.index, 0);
	const second = search.next();
	assert.notEqual(second?.start, first?.start);
	search.prev();
	assert.equal(search.state.index, 0);
	search.prev();
	assert.equal(search.state.index, result.total - 1);
});

test("search: setBlocks сохраняет текущее совпадение при обновлении ленты", () => {
	const search = new TranscriptSearch(BLOCKS);
	search.search("error");
	search.next();
	search.next();
	const selected = search.current;
	const index = search.state.index;
	assert.ok(selected);
	search.setBlocks([
		{ kind: "user", id: "u0", text: "error появился раньше" },
		...BLOCKS,
	]);
	assert.equal(search.state.index, index + 1, "сдвиг из-за нового совпадения сохранён");
	assert.equal(search.current?.blockId, selected!.blockId);
	assert.equal(search.current?.field, selected!.field);
	assert.equal(search.current?.line, selected!.line);
	assert.equal(search.current?.start, selected!.start);
	assert.equal(search.current?.blockIndex, selected!.blockIndex + 1);
	// Пустая выдача сбрасывает курсор.
	search.setBlocks([{ kind: "user", id: "u2", text: "без совпадений" }]);
	assert.equal(search.state.total, 0);
	assert.equal(search.state.index, -1);
});

test("search: формат однострочной панели", () => {
	assert.equal(
		formatSearchBar({ open: true, query: "error", index: 2, total: 14 }),
		"Find: error   3/14   [Enter/Shift+Enter · Esc]",
	);
	assert.equal(formatSearchBar({ open: true, query: "", index: 0, total: 0 }), "Find:    0/0   [Enter/Shift+Enter · Esc]");
});

test("search: контроллер Ctrl+F — ввод, Enter/Shift+Enter, Esc", () => {
	const states: string[] = [];
	const controller = new SearchBarController(BLOCKS, { onChange: (state) => states.push(`${state.open}:${state.index}/${state.total}`) });
	assert.equal(controller.handleKey({ name: "f", ctrl: true }), false);
	controller.open();
	assert.equal(controller.isOpen, true);
	for (const char of "error") controller.handleKey({ name: char, sequence: char });
	assert.ok(controller.state.total > 0);
	const before = controller.state.index;
	controller.handleKey({ name: "return" });
	assert.notEqual(controller.state.index, before);
	controller.handleKey({ name: "return", shift: true });
	assert.equal(controller.state.index, before);
	controller.handleKey({ name: "escape" });
	assert.equal(controller.isOpen, false);
	assert.deepEqual(states.at(-1)?.split(":")[0], "false");
});
