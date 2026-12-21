import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@opentui/core/testing";
import { App } from "../app.ts";
import { applyEvent, initialState, toggleThinking, toggleTool } from "../../state/reducer.ts";
import { DEFAULT_THEME, loadThemes } from "../../themes/index.ts";
import type { ViewLine } from "../transcript.ts";
import type { BackendEvent, UiState } from "../../state/types.ts";

const HANDLERS = {
	onSubmit() {},
	onAbort() {},
	onQuit() {},
	onToggleThinking() {},
	onToggleTool() {},
	onToggleThinkingVisibility() {},
	onToggleAll() {},
	onRewind() {},
	onJump() {},
	onToggleDock() {},
	onKillJob() {},
	onNewOutput() {},
	onSelectionFinished() {},
};

async function makeApp(): Promise<{ app: App; dispose: () => Promise<void> }> {
	const { renderer, dispose } = await createTestRenderer({ width: 120, height: 40 });
	const theme = loadThemes().get(DEFAULT_THEME);
	const app = new App(renderer, theme, { version: "test", cwd: "/tmp" }, HANDLERS as never);
	return { app, dispose };
}

function transcript(app: App): ViewLine[] {
	return (app as never as { lineViews: ViewLine[] }).lineViews;
}

function render(self: readonly ViewLine[]): string {
	return self.map((line) => `${line.kind}:${line.text}`).join("\n");
}

function assertSingleSpacers(lines: readonly ViewLine[]): void {
	for (let index = 1; index < lines.length; index += 1) {
		assert.ok(
			!(lines[index - 1]?.kind === "spacer" && lines[index]?.kind === "spacer"),
			`double spacer:\n${render(lines)}`,
		);
	}
	const content = lines
		.map((line, index) => ({ line, index }))
		.filter((entry) => entry.line.kind !== "spacer");
	for (let index = 1; index < content.length; index += 1) {
		const previous = content[index - 1]!;
		const current = content[index]!;
		if (!previous.line.blockId || !current.line.blockId || previous.line.blockId === current.line.blockId) continue;
		const gaps = current.index - previous.index - 1;
		assert.equal(
			gaps,
			1,
			`expected one blank between ${previous.line.blockId} and ${current.line.blockId}:\n${render(lines)}`,
		);
	}
}

function push(
	app: App,
	state: UiState,
	event: BackendEvent,
): UiState {
	const next = applyEvent(state, event);
	app.setState(next);
	assertSingleSpacers(transcript(app));
	return next;
}

test("App: Thinking collapsed + streaming assistant держат ровно один отступ до/после Ctrl+T", async () => {
	const { app, dispose } = await makeApp();
	try {
		let state = initialState();
		state = push(app, state, { type: "user_message", id: "u1", text: "скажи прикольно" });
		state = push(app, state, { type: "thinking_start", id: "th", at: 1000 });
		state = push(app, state, { type: "thinking_delta", id: "th", delta: "reasoning", at: 1000 });
		state = push(app, state, { type: "thinking_end", id: "th", at: 2000 });
		state = push(app, state, { type: "assistant_start", id: "a1", at: 3000 });
		state = push(app, state, {
			type: "assistant_text",
			id: "a1",
			delta: "Держи:\n\n> Лучший код — тот, который ты не написал.\n\nА если серьёзно: это шутка.",
		});
		state = push(app, state, { type: "assistant_end", id: "a1", at: 4000 });
		state = push(app, state, {
			type: "turn_metrics",
			assistantId: "a1",
			agent: "shigma code",
			mode: "build",
			model: "deepseek-v4",
			durationMs: 5000,
			streamMs: 1000,
			outputTokens: 80,
			contextUsed: 1200,
			contextLimit: 128_000,
		});

		const checkCollapsed = () => {
			const lines = transcript(app);
			const header = lines.findIndex((line) => line.kind === "thinking");
			const answer = lines.findIndex((line) => line.text === "● Держи:");
			assert.ok(header >= 0 && answer > header, render(lines));
			assert.equal(answer, header + 2, `Thinking → answer needs one blank:\n${render(lines)}`);
			assert.equal(lines[header + 1]?.kind, "spacer");
			const quote = lines.findIndex((line) => line.text === "  > Лучший код — тот, который ты не написал.");
			const paragraph = lines.findIndex((line) => line.text === "  А если серьёзно: это шутка.");
			assert.equal(quote, answer + 2, render(lines));
			assert.equal(paragraph, quote + 2, render(lines));
			const footer = lines.findIndex((line) => line.text.includes("└ shigma code"));
			assert.equal(footer, paragraph + 1, `footer adjoins the answer:\n${render(lines)}`);
			assert.ok(lines.slice(answer, footer + 1).every((line) => line.gutter === 2 || line.kind === "spacer"), render(lines));
			assertSingleSpacers(lines);
		};

		checkCollapsed();

		state = toggleThinking(state, "th");
		app.setState(state);
		assertSingleSpacers(transcript(app));
		{
			const lines = transcript(app);
			const body = lines.findIndex((line) => line.text === "  │ reasoning");
			const answer = lines.findIndex((line) => line.text === "● Держи:");
			assert.ok(body >= 0 && answer > body, render(lines));
			assert.equal(lines[body]?.gutter, 4, render(lines));
			assert.equal(answer, body + 2, `expanded Thinking → answer needs one blank:\n${render(lines)}`);
		}

		state = toggleThinking(state, "th");
		app.setState(state);
		checkCollapsed();
	} finally {
		app.destroy();
		await dispose();
	}
});

test("App: incremental streaming не теряет и не дублирует отступы между блоками", async () => {
	const { app, dispose } = await makeApp();
	try {
		let state = initialState();
		state = push(app, state, { type: "user_message", id: "u1", text: "first" });
		state = push(app, state, { type: "thinking_start", id: "th", at: 1000 });
		state = push(app, state, { type: "thinking_delta", id: "th", delta: "thought", at: 1000 });
		state = push(app, state, { type: "thinking_end", id: "th", at: 2000 });
		state = push(app, state, { type: "tool_call", id: "t1", name: "read", args: { path: "/a" } });
		state = push(app, state, { type: "tool_result", id: "t1", ok: true, output: "line", durationMs: 10 });
		state = push(app, state, { type: "assistant_start", id: "a1", at: 3000 });
		state = push(app, state, { type: "assistant_text", id: "a1", delta: "answer" });
		{
			const lines = transcript(app);
			const tool = lines.findIndex((line) => line.text === "● Read /a");
			const answer = lines.findIndex((line) => line.text === "● answer");
			assert.equal(answer, tool + 2, `tool → streamed answer needs one blank:\n${render(lines)}`);
		}
		state = push(app, state, { type: "assistant_end", id: "a1", at: 4000 });
		state = push(app, state, {
			type: "turn_metrics",
			assistantId: "a1",
			agent: "shigma code",
			mode: "build",
			model: "deepseek-v4",
			durationMs: 4000,
			outputTokens: 10,
			contextUsed: 100,
			contextLimit: 128_000,
		});
		state = push(app, state, { type: "user_message", id: "u2", text: "second" });
		state = push(app, state, { type: "assistant_start", id: "a2", at: 5000 });
		state = push(app, state, { type: "assistant_text", id: "a2", delta: "second answer" });
		{
			const lines = transcript(app);
			const footer = lines.findIndex((line) => line.text.includes("└ shigma code"));
			const user = lines.findIndex((line) => line.text === "> second");
			const answer = lines.findIndex((line) => line.text === "● second answer");
			assert.equal(user, footer + 2, `footer → user needs one blank:\n${render(lines)}`);
			assert.equal(answer, user + 2, `user → streamed answer needs one blank:\n${render(lines)}`);
		}

		state = toggleThinking(state, "th");
		app.setState(state);
		assertSingleSpacers(transcript(app));
		state = toggleThinking(state, "th");
		app.setState(state);
		assertSingleSpacers(transcript(app));
		state = toggleTool(state, "t1");
		app.setState(state);
		assertSingleSpacers(transcript(app));
		state = toggleTool(state, "t1");
		app.setState(state);
		assertSingleSpacers(transcript(app));
	} finally {
		app.destroy();
		await dispose();
	}
});

test("App: скрытые todo/task дубли не оставляют устаревших строк и отступов", async () => {
	const { app, dispose } = await makeApp();
	try {
		let state = initialState();
		state = push(app, state, { type: "user_message", id: "u1", text: "work" });
		state = push(app, state, {
			type: "activity",
			id: "activity-todos",
			label: "Updated todos",
			detail: "(0/1)",
			tone: "running",
			at: 1000,
		});
		state = push(app, state, { type: "assistant_start", id: "a1", at: 2000 });
		state = push(app, state, { type: "assistant_text", id: "a1", delta: "middle" });
		state = push(app, state, { type: "tool_call", id: "todo1", name: "todo", args: {} });
		state = push(app, state, {
			type: "tool_result",
			id: "todo1",
			ok: true,
			output: "",
			details: { phases: [{ name: "P", tasks: [{ content: "do", status: "pending" }] }] },
		});
		{
			const lines = transcript(app);
			const todos = lines.filter((line) => line.text.includes("Updated todos"));
			assert.equal(todos.length, 1, render(lines));
			assert.equal(todos[0]?.kind, "tool", render(lines));
		}

		let taskState = initialState();
		taskState = push(app, taskState, { type: "user_message", id: "u2", text: "spawn" });
		taskState = push(app, taskState, { type: "tool_call", id: "task1", name: "task", args: { agent: "Scout" } });
		taskState = push(app, taskState, { type: "tool_result", id: "task1", ok: true, output: "Spawned agent" });
		assert.ok(transcript(app).some((line) => line.text.includes("● Task")));
		taskState = push(app, taskState, {
			type: "activity",
			id: "activity-agents",
			label: "Task Scout",
			detail: "(running 1s)",
			tone: "running",
			at: 3000,
		});
		taskState = push(app, taskState, { type: "assistant_start", id: "a2", at: 4000 });
		taskState = push(app, taskState, { type: "assistant_text", id: "a2", delta: "done" });
		{
			const lines = transcript(app);
			assert.ok(!lines.some((line) => line.text.includes("Spawned agent")), render(lines));
			const tasks = lines.filter((line) => line.text.includes("Task Scout"));
			assert.equal(tasks.length, 1, render(lines));
			assert.equal(tasks[0]?.kind, "activity", render(lines));
			assert.ok(lines.some((line) => line.text === "● done"), render(lines));
		}
	} finally {
		app.destroy();
		await dispose();
	}
});
