import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@opentui/core/testing";
import { App } from "../app.ts";
import { DEFAULT_THEME, loadThemes } from "../../themes/index.ts";
import type { Block, UiState } from "../../state/types.ts";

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

const PUNCTUATION_ONLY = /^[.,:;!?…)\]}»"'`]+$/;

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

test("App: trailing dot never renders as its own line", async () => {
	// Полная строка с маркером «● » — 80 клеток. При ширине терминала 87
	// лимит переноса равен 79, т.е. точка оказывается ровно за границей.
	const assistantText =
		"When the assistant talks about the game it always writes ... или сам RDR2.exe.";
	const { renderer, flush, captureCharFrame, dispose } = await createTestRenderer({ width: 87, height: 30 });
	const theme = loadThemes().get(DEFAULT_THEME);
	const app = new App(renderer, theme, { version: "test", cwd: "/tmp" }, HANDLERS as never);
	try {
		app.setState(state([{ kind: "assistant", id: "a1", text: assistantText, startedAt: 0 }]));
		await flush();
		const screen = captureCharFrame()
			.split("\n")
			.map((line) => line.trimEnd());

		assert.ok(
			screen.some((line) => line.includes("RDR2.exe.")),
			`RDR2.exe. должен быть на одной строке:\n${screen.join("\n")}`,
		);
		assert.ok(
			!screen.some((line) => PUNCTUATION_ONLY.test(line.trim())),
			`на экране есть строка только из пунктуации:\n${screen.join("\n")}`,
		);
		assert.ok(
			!screen.some((line) => line.trim() === "RDR2.exe"),
			`слово без точки не должно висеть отдельно:\n${screen.join("\n")}`,
		);
	} finally {
		app.destroy();
		await dispose();
	}
});
