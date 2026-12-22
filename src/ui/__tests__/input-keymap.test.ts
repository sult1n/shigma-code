import assert from "node:assert/strict";
import test from "node:test";
import { ARGUMENT_COMMANDS, TEXTAREA_KEY_BINDINGS, withArgumentSuffix } from "../input-keymap.ts";

type BindingLike = {
	name: string;
	ctrl?: boolean;
	shift?: boolean;
	meta?: boolean;
	super?: boolean;
};

function bindingKey(binding: BindingLike): string {
	return `${binding.name}:${binding.ctrl ? 1 : 0}:${binding.shift ? 1 : 0}:${binding.meta ? 1 : 0}:${binding.super ? 1 : 0}`;
}

test("withArgumentSuffix: команды с аргументом получают пробел", () => {
	assert.deepEqual([...ARGUMENT_COMMANDS].sort(), ["attach", "btw", "compact", "find", "goal", "guided-goal", "image", "theme", "thinking"]);
	for (const command of ARGUMENT_COMMANDS) {
		assert.equal(withArgumentSuffix(`/${command}`), `/${command} `);
	}
});

test("withArgumentSuffix: не трогает остальные варианты", () => {
	assert.equal(withArgumentSuffix("/thinking "), "/thinking ");
	assert.equal(withArgumentSuffix("/help"), "/help");
	assert.equal(withArgumentSuffix("/thinking now"), "/thinking now");
	assert.equal(withArgumentSuffix("thinking"), "thinking");
	assert.equal(withArgumentSuffix(""), "");
});

test("TEXTAREA_KEY_BINDINGS: обязательные действия и строковые Home/End", () => {
	const map = new Map(TEXTAREA_KEY_BINDINGS.map((binding) => [bindingKey(binding), binding.action]));

	assert.equal(map.get("home:0:0:0:0"), "line-home");
	assert.equal(map.get("end:0:0:0:0"), "line-end");
	assert.notEqual(map.get("home:0:0:0:0"), "buffer-home");
	assert.notEqual(map.get("end:0:0:0:0"), "buffer-end");

	const required = new Map([
		["a:1:0:0:0", "line-home"],
		["e:1:0:0:0", "line-end"],
		["w:1:0:0:0", "delete-word-backward"],
		["backspace:0:0:1:0", "delete-word-backward"],
		["u:1:0:0:0", "delete-to-line-start"],
		["k:1:0:0:0", "delete-to-line-end"],
		["left:1:0:0:0", "word-backward"],
		["right:1:0:0:0", "word-forward"],
		["b:0:0:1:0", "word-backward"],
		["f:0:0:1:0", "word-forward"],
	]);
	for (const [combo, action] of required) {
		assert.equal(map.get(combo), action, `binding ${combo}`);
	}

	// В собственном списке не должно быть конфликтующих дублей одного сочетания.
	assert.equal(map.size, TEXTAREA_KEY_BINDINGS.length);
});
