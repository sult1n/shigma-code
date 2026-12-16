import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@opentui/core/testing";
import { App } from "../app.ts";
import { blocksFromHistory } from "../../features/management/services/session-history.ts";
import { initialState } from "../../state/reducer.ts";
import { flattenTurnGroups } from "../../state/turn-groups.ts";
import { DEFAULT_THEME, loadThemes } from "../../themes/index.ts";

const HANDLERS = {
	onSubmit() {},
	onAbort() {},
	onQuit() {},
	onToggleThinking() {},
	onToggleTool() {},
	onToggleTurnGroup() {},
	onToggleThinkingVisibility() {},
	onToggleAll() {},
	onCycleMode() {},
	onModeClick() {},
	onToggleDock() {},
	onKillJob() {},
	onNewOutput() {},
	onSelectionFinished() {},
};

test("App: 155+ сообщений остаются в state.blocks и доступны в ScrollBox", async () => {
	const messages: unknown[] = [];
	const userTexts: string[] = [];
	for (let index = 0; index < 160; index += 1) {
		if (index % 4 === 0) {
			const text = `session turn ${index}`;
			userTexts.push(text);
			messages.push({ role: "user", timestamp: index, content: [{ type: "text", text }] });
		} else if (index % 4 === 1) {
			const callId = `call-${index}`;
			messages.push({
				role: "assistant",
				timestamp: index,
				model: "demo/model",
				content: [{ type: "toolCall", id: callId, name: "bash", arguments: { command: "x" } }],
			});
		} else if (index % 4 === 2) {
			const long = Array.from({ length: 1500 }, (_, line) => `line ${line}`).join("\n");
			messages.push({
				role: "toolResult",
				toolCallId: `call-${index - 1}`,
				toolName: "bash",
				content: [{ type: "text", text: long }],
				details: { diff: long },
			});
		} else {
			messages.push({
				role: "assistant",
				timestamp: index,
				model: "demo/model",
				content: [
					{
						type: "text",
						text: Array.from({ length: 60 }, (_, line) => `answer ${index} line ${line}`).join("\n"),
					},
				],
			});
		}
	}
	const blocks = blocksFromHistory(messages);
	let expandedTools = 0;
	for (const block of blocks) {
		if (block.kind === "tool" && expandedTools < 3) {
			block.expanded = true;
			expandedTools += 1;
		}
	}
	const state = {
		...initialState(),
		blocks,
		collapseLongTurns: false,
		session: { model: "demo/model", contextUsed: 76_800, contextWindow: 128_000 },
	};
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 120, height: 40 });
	const app = new App(renderer, loadThemes().get(DEFAULT_THEME), { version: "test", cwd: "/tmp" }, HANDLERS as never);
	try {
		app.setState(state);
		const internals = app as never as { lineViews: { text: string; blockId?: string }[]; blockRenders: { id: string }[] };
		assert.equal(internals.blockRenders.length, blocks.length, "все блоки истории в ленте");
		assert.ok(internals.lineViews.length > 1500, "большая история виртуализируется, но не обрезается");
		for (const text of userTexts) {
			assert.ok(
				internals.lineViews.some((line) => line.text.includes(text)),
				`user-сообщение потеряно в lineViews: ${text}`,
			);
		}
		const userBlocks = flattenTurnGroups(blocks).filter((block) => block.kind === "user");
		const first = userBlocks[0]!;
		const middle = userBlocks[Math.floor(userBlocks.length / 2)]!;
		const last = userBlocks[userBlocks.length - 1]!;
		for (const block of [first, middle, last]) {
			app.scrollToBlock(block.id);
			await renderOnce();
			const frame = captureCharFrame();
			const text = block.kind === "user" ? block.text : "";
			assert.ok(frame.includes(text), `ScrollBox не показывает user-ход после scrollToBlock: ${text}`);
		}
	} finally {
		app.destroy();
		await dispose();
	}
});
