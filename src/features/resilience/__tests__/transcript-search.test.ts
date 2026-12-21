import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@opentui/core/testing";
import {
	SearchBarController,
	TranscriptSearch,
	findMatches,
	formatSearchBar,
	splitSearchQuery,
} from "../transcript-search.ts";
import { DEFAULT_THEME, type SearchableBlock } from "../types.ts";
import { SearchBar } from "../ui/search-bar.ts";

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
	assert.equal(
		formatSearchBar({ open: true, query: "error", index: 2, total: 14, cursor: 2 }),
		"Find: er▏ror   3/14   [Enter/Shift+Enter · Esc]",
	);
	assert.equal(
		formatSearchBar({ open: true, query: "", index: 0, total: 0, cursor: 0 }),
		"Find: ▏   0/0   [Enter/Shift+Enter · Esc]",
	);
	assert.deepEqual(splitSearchQuery("a😀b", 2), { before: "a😀", after: "b" });
	assert.deepEqual(splitSearchQuery("abc", undefined), { before: "abc", after: "" });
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

test("search: query использует LineInput — Ctrl+A/E/W/U/K, Alt+Backspace, стрелки, русская раскладка", () => {
	const controller = new SearchBarController(BLOCKS);
	controller.open();
	const type = (text: string) => {
		for (const char of text) controller.handleKey({ name: char === " " ? "space" : char, sequence: char });
	};
	type("foo bar baz");
	assert.equal(controller.state.query, "foo bar baz");
	// Ctrl+ц = Ctrl+W удаляет слово; Alt+Backspace — тоже.
	controller.handleKey({ name: "ц", ctrl: true });
	assert.equal(controller.state.query, "foo bar ");
	assert.equal(controller.state.cursor, 8);
	controller.handleKey({ name: "backspace", meta: true });
	assert.equal(controller.state.query, "foo ");
	assert.equal(controller.state.cursor, 4);
	// Ctrl+ф = Ctrl+A, Ctrl+у = Ctrl+E.
	controller.handleKey({ name: "ф", ctrl: true });
	assert.equal(controller.state.cursor, 0);
	controller.handleKey({ name: "x", sequence: "x" });
	assert.equal(controller.state.query, "xfoo ");
	assert.equal(controller.state.cursor, 1);
	controller.handleKey({ name: "у", ctrl: true });
	assert.equal(controller.state.cursor, 5);
	// Стрелки и перемещение/удаление по словам.
	controller.handleKey({ name: "home" });
	assert.equal(controller.state.cursor, 0);
	controller.handleKey({ name: "right", ctrl: true });
	assert.equal(controller.state.cursor, 4);
	controller.handleKey({ name: "left", ctrl: true });
	assert.equal(controller.state.cursor, 0);
	controller.handleKey({ name: "right" });
	assert.equal(controller.state.cursor, 1);
	controller.handleKey({ name: "f", meta: true });
	assert.equal(controller.state.cursor, 4);
	controller.handleKey({ name: "и", meta: true }); // Alt+и = Alt+B
	assert.equal(controller.state.cursor, 0);
	controller.handleKey({ name: "delete" });
	assert.equal(controller.state.query, "foo ");
	assert.equal(controller.state.cursor, 0);
	controller.handleKey({ name: "end" });
	controller.handleKey({ name: "k", ctrl: true });
	assert.equal(controller.state.query, "foo ");
	// Ctrl+K/Ctrl+U на однострочном query.
	type("abc def");
	assert.equal(controller.state.query, "foo abc def");
	controller.handleKey({ name: "ф", ctrl: true });
	controller.handleKey({ name: "k", ctrl: true });
	assert.equal(controller.state.query, "");
	controller.handleKey({ name: "u", ctrl: true });
	assert.equal(controller.state.query, "");
	type("абв");
	assert.equal(controller.state.query, "абв");
	controller.handleKey({ name: "left" });
	controller.handleKey({ name: "u", ctrl: true });
	assert.equal(controller.state.query, "в");
	controller.handleKey({ name: "e", sequence: "e" });
	controller.handleKey({ name: "r", sequence: "r" });
	controller.handleKey({ name: "left" });
	assert.equal(controller.state.cursor, 1);
	assert.match(formatSearchBar(controller.state), /Find: e▏rв /);
});

test("search: движение курсора не сбрасывает выбранное совпадение", () => {
	const controller = new SearchBarController(BLOCKS);
	controller.open();
	for (const char of "error") controller.handleKey({ name: char, sequence: char });
	controller.handleKey({ name: "return" });
	const index = controller.state.index;
	assert.ok(controller.state.total > 1);
	assert.notEqual(index, 0);
	controller.handleKey({ name: "left" });
	assert.equal(controller.state.index, index);
	assert.equal(controller.state.query, "error");
});

test("SearchBar: курсор query рисуется в позиции", async () => {
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 100, height: 30 });
	const bar = new SearchBar(renderer, DEFAULT_THEME);
	try {
		bar.setState({ open: true, query: "error", index: 0, total: 3, cursor: 2 });
		await renderOnce();
		const frame = captureCharFrame();
		assert.ok(frame.includes("Find: er▏ror"), frame);
		bar.setState({ open: true, query: "", index: 0, total: 0, cursor: 0 });
		await renderOnce();
		assert.ok(captureCharFrame().includes("Find: ▏…"), captureCharFrame());
	} finally {
		bar.destroy();
		await dispose();
	}
});
