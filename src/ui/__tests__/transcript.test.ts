import assert from "node:assert/strict";
import test from "node:test";
import type { Block, UiState } from "../../state/types.ts";
import { BUILTIN_THEMES } from "../../themes/builtin.ts";
import { buildTranscriptLines, displayWidth, renderMarkdownLines } from "../transcript.ts";

const colors = BUILTIN_THEMES["claude-dark"]!.colors;

function state(blocks: Block[]): UiState {
	return {
		blocks,
		session: {},
		todos: [],
		subagents: [],
		jobs: [],
		dockExpanded: false,
		defaultToolsExpanded: false,
		defaultThinkingExpanded: false,
		steering: [],
		followUp: [],
	};
}

function flatten(parts: readonly { text: string }[]): string {
	return parts.map((part) => part.text).join("");
}

test("assistant: маркер `● ` и отступ 2 пробела у следующих строк", () => {
	const lines = buildTranscriptLines(
		state([{ kind: "assistant", id: "a1", text: "hello\nworld", startedAt: 0 }]),
		colors,
		80,
	);
	const assistant = lines.filter((line) => line.kind === "assistant");

	assert.equal(assistant[0]?.text, "● hello");
	assert.equal(assistant[0]?.gutter, 2);
	assert.equal(assistant[0]?.parts[0]?.text, "● ");
	assert.equal(assistant[0]?.parts[0]?.fg, colors.fg);

	assert.equal(assistant[1]?.text, "  world");
	assert.equal(assistant[1]?.gutter, 2);
});

test("assistant: мягкий перенос продолжается с двумя пробелами", () => {
	const long = "x".repeat(120);
	const lines = buildTranscriptLines(
		state([{ kind: "assistant", id: "a1", text: long, startedAt: 0 }]),
		colors,
		40,
	);
	const assistant = lines.filter((line) => line.kind === "assistant");

	assert.ok(assistant.length > 1);
	assert.ok(assistant[0]?.text.startsWith("● "));
	assert.equal(assistant[0]?.gutter, 2);
	assert.equal(assistant[1]?.softWrap, true);
	assert.ok(assistant[1]?.text.startsWith("  "));
	assert.equal(assistant[1]?.gutter, 2);
});

test("user: плашка ровно по тексту, `> ` на первой строке и gutter 2", () => {
	const lines = buildTranscriptLines(
		state([{ kind: "user", id: "u1", text: "hello\nsecond" }]),
		colors,
		80,
	);
	const user = lines.filter((line) => line.kind === "user");

	// Плашка ровно по тексту: 2 строки, без padding-строк.
	assert.equal(user.length, 2);

	assert.equal(user[0]?.text, "> hello");
	assert.equal(user[0]?.bg, colors.userBg);
	assert.equal(user[0]?.gutter, 2);
	assert.equal(user[0]?.parts[0]?.text, "> ");

	assert.equal(user[1]?.text, "  second");
	assert.equal(user[1]?.bg, colors.userBg);
	assert.equal(user[1]?.gutter, 2);
	assert.ok(user.every((line) => line.text !== ""), "no blank user plate rows");
});

test("user: одна строка промпта — ровно одна строка плашки", () => {
	const lines = buildTranscriptLines(state([{ kind: "user", id: "u1", text: "hello" }]), colors, 80);
	const user = lines.filter((line) => line.kind === "user");

	assert.equal(user.length, 1);
	assert.equal(user[0]?.text, "> hello");
	assert.equal(user[0]?.bg, colors.userBg);
	assert.equal(user[0]?.gutter, 2);
	assert.equal(user[0]?.parts[0]?.text, "> ");
});

test("inline code: бэктики убраны, часть окрашена inlineCode", () => {
	const rendered = renderMarkdownLines("run `npm test` now", colors);
	const parts = rendered[0] ?? [];

	assert.equal(flatten(parts), "run npm test now");
	assert.ok(parts.some((part) => part.text === "npm test" && part.fg === colors.inlineCode));
	assert.ok(!flatten(parts).includes("`"));
});

test("table: нет `|---|` и сырых `|`, шапка жирная, разделитель `│`", () => {
	const rendered = renderMarkdownLines("| Name | Value |\n| --- | --- |\n| alpha | 1 |\n| beta | 2 |", colors);
	const flat = rendered.map(flatten);

	// top, header, separator, 2 body rows, bottom.
	assert.equal(rendered.length, 6);
	assert.ok(flat.every((line) => !line.includes("|")));
	assert.ok(flat.filter((line) => line.includes("│")).length === 3, "header + 2 body rows");
	assert.ok(!flat.some((line) => line.includes("---")));
	assert.ok(flat[0]?.startsWith("┌") && flat[0]?.includes("┬"));
	assert.ok(flat[2]?.startsWith("├") && flat[2]?.includes("┼"));
	assert.ok(flat[5]?.startsWith("└") && flat[5]?.includes("┴"));

	const header = rendered[1] ?? [];
	assert.ok(header.some((part) => part.text === "Name" && part.bold === true));
	assert.ok(header.some((part) => part.text === "Value" && part.bold === true));
});

test("code fence: строки ``` убраны, код окрашен codeBlock без рамки", () => {
	const rendered = renderMarkdownLines("```ts\nconst x = 1;\n```", colors);

	assert.equal(rendered.length, 1);
	const parts = rendered[0] ?? [];
	assert.equal(flatten(parts), "const x = 1;");
	assert.ok(parts.every((part) => part.fg === colors.codeBlock));
	assert.ok(!flatten(parts).includes("```"));
});

test("ask: pending строка и ответ в стиле тулзов", () => {
	const question = { id: "auth", question: "Which auth?", options: [{ label: "Cookie" }, { label: "Bearer" }] };
	const pending = buildTranscriptLines(
		state([
			{
				kind: "tool",
				id: "ask:1",
				name: "ask",
				args: { pending: true, questions: [question] },
				status: "pending",
				output: "",
				expanded: false,
			},
		]),
		colors,
		100,
	);
	assert.ok(pending.some((line) => line.text === "● Asking user  waiting for answer below…"), pending.map((line) => line.text).join("\n"));

	const done = buildTranscriptLines(
		state([
			{
				kind: "tool",
				id: "ask:1",
				name: "ask",
				args: { questions: [question] },
				status: "ok",
				output: "",
				details: { answers: [{ id: "auth", selectedOptions: ["Bearer"] }] },
				expanded: false,
			},
		]),
		colors,
		100,
	);
	assert.ok(done.some((line) => line.text === '● Asked "Which auth?" → Bearer'), done.map((line) => line.text).join("\n"));
});

test("ask: несколько вопросов и форма дают краткое резюме", () => {
	const multi = buildTranscriptLines(
		state([
			{
				kind: "tool",
				id: "ask:flow",
				name: "ask",
				args: { questions: [{ question: "Storage", options: [] }, { question: "Scope", options: [] }] },
				status: "ok",
				output: "",
				details: {
					answers: [
						{ id: "storage", selectedOptions: ["history.json"] },
						{ id: "scope", selectedOptions: ["models", "resume"] },
					],
				},
				expanded: false,
			},
		]),
		colors,
		100,
	);
	assert.ok(multi.some((line) => line.text === "● Asked 2 questions → history.json · models, resume"), multi.map((line) => line.text).join("\n"));
});

test("ask: раскрытие показывает вопрос, ответ и note", () => {
	const lines = buildTranscriptLines(
		state([
			{
				kind: "tool",
				id: "ask:1",
				name: "ask",
				args: { questions: [{ id: "auth", question: "Which auth?", options: [] }] },
				status: "ok",
				output: "",
				details: {
					answers: [{ id: "auth", selectedOptions: ["Bearer"], customInput: "short token" }],
					notes: { auth: "rotate weekly" },
				},
				expanded: true,
			},
		]),
		colors,
		120,
	);
	const text = lines.map((line) => line.text).join("\n");
	assert.match(text, /Q Which auth\?/);
	assert.match(text, /A Bearer, "short token"/);
	assert.match(text, /note: rotate weekly/);
});

test("ask form: ответ из formAnswers показывается без кавычек", () => {
	const lines = buildTranscriptLines(
		state([
			{
				kind: "tool",
				id: "ask:form",
				name: "ask",
				args: { html: "<form><input name=\"q\" type=\"text\"></form>" },
				status: "ok",
				output: "",
				details: { answers: [{ name: "q", question: "Как именно?", answer: "ыыыы" }] },
				expanded: true,
			},
		]),
		colors,
		120,
	);
	assert.ok(lines.some((line) => /Q Как именно\?/.test(line.text)), lines.map((line) => line.text).join("\n"));
	assert.ok(lines.some((line) => /A ыыыы$/.test(line.text)), lines.map((line) => line.text).join("\n"));
});

test("ask: note попадает в компактную строку и в раскрытие", () => {
	const lines = buildTranscriptLines(
		state([
			{
				kind: "tool",
				id: "ask:1",
				name: "ask",
				args: { questions: [{ id: "auth", question: "Which auth?", options: [] }] },
				status: "ok",
				output: "",
				details: {
					answers: [{ id: "auth", selectedOptions: ["Bearer"] }],
					notes: { auth: "rotate weekly" },
				},
				expanded: false,
			},
		]),
		colors,
		120,
	);
	assert.ok(
		lines.some((line) => line.text === '● Asked "Which auth?" → Bearer · note: rotate weekly'),
		lines.map((line) => line.text).join("\n"),
	);
});

test("user: перенос по словам, а не посреди слова", () => {
	const prompt =
		"In the current directory, edit hello.txt so the line beta becomes BETA. Then run cat hello.txt with the bash tool. Then reply exactly DONE.";
	const words = new Set(prompt.split(/\s+/));
	const lines = buildTranscriptLines(state([{ kind: "user", id: "u1", text: prompt }]), colors, 74).filter(
		(line) => line.kind === "user",
	);
	assert.ok(lines.length > 1, lines.map((line) => line.text).join("\n"));
	for (const line of lines) {
		const body = line.text.replace(/^(?:> | {2})/, "");
		for (const word of body.split(/\s+/).filter(Boolean)) {
			assert.ok(words.has(word), `слово разорвано: ${JSON.stringify(word)} в ${JSON.stringify(line.text)}`);
		}
		assert.ok(displayWidth(line.text) <= 74, line.text);
	}
});

test("todo/task не дублируются с activity-строками", () => {
	const phases = [{ name: "Демо 2", tasks: [
		{ content: "Inspect", status: "pending" },
		{ content: "Wire", status: "pending" },
		{ content: "Verify", status: "pending" },
	] }];
	const todoTool = {
		kind: "tool" as const,
		id: "todo-1",
		name: "todo",
		args: { op: "init" },
		status: "ok" as const,
		output: "Todos updated.",
		details: { op: "init", phases },
		expanded: false,
	};
	const todoActivity = {
		kind: "activity" as const,
		id: "activity-todos",
		label: "Updated todos",
		detail: "(0/3 · Демо 2)",
		tone: "running" as const,
	};
	const onlyTodo = buildTranscriptLines(state([todoTool, todoActivity]), colors, 100).filter((line) => line.text.includes("Updated todos"));
	assert.equal(onlyTodo.length, 1, onlyTodo.map((line) => line.text).join("\n"));
	assert.equal(onlyTodo[0]?.text, "● Updated todos  (0/3 · Демо 2)");

	const taskTool = {
		kind: "tool" as const,
		id: "task-1",
		name: "task",
		args: { agent: "DemoScout2" },
		status: "ok" as const,
		output: "Spawned agent `DemoScout2`... read proc://DemoScout2",
		details: { progress: [{ id: "DemoScout2", status: "running", durationMs: 65_000 }] },
		expanded: false,
	};
	const taskActivity = {
		kind: "activity" as const,
		id: "activity-agents",
		label: "Task DemoScout2",
		detail: "(running 65s)",
		tone: "running" as const,
	};
	const text = buildTranscriptLines(state([taskTool, taskActivity]), colors, 100).map((line) => line.text).join("\n");
	assert.equal((text.match(/Task DemoScout2/g) ?? []).length, 1, text);
	assert.ok(!text.includes("proc://"), text);

	const expanded = buildTranscriptLines(state([{ ...todoTool, expanded: true }]), colors, 120).map((line) => line.text).join("\n");
	assert.ok(expanded.includes("○ Inspect"), expanded);
	assert.ok(expanded.includes("○ Wire"), expanded);
});
