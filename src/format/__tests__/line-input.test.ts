import assert from "node:assert/strict";
import test from "node:test";
import { LineInput, type LineKeyLike } from "../line-input.ts";

function key(name: string, options: Partial<LineKeyLike> = {}): LineKeyLike {
	return { name, sequence: "", ctrl: false, meta: false, option: false, shift: false, ...options };
}

test("line input: printable input and paste insert at cursor; unicode by code points", () => {
	const input = new LineInput("abc");
	assert.equal(input.cursor, 3);
	assert.equal(input.handleKey(key("x", { sequence: "x" })), true);
	assert.equal(input.value, "abcx");
	input.moveLeft();
	input.moveLeft();
	assert.equal(input.cursor, 2);
	input.insert("😀");
	assert.equal(input.value, "ab😀cx");
	assert.equal(input.cursor, 3);
	input.handleKey(key("backspace"));
	assert.equal(input.value, "abcx");
	assert.equal(input.cursor, 2);
	// Синтетическое событие без sequence: кириллица по имени.
	input.handleKey(key("ф"));
	assert.equal(input.value, "abфcx");
	assert.equal(input.cursor, 3);
	// Управляющие/функциональные клавиши не вставляются.
	assert.equal(input.handleKey(key("escape")), false);
	assert.equal(input.handleKey(key("up")), false);
	assert.equal(input.handleKey(key("tab")), false);
	assert.equal(input.value, "abфcx");
});

test("line input: Home/End/Ctrl+A/Ctrl+E, including Russian layout", () => {
	const input = new LineInput("hello world");
	assert.equal(input.handleKey(key("home")), true);
	assert.equal(input.cursor, 0);
	assert.equal(input.handleKey(key("end")), true);
	assert.equal(input.cursor, 11);
	assert.equal(input.handleKey(key("ф", { ctrl: true })), true); // Ctrl+ф = Ctrl+A
	assert.equal(input.cursor, 0);
	assert.equal(input.handleKey(key("у", { ctrl: true })), true); // Ctrl+у = Ctrl+E
	assert.equal(input.cursor, 11);
});

test("line input: Left/Right, Backspace/Delete at boundaries", () => {
	const input = new LineInput("ab");
	assert.equal(input.handleKey(key("backspace")), true);
	assert.equal(input.value, "a");
	input.moveLeft();
	assert.equal(input.handleKey(key("delete")), true);
	assert.equal(input.value, "");
	assert.equal(input.handleKey(key("delete")), true);
	assert.equal(input.value, "");
	input.moveToStart();
	assert.equal(input.handleKey(key("backspace")), true);
	assert.equal(input.value, "");
	input.insert("xyz");
	input.moveToEnd();
	input.moveRight();
	assert.equal(input.cursor, 3);
	input.moveLeft();
	assert.equal(input.cursor, 2);
	assert.equal(input.handleKey(key("left")), true);
	assert.equal(input.cursor, 1);
	assert.equal(input.handleKey(key("right")), true);
	assert.equal(input.cursor, 2);
});

test("line input: word movement and deletion with Ctrl+W/Alt+Backspace, Russian layout", () => {
	const input = new LineInput("one two three");
	input.moveToEnd();
	assert.equal(input.handleKey(key("left", { ctrl: true })), true);
	assert.equal(input.cursor, 8);
	assert.equal(input.handleKey(key("left", { ctrl: true })), true);
	assert.equal(input.cursor, 4);
	assert.equal(input.handleKey(key("right", { ctrl: true })), true);
	assert.equal(input.cursor, 7);
	assert.equal(input.handleKey(key("b", { meta: true })), true);
	assert.equal(input.cursor, 4);
	assert.equal(input.handleKey(key("и", { meta: true })), true); // Alt+и = Alt+B
	assert.equal(input.cursor, 0);
	assert.equal(input.handleKey(key("а", { meta: true })), true); // Alt+а = Alt+F
	assert.equal(input.cursor, 3);
	input.moveToEnd();
	assert.equal(input.handleKey(key("ц", { ctrl: true })), true); // Ctrl+ц = Ctrl+W
	assert.equal(input.value, "one two ");
	assert.equal(input.cursor, 8);
	assert.equal(input.handleKey(key("backspace", { meta: true })), true);
	assert.equal(input.value, "one ");
	input.moveToEnd();
	input.insert("four five");
	input.moveToEnd();
	assert.equal(input.handleKey(key("w", { ctrl: true })), true);
	assert.equal(input.value, "one four ");
});

test("line input: Ctrl+U/Ctrl+K delete to line boundaries", () => {
	const input = new LineInput("abc def");
	input.cursor = 3;
	assert.equal(input.handleKey(key("k", { ctrl: true })), true);
	assert.equal(input.value, "abc");
	assert.equal(input.cursor, 3);
	input.insert(" def ghi");
	input.cursor = 4;
	assert.equal(input.handleKey(key("u", { ctrl: true })), true);
	assert.equal(input.value, "def ghi");
	assert.equal(input.cursor, 0);
});

test("line input: multiline Enter, Home/End per line, Ctrl+A/E whole text, line deletes", () => {
	const input = new LineInput("one two\nthree", { multiline: true });
	// Курсор в конце: Home/End — по последней строке "three" (8..13).
	assert.equal(input.handleKey(key("home")), true);
	assert.equal(input.cursor, 8);
	assert.equal(input.handleKey(key("end")), true);
	assert.equal(input.cursor, 13);
	assert.equal(input.handleKey(key("ф", { ctrl: true })), true);
	assert.equal(input.cursor, 0);
	assert.equal(input.handleKey(key("у", { ctrl: true })), true);
	assert.equal(input.cursor, 13);
	// Enter вставляет перевод строки в позицию курсора; Ctrl+Enter не обрабатывается.
	input.cursor = 3;
	assert.equal(input.handleKey(key("return", { sequence: "\r" })), true);
	assert.equal(input.value, "one\n two\nthree");
	assert.equal(input.cursor, 4);
	assert.equal(input.handleKey(key("return", { ctrl: true })), false);
	// Курсор на второй строке " two" (4..8): Home/End в пределах строки.
	assert.equal(input.handleKey(key("home")), true);
	assert.equal(input.cursor, 4);
	assert.equal(input.handleKey(key("end")), true);
	assert.equal(input.cursor, 8);
	// Ctrl+K удаляет до конца текущей строки, не трогая \n.
	input.cursor = 5;
	assert.equal(input.handleKey(key("k", { ctrl: true })), true);
	assert.equal(input.value, "one\n \nthree");
	assert.equal(input.cursor, 5);
	// Ctrl+U удаляет до начала текущей строки (пробел), не трогая \n.
	assert.equal(input.handleKey(key("u", { ctrl: true })), true);
	assert.equal(input.value, "one\n\nthree");
	assert.equal(input.cursor, 4);
});

test("line input: split/mask/lineColumn and setValue cursor options", () => {
	const input = new LineInput("ab😀c");
	input.cursor = 2;
	assert.deepEqual(input.split(), { before: "ab", after: "😀c" });
	assert.deepEqual(input.split(true), { before: "••", after: "••" });
	input.setValue("one\ntwo", "start");
	assert.equal(input.cursor, 0);
	assert.deepEqual(input.lineColumn(), { line: 0, column: 0 });
	input.cursor = 5;
	assert.deepEqual(input.lineColumn(), { line: 1, column: 1 });
	input.setValue("x", 99);
	assert.equal(input.cursor, 1);
	input.clear();
	assert.equal(input.value, "");
	assert.equal(input.cursor, 0);
});
