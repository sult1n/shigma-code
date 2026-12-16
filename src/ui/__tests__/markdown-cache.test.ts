import assert from "node:assert/strict";
import test from "node:test";
import { BUILTIN_THEMES } from "../../themes/builtin.ts";
import { createMarkdownLineCache, renderMarkdownLines, renderMarkdownLinesCached } from "../transcript.ts";

const colors = BUILTIN_THEMES["claude-dark"]!.colors;

function textOf(lines: readonly (readonly { text: string }[])[]): string[] {
	return lines.map((parts) => parts.map((part) => part.text).join(""));
}

test("markdown cache: инкрементальный стрим совпадает с полным рендером", () => {
	const cache = createMarkdownLineCache();
	const finalText = [
		"## Heading",
		"",
		"First paragraph with **bold** and `code`.",
		"Continues on the next line.",
		"",
		"```ts",
		"const a = 1;",
		"",
		"const b = 2;",
		"```",
		"",
		"| Tool | What |",
		"| --- | --- |",
		"| read | file |",
		"",
		"Final paragraph that is still streaming",
	].join("\n");
	const cuts = [12, 40, 78, 118, 160, 210, 260, 330, finalText.length];
	for (const end of cuts) {
		const partial = finalText.slice(0, end);
		const incremental = renderMarkdownLinesCached(partial, colors, cache, false);
		const full = renderMarkdownLines(partial, colors);
		assert.deepEqual(textOf(incremental), textOf(full), `расхождение на длине ${end}`);
	}
	const completed = renderMarkdownLinesCached(finalText, colors, cache, true);
	assert.deepEqual(textOf(completed), textOf(renderMarkdownLines(finalText, colors)));
	// Повторный вызов завершённого блока не перепарсивает и возвращает кеш.
	assert.equal(renderMarkdownLinesCached(finalText, colors, cache, true), completed);
});
