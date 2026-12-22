import assert from "node:assert/strict";
import test from "node:test";
import {
	DEFAULT_TOOL_DISPLAY_VARIANT,
	extractPartialJsonString,
	nextToolDisplayVariant,
	normalizeToolDisplayVariant,
	parseComposingTool,
	toolDisplayVariantLabel,
} from "../tool-display.ts";

test("tool display: default variant 2, aliases и циклический выбор", () => {
	assert.equal(DEFAULT_TOOL_DISPLAY_VARIANT, 2);
	assert.equal(normalizeToolDisplayVariant(undefined), 2);
	assert.equal(normalizeToolDisplayVariant(3), 3);
	assert.equal(normalizeToolDisplayVariant("4"), 4);
	assert.equal(normalizeToolDisplayVariant("auto-tail"), 2);
	assert.equal(normalizeToolDisplayVariant("full-stream"), 3);
	assert.equal(normalizeToolDisplayVariant("bogus"), 2);
	assert.equal(normalizeToolDisplayVariant(99), 2);
	assert.equal(nextToolDisplayVariant(1, 1), 2);
	assert.equal(nextToolDisplayVariant(4, 1), 1);
	assert.equal(nextToolDisplayVariant(1, -1), 4);
	assert.match(toolDisplayVariantLabel(2), /Auto-tail/);
});

test("partial JSON: недописанные строки и escape-последовательности", () => {
	const raw =
		'{"path":"src/backend/partial-json.ts","content":"export const x = 1;\\nexport const y = 2;\\nexport function f() {';
	assert.equal(extractPartialJsonString(raw, "path"), "src/backend/partial-json.ts");
	assert.equal(
		extractPartialJsonString(raw, "content"),
		"export const x = 1;\nexport const y = 2;\nexport function f() {",
	);
	assert.equal(extractPartialJsonString('{"content":"quote: \\"x\\"','content'), 'quote: "x"');
	assert.equal(extractPartialJsonString('{"path":"a.ts"', "path"), "a.ts");
	assert.equal(extractPartialJsonString('{"content":"\\u041f\\u0440', "content"), "Пр");
	assert.equal(extractPartialJsonString('{"path":"a.ts"}', "missing"), undefined);
});

test("partial JSON: ключ внутри строкового значения не путается с top-level", () => {
	const raw =
		'{"old_text":"const sample = \'\\"new_text\\": 1\';","new_text":"const next = 2;';
	assert.equal(extractPartialJsonString(raw, "old_text"), "const sample = '\"new_text\": 1';");
	assert.equal(extractPartialJsonString(raw, "new_text"), "const next = 2;");
});

test("composing preview: write показывает путь, строки и номера строк", () => {
	const raw =
		'{"path":"src/backend/partial-json.ts","content":"export interface X {\\n  path?: string;\\n  command?: string;\\n}\\n';
	const preview = parseComposingTool("write", raw);
	assert.equal(preview.label, "Write src/backend/partial-json.ts");
	assert.match(preview.meta, /^writing · 5 lines · \d+ B$/);
	assert.equal(preview.previewKind, "code");
	assert.deepEqual(preview.rows, [
		{ kind: "code", line: 1, text: "export interface X {" },
		{ kind: "code", line: 2, text: "  path?: string;" },
		{ kind: "code", line: 3, text: "  command?: string;" },
		{ kind: "code", line: 4, text: "}" },
		{ kind: "code", line: 5, text: "" },
	]);
});

test("composing preview: edit показывает старые/новые строки как diff", () => {
	const args = JSON.stringify({
		path: "src/ui/app.ts",
		old_string: "case \"start\":\n  old();",
		new_string: "case \"delta\":\n  update();\n  break;\ncase \"start\":\n  next();",
	});
	const preview = parseComposingTool("edit", args);
	assert.equal(preview.label, "Edit src/ui/app.ts");
	assert.equal(preview.previewKind, "diff");
	assert.equal(preview.rows.filter((row) => row.kind === "diff" && row.sign === "-").length, 2);
	assert.equal(preview.rows.filter((row) => row.kind === "diff" && row.sign === "+").length, 5);
});

test("composing preview: bash обрезает длинную команду и считает chars", () => {
	const command = `node --test ${"x".repeat(70)}`;
	const preview = parseComposingTool("bash", `{"command":${JSON.stringify(command)}`);
	assert.equal(preview.previewKind, "bash");
	assert.equal(preview.meta, `${command.length} chars`);
	assert.ok(preview.label.startsWith("Bash node --test "));
	assert.ok(preview.label.endsWith("…"));
	assert.ok(preview.label.length <= "Bash ".length + 62 + 1);
});

test("composing preview: неизвестный тул получает компактный заголовок", () => {
	const preview = parseComposingTool("read", '{"path":"src/backend/rpc.ts","limit":120');
	assert.equal(preview.label, "Read src/backend/rpc.ts");
	assert.equal(preview.supported, false);
	assert.equal(parseComposingTool("", "").label, "Preparing tool…");
});
