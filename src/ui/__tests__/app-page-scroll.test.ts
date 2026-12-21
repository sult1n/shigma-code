import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@opentui/core/testing";
import { App } from "../app.ts";
import { initialState } from "../../state/reducer.ts";
import { DEFAULT_THEME, loadThemes } from "../../themes/index.ts";
import type { Block, UiState } from "../../state/types.ts";

const HANDLERS = {
	onSubmit() {},
	onAbort() {},
	onQuit() {},
	onToggleThinking() {},
	onToggleTool() {},
	onToggleTurnGroup() {},
	onToggleThinkingVisibility() {},
	onToggleAll() {},
	onToggleDock() {},
	onKillJob() {},
	onNewOutput() {},
	onSelectionFinished() {},
};

type ScrollInternals = {
	scrollTop: number;
	scrollHeight: number;
	viewport?: { height?: number };
};

function scrollingState(): UiState {
	const blocks: Block[] = [];
	for (let turn = 0; turn < 60; turn += 1) {
		blocks.push({ kind: "user", id: `prompt-${turn}`, text: `Prompt ${turn}` });
		blocks.push({
			kind: "assistant",
			id: `answer-${turn}`,
			text: `Answer ${turn}`,
			startedAt: 1,
			endedAt: 2,
		});
	}
	return { ...initialState(), blocks };
}

test("App.pageScroll: plain — половина страницы, Shift — прежняя полная, границы clamp", { timeout: 15_000 }, async () => {
	const { renderer, renderOnce, dispose } = await createTestRenderer({ width: 100, height: 36 });
	const app = new App(renderer, loadThemes().get(DEFAULT_THEME), { version: "test", cwd: "/tmp" }, HANDLERS as never);
	try {
		app.setState(scrollingState());
		await renderOnce();
		await renderOnce();
		// Тестовый доступ к приватному ScrollBox приложения.
		const internals = app as unknown as { scroll: ScrollInternals };
		const scroll = internals.scroll;
		const resetToStart = async (): Promise<void> => {
			app.scrollToBlock("prompt-30");
			await renderOnce();
			await renderOnce();
		};
		await resetToStart();

		const viewport = scroll.viewport?.height ?? 0;
		assert.ok(viewport > 12, `viewport=${viewport}`);
		const full = Math.max(10, viewport - 1);
		const half = Math.max(1, Math.floor(full / 2));
		const start = scroll.scrollTop;
		assert.ok(start > full, `start=${start}`);
		assert.ok(start + full < scroll.scrollHeight - viewport, "старт не должен упираться в границы");

		// Shift сохраняет прежний полный page-step.
		app.pageScroll("down", { shift: true });
		await renderOnce();
		assert.equal(scroll.scrollTop, start + full);
		app.pageScroll("up", { shift: true });
		await renderOnce();
		assert.equal(scroll.scrollTop, start);

		// Plain листает ровно половину того же шага.
		await resetToStart();
		assert.equal(scroll.scrollTop, start);
		assert.equal(scroll.viewport?.height, viewport);
		app.pageScroll("down");
		await renderOnce();
		assert.equal(scroll.scrollTop, start + half);
		app.pageScroll("up");
		await renderOnce();
		assert.equal(scroll.scrollTop, start);

		// Верхняя граница: и plain, и Shift упираются в 0.
		app.scrollToBlock("prompt-0");
		await renderOnce();
		await renderOnce();
		assert.equal(scroll.scrollTop, 0);
		app.pageScroll("up");
		await renderOnce();
		assert.equal(scroll.scrollTop, 0);
		app.pageScroll("up", { shift: true });
		await renderOnce();
		assert.equal(scroll.scrollTop, 0);

		// Нижняя граница: ни plain, ни Shift не уходят за конец ленты.
		app.scrollToBlock("answer-59");
		app.scrollToEnd();
		await renderOnce();
		await renderOnce();
		await renderOnce();
		const bottom = scroll.scrollTop;
		assert.ok(bottom > 0, `bottom=${bottom}`);
		app.pageScroll("down");
		await renderOnce();
		assert.equal(scroll.scrollTop, bottom);
		app.pageScroll("down", { shift: true });
		await renderOnce();
		assert.equal(scroll.scrollTop, bottom);
	} finally {
		app.destroy();
		await dispose();
	}
});
