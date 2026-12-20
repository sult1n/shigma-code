import assert from "node:assert/strict";
import test from "node:test";
import { latinKeyName, shortcutKeyName } from "../keyboard.ts";

test("latinKeyName maps Russian QWERTY physical keys to Latin", () => {
	assert.equal(latinKeyName("с"), "c");
	assert.equal(latinKeyName("ц"), "w");
	assert.equal(latinKeyName("ф"), "a");
	assert.equal(latinKeyName("у"), "e");
	assert.equal(latinKeyName("г"), "u");
	assert.equal(latinKeyName("л"), "k");
	assert.equal(latinKeyName("а"), "f");
	assert.equal(latinKeyName("в"), "d");
	assert.equal(latinKeyName("е"), "t");
	assert.equal(latinKeyName("о"), "j");
	assert.equal(latinKeyName("з"), "p");
	assert.equal(latinKeyName("ы"), "s");
	assert.equal(latinKeyName("С"), "C");
	assert.equal(latinKeyName("З"), "P");
});

test("latinKeyName leaves non-Cyrillic and functional keys untouched", () => {
	assert.equal(latinKeyName("c"), "c");
	assert.equal(latinKeyName("escape"), "escape");
	assert.equal(latinKeyName("return"), "return");
	assert.equal(latinKeyName("up"), "up");
	assert.equal(latinKeyName(""), "");
});

test("shortcutKeyName normalizes case and layout", () => {
	assert.equal(shortcutKeyName("С"), "c");
	assert.equal(shortcutKeyName("W"), "w");
	assert.equal(shortcutKeyName("Escape"), "escape");
});
