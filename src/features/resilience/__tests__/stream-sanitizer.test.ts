import assert from "node:assert/strict";
import test from "node:test";
import {
	ThinkTagParser,
	closeOpenCodeFence,
	sanitizeAbortedText,
	toolOutputLines,
	truncateToolOutput,
} from "../stream-sanitizer.ts";

const OPEN = "<" + "think" + ">";
const CLOSE = "<" + "/think" + ">";

test("think parser: тег, разрезанный посимвольно, уходит в thinking", () => {
	const parser = new ThinkTagParser();
	let text = "";
	let thinking = "";
	for (const char of `a ${OPEN} b ${CLOSE} c`) {
		const delta = parser.push(char);
		text += delta.text;
		thinking += delta.thinking;
	}
	const rest = parser.flush();
	text += rest.text;
	thinking += rest.thinking;
	assert.equal(text, "a  c");
	assert.equal(thinking, " b ");
});

test("think parser: все границы разреза, регистр и false-тег", () => {
	const input = `before ${OPEN.toUpperCase()}inside${CLOSE.toUpperCase()} after <div>tag</div>`;
	for (let split = 1; split < input.length; split += 1) {
		const parser = new ThinkTagParser();
		const first = parser.push(input.slice(0, split));
		const second = parser.push(input.slice(split));
		const rest = parser.flush();
		const text = first.text + second.text + rest.text;
		const thinking = first.thinking + second.thinking + rest.thinking;
		assert.equal(thinking, "inside", `split ${split}`);
		assert.equal(text, "before  after <div>tag</div>", `split ${split}`);
	}
});

test("think parser: flush отдаёт хвост в текущий канал", () => {
	const parser = new ThinkTagParser();
	assert.deepEqual(parser.push("hello <thi"), { text: "hello ", thinking: "" });
	assert.deepEqual(parser.flush(), { text: "<thi", thinking: "" });
	const inside = new ThinkTagParser();
	assert.deepEqual(inside.push(`a ${OPEN} b`), { text: "a ", thinking: " b" });
	assert.deepEqual(inside.flush(), { text: "", thinking: "" });
});

test("code fence: незакрытый блок закрывается, закрытый не меняется", () => {
	assert.equal(closeOpenCodeFence("before\n```js\nconst a = 1;"), "before\n```js\nconst a = 1;\n```\n");
	assert.equal(closeOpenCodeFence("```js\nx\n```\n"), "```js\nx\n```\n");
	assert.equal(closeOpenCodeFence("~~~~\nx"), "~~~~\nx\n~~~~\n");
	assert.equal(sanitizeAbortedText("text\n```\nopen"), "text\n```\nopen\n```\n");
});

test("truncate: 1000 строк → маркер и лимит", () => {
	const input = Array.from({ length: 1000 }, (_, index) => `line ${index}`).join("\n");
	const truncated = truncateToolOutput(input, { maxLines: 12, maxBytes: 1024 * 1024 });
	assert.equal(truncated.truncated, true);
	assert.ok(truncated.text.includes("... truncated"));
	assert.ok(truncated.omittedLines > 900);
	assert.ok(truncated.text.split("\n").length <= 13);
	assert.ok(truncated.text.startsWith("line 0"));
	assert.ok(truncated.text.endsWith("line 999"));
});

test("truncate: байтовый лимит не рвёт UTF-8", () => {
	const input = "привет\n".repeat(1000);
	const truncated = truncateToolOutput(input, { maxLines: 10_000, maxBytes: 512 });
	assert.equal(truncated.truncated, true);
	assert.ok(Buffer.byteLength(truncated.text, "utf8") <= 1024);
	assert.ok(!truncated.text.includes("\uFFFD"));
	assert.ok(truncated.omittedBytes > 0);
});

test("toolOutputLines проставляет гуттер", () => {
	const lines = toolOutputLines("a\nb", { gutter: 4, maxLines: 10 });
	assert.equal(lines.length, 2);
	assert.equal(lines[1]?.gutter, 4);
});

test("короткий вывод не меняется", () => {
	const result = truncateToolOutput("one\ntwo");
	assert.equal(result.truncated, false);
	assert.equal(result.text, "one\ntwo");
});
