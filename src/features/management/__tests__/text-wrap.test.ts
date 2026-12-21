import assert from "node:assert/strict";
import test from "node:test";
import {
	displayWidth,
	wrapLabeledText,
	wrapLines,
	wrapParts,
	wrapText,
} from "../ui/text-wrap.ts";

const OBJECTIVE =
	"Задача — привести shigma code к паритету по фичам с omp. Фичи пили по мере сложности — сначала handlers, потом MCP tools и transcript wrapping; тестируй сделанное на реальном omp бекенде, если проблем нет, переходи к следующим по сложности фичам.";

test("wrap helper: long Cyrillic/Latin objective wraps without losing text or adding ellipsis", () => {
	for (const width of [40, 80, 120]) {
		const lines = wrapLabeledText("Objective: ", OBJECTIVE, width);
		assert.ok(lines.length > 1, `width=${width} must wrap`);
		for (const line of lines) {
			assert.ok(displayWidth(line) <= width, `line wider than ${width}: ${JSON.stringify(line)}`);
		}
		const joined = lines.map((line) => line.trim()).join(" ").replace(/\s+/g, " ");
		assert.equal(joined, `Objective: ${OBJECTIVE}`);
		assert.ok(!lines.join("\n").includes("…"), "must not introduce ellipsis");
		assert.ok(lines.slice(1).every((line) => line.startsWith(" ".repeat(11))), "continuation aligned under value");
	}
});

test("wrap helper: long token/URL is sliced by display width", () => {
	const url = `https://example.com/${"a".repeat(95)}?token=${"b".repeat(60)}`;
	const lines = wrapText(url, 40);
	assert.ok(lines.length >= 4);
	for (const line of lines) assert.ok(displayWidth(line) <= 40, line);
	assert.equal(lines.join(""), url);

	const wide = wrapText("日本語".repeat(10), 8);
	for (const line of wide) assert.ok(displayWidth(line) <= 8, line);
	assert.equal(wide.join(""), "日本語".repeat(10));
});

test("wrap helper: explicit newlines, blank lines and indentation are preserved", () => {
	const input = "Header\n\n    indented word list that is longer than twenty\n\nfooter";
	const lines = wrapText(input, 20);
	assert.equal(lines[0], "Header");
	assert.equal(lines[1], "");
	assert.ok(lines.some((line) => line === "" && line !== lines[0]));
	const indented = lines.filter((line) => line.startsWith("    "));
	assert.ok(indented.length >= 2, lines.join("\n"));
	for (const line of indented) {
		assert.ok(displayWidth(line) <= 20, line);
		assert.ok(line.startsWith("    "), line);
	}
	assert.equal(lines[lines.length - 1], "footer");
	assert.equal(
		lines.filter((line) => line.length > 0).join(" ").replace(/\s+/g, " "),
		"Header indented word list that is longer than twenty footer",
	);
});

test("wrapLines: hanging labels for ready output lines", () => {
	const lines = wrapLines(
		[
			`Objective: ${OBJECTIVE}`,
			"",
			`Tokens: 1,234 / 5,000 (3,766 left)`,
		],
		60,
		{ hangingLabels: true },
	);
	assert.ok(lines.length > 3);
	assert.ok(lines.includes(""));
	const objectiveLines = lines.slice(0, lines.indexOf(""));
	assert.equal(objectiveLines.map((line) => line.trim()).join(" "), `Objective: ${OBJECTIVE}`);
	assert.ok(!lines.join("\n").includes("…"));
});

test("wrapParts: preserves styles, newlines and fits width", () => {
	const parts = [
		{ text: "Objective: ", fg: "#ffffff", bold: true },
		{ text: OBJECTIVE, fg: "#aaaaaa" },
		{ text: "\n\n", fg: "#aaaaaa" },
		{ text: "    indented line with a very longword_aaaaaaaaaaaaaaaaaaaaaaaaaaaa", fg: "#00ff00" },
	];
	const lines = wrapParts(parts, 48, { continuationIndent: 2 });
	assert.ok(lines.length > 3);
	for (const line of lines) {
		const text = line.map((part) => part.text).join("");
		assert.ok(displayWidth(text) <= 48, text);
	}
	const flat = lines.map((line) => line.map((part) => part.text).join("")).join("\n");
	assert.ok(flat.includes("Objective: "));
	assert.ok(flat.replace(/\n/g, "").replace(/ /g, "").includes("verylongword_aaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
	assert.ok(!flat.includes("…"));
	assert.equal(
		flat.replace(/\n/g, "").replace(/\s+/g, ""),
		"Objective:" + OBJECTIVE.replace(/\s+/g, "") + "indentedlinewithaverylongword_aaaaaaaaaaaaaaaaaaaaaaaaaaaa",
	);
	const blank = lines.findIndex((line) => line.length === 0);
	assert.ok(blank > 0, "blank line preserved");
	const first = lines[0]!;
	assert.ok(first.some((part) => part.bold));
});
