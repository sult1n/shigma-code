import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@opentui/core/testing";
import { App } from "../app.ts";
import { applyEvent, initialState } from "../../state/reducer.ts";
import { DEFAULT_THEME, loadThemes } from "../../themes/index.ts";
import type { UiState } from "../../state/types.ts";

const HANDLERS = {
	onSubmit() {},
	onAbort() {},
	onQuit() {},
	onToggleThinking() {},
	onToggleTool() {},
	onToggleThinkingVisibility() {},
	onToggleAll() {},
	onCycleMode() {},
	onModeClick() {},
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
	const app = new App(
		renderer,
		theme,
		{ version: "test", cwd: "/tmp" },
		HANDLERS as never,
	);
	return { app, dispose };
}

function baseState(): UiState {
	let state = initialState();
	state = applyEvent(state, { type: "user_message", id: "u1", text: "hello" });
	state = applyEvent(state, { type: "assistant_start", id: "a1", at: 1 });
	state = applyEvent(state, { type: "assistant_text", id: "a1", delta: "first answer" });
	state = applyEvent(state, { type: "assistant_start", id: "a2", at: 2 });
	state = applyEvent(state, { type: "assistant_text", id: "a2", delta: "second answer" });
	return state;
}

test("App.setState: дельта не пересоздаёт строки неизменённых блоков", async () => {
	const { app, dispose } = await makeApp();
	try {
		let state = baseState();
		app.setState(state);
		const stableBox = (app as never as { lineNodes: { box: unknown }[] }).lineNodes[0]!.box;
		const stableLines = (app as never as { lineNodes: unknown[] }).lineNodes.length;
		const lastBox = (app as never as { lineNodes: { box: unknown }[] }).lineNodes.at(-1)!.box;

		// Меняется только последний блок: старые строки должны остаться теми же
		// OpenTUI-узлами, иначе на длинном стриме heap улетает в OOM.
		state = applyEvent(state, { type: "assistant_text", id: "a2", delta: " + more" });
		app.setState(state);

		const nodes = (app as never as { lineNodes: { box: unknown }[] }).lineNodes;
		assert.equal(nodes[0]!.box, stableBox);
		assert.equal(nodes.at(-1)!.box, lastBox, "изменённая последняя строка обновлена in-place");
		assert.ok(nodes.length >= stableLines);
		const views = (app as never as { lineViews: { text: string }[] }).lineViews;
		assert.ok(views.some((line) => line.text.includes("second answer + more")));
	} finally {
		app.destroy();
		await dispose();
	}
});

test("App.setState: дельта среднего блока не трогает хвост истории", async () => {
	const { app, dispose } = await makeApp();
	try {
		let state = applyEvent(initialState(), { type: "user_message", id: "u1", text: "hello" });
		state = applyEvent(state, { type: "thinking_start", id: "th1", at: 1 });
		state = applyEvent(state, { type: "thinking_delta", id: "th1", delta: "middle thought", at: 1 });
		state = applyEvent(state, { type: "assistant_start", id: "a1", at: 2 });
		state = applyEvent(state, { type: "assistant_text", id: "a1", delta: "tail answer" });
		app.setState(state);
		const nodesBefore = (app as never as { lineNodes: { box: unknown }[] }).lineNodes;
		const tailBox = nodesBefore.at(-1)!.box;
		const tailCount = nodesBefore.length;

		// Меняется только thinking в середине: хвостовые renderables должны
		// остаться теми же (старый tail-render пересоздавал весь хвост).
		state = applyEvent(state, { type: "thinking_delta", id: "th1", delta: " + update", at: 2 });
		app.setState(state);
		const nodesAfter = (app as never as { lineNodes: { box: unknown }[] }).lineNodes;
		assert.equal(nodesAfter.at(-1)!.box, tailBox);
		assert.equal(nodesAfter.length, tailCount);
	} finally {
		app.destroy();
		await dispose();
	}
});

test("App.setState: смена session обновляет шапку, но не пересобирает ленту", async () => {
	const { app, dispose } = await makeApp();
	try {
		const state = baseState();
		app.setState(state);
		const stableBox = (app as never as { lineNodes: { box: unknown }[] }).lineNodes[0]!.box;
		app.setState({ ...state, session: { model: "demo/model", thinkingLevel: "high", cwd: "/tmp" } });
		const nodes = (app as never as { lineNodes: { box: unknown }[] }).lineNodes;
		assert.equal(nodes[0]!.box, stableBox);
	} finally {
		app.destroy();
		await dispose();
	}
});

test("App.setState: большая раскрытая история виртуализируется по блокам", async () => {
	const { app, dispose } = await makeApp();
	try {
		const long = Array.from({ length: 24 }, (_, index) => `thinking line ${index}`).join("\n");
		const blocks = Array.from({ length: 100 }, (_, index) => ({
			kind: "thinking" as const,
			id: `th${index}`,
			text: long,
			startedAt: 1,
			endedAt: 2,
			expanded: true,
		}));
		app.setState({
			...baseState(),
			blocks,
			defaultThinkingExpanded: true,
			dockExpanded: false,
		});
		const internals = app as never as {
			blockRenders: unknown[];
			content: { getChildren(): unknown[] };
			lineNodes: unknown[];
		};
		assert.equal(internals.blockRenders.length, 100);
		assert.ok(internals.lineNodes.length > 2000);
		assert.ok(
			internals.content.getChildren().length < internals.blockRenders.length,
			"offscreen blocks must not stay mounted in the Yoga scene",
		);
	} finally {
		app.destroy();
		await dispose();
	}
});
