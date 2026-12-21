import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@opentui/core/testing";
import { App } from "../app.ts";
import { initialState, toggleTurnGroups } from "../../state/reducer.ts";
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

function historyState(): UiState {
	const blocks: Block[] = [];
	for (let turn = 0; turn < 100; turn += 1) {
		blocks.push({ kind: "user", id: `prompt-${turn}`, text: `Prompt ${turn}` });
		blocks.push({
			kind: "turnGroup",
			id: `group-${turn}`,
			expanded: false,
			steps: Array.from({ length: 20 }, (_, step) => ({
				kind: "tool" as const,
				id: `tool-${turn}-${step}`,
				name: "bash",
				args: { command: `echo ${turn}-${step}` },
				status: "ok" as const,
				output: "",
				expanded: false,
			})),
		});
	}
	blocks.push({ kind: "assistant", id: "final", text: "FINAL-MARKER", startedAt: 1, endedAt: 2 });
	return { ...initialState(), blocks };
}

test("App: Ctrl+H сохраняет видимый якорь при переходе all ↔ windowed", { timeout: 15_000 }, async () => {
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 100, height: 36 });
	const app = new App(renderer, loadThemes().get(DEFAULT_THEME), { version: "test", cwd: "/tmp" }, HANDLERS as never);
	try {
		const collapsed = historyState();
		app.setState(collapsed);
		await renderOnce();
		await renderOnce();
		app.scrollToBlock("prompt-50");
		await renderOnce();
		await renderOnce();
		const before = captureCharFrame();
		const anchorLine = before.split("\n").find((line) => line.includes("Prompt "))?.trim();
		assert.ok(anchorLine, "верхняя видимая строка с промптом найдена до Ctrl+H");

		const expanded = toggleTurnGroups(collapsed);
		app.setState(expanded);
		await renderOnce();
		await renderOnce();
		assert.ok(captureCharFrame().includes(anchorLine), "раскрытие всех групп не сбрасывает вид на середину/пустоту");

		const recollapsed = toggleTurnGroups(expanded);
		app.setState(recollapsed);
		await renderOnce();
		await renderOnce();
		assert.ok(captureCharFrame().includes(anchorLine), "сворачивание возвращает ту же позицию");
	} finally {
		app.destroy();
		await dispose();
	}
});

test("App: Ctrl+H внизу ленты остаётся внизу на windowed истории", { timeout: 15_000 }, async () => {
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 100, height: 36 });
	const app = new App(renderer, loadThemes().get(DEFAULT_THEME), { version: "test", cwd: "/tmp" }, HANDLERS as never);
	try {
		const collapsed = historyState();
		app.setState(collapsed);
		app.scrollToEnd();
		await renderOnce();
		await renderOnce();
		assert.ok(captureCharFrame().includes("FINAL-MARKER"), "низ ленты виден после загрузки");

		const expanded = toggleTurnGroups(collapsed);
		app.setState(expanded);
		app.scrollToEnd();
		await renderOnce();
		await renderOnce();
		assert.ok(captureCharFrame().includes("FINAL-MARKER"), "раскрытие внизу не показывает пустой экран");

		const recollapsed = toggleTurnGroups(expanded);
		app.setState(recollapsed);
		app.scrollToEnd();
		await renderOnce();
		await renderOnce();
		assert.ok(captureCharFrame().includes("FINAL-MARKER"), "сворачивание внизу остаётся внизу");
	} finally {
		app.destroy();
		await dispose();
	}
});

test("App: сворачивание раскрытой серии из середины держит её заголовок вверху", { timeout: 15_000 }, async () => {
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 100, height: 36 });
	const app = new App(renderer, loadThemes().get(DEFAULT_THEME), { version: "test", cwd: "/tmp" }, HANDLERS as never);
	try {
		const collapsed = historyState();
		const expanded = toggleTurnGroups(collapsed);
		app.setState(expanded);
		await renderOnce();
		await renderOnce();
		app.scrollToBlock("group-50");
		await renderOnce();
		await renderOnce();
		app.pageScroll("down", { lines: 15 });
		await renderOnce();
		await renderOnce();
		app.setState(toggleTurnGroups(expanded));
		await renderOnce();
		await renderOnce();
		const first = captureCharFrame()
			.split("\n")
			.map((line) => line.trim())
			.find(Boolean);
		assert.match(first ?? "", /^✻ ran 20 commands .*▸ expand/);
	} finally {
		app.destroy();
		await dispose();
	}
});

test("App: скрытые пустые блоки в конце не оставляют место над композером", { timeout: 15_000 }, async () => {
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 100, height: 20 });
	const app = new App(renderer, loadThemes().get(DEFAULT_THEME), { version: "test", cwd: "/tmp" }, HANDLERS as never);
	try {
		const blocks: Block[] = [
			{ kind: "user", id: "u1", text: "hi" },
			{ kind: "tool", id: "t1", name: "todo", args: {}, status: "ok", output: "", expanded: false },
			{
				kind: "assistant",
				id: "a1",
				text: "Answer",
				startedAt: 1,
				endedAt: 2,
				metrics: { mode: "build", model: "m", durationMs: 1000, outputTokens: 2, contextUsed: 10, contextLimit: 100 },
			},
			{ kind: "metrics", id: "m1", mode: "build", model: "m", durationMs: 1000, outputTokens: 2, contextUsed: 10, contextLimit: 100 },
			{ kind: "activity", id: "activity-todos", label: "Updated todos", detail: "(1/1)", tone: "success" },
		];
		app.setState({ ...initialState(), blocks });
		await renderOnce();
		await renderOnce();
		const lines = captureCharFrame().split("\n");
		const footer = lines.findIndex((line) => line.includes("shigma code · m"));
		const rule = lines.findIndex((line, index) => index > footer && line.trim().startsWith("────"));
		assert.ok(footer >= 0 && rule > footer);
		assert.equal(rule - footer, 1, "между футером и композером нет пустых строк");
	} finally {
		app.destroy();
		await dispose();
	}
});
