/**
 * Микробенчмарк кадра App на длинной истории (300 блоков).
 * Запуск: node --experimental-strip-types scripts/bench-render.ts
 */
import { createTestRenderer } from "@opentui/core/testing";
import { App } from "../src/ui/app.ts";
import type { Block, UiState } from "../src/state/types.ts";
import { BUILTIN_THEMES, DEFAULT_THEME } from "../src/themes/builtin.ts";

const THEME = BUILTIN_THEMES[DEFAULT_THEME]!;

const WIDTH = 120;
const HEIGHT = 36;
const BLOCKS = 300;
const EXPANDED = process.env.BENCH_EXPANDED === "1";

const longMarkdown = [
	"## Result",
	"",
	"| Tool | What it does |",
	"| --- | --- |",
	"| `read` | reads a file |",
	"| `bash` | runs a command |",
	"",
	"```sh",
	"npm test -- --watch",
	"```",
	"",
	"The variables apply only to this invocation. ".repeat(4),
].join("\n");

const diff = Array.from({ length: 80 }, (_, index) => {
	if (index % 3 === 0) return `-${100 + index}| old value with some long context`;
	if (index % 3 === 1) return `+${100 + index}| new value with some long context`;
	return ` ${100 + index}| context line`;
}).join("\n");

const thinkingText = Array.from({ length: 34 }, (_, index) => `thinking line ${index} with enough words to wrap once on a narrow terminal`).join("\n");

function makeBlocks(): Block[] {
	const blocks: Block[] = [];
	for (let index = 0; index < BLOCKS; index += 1) {
		const id = `b${index}`;
		switch (index % 5) {
			case 0:
				blocks.push({ kind: "user", id, text: `request ${index} with some meaningful context` });
				break;
			case 1:
				blocks.push({ kind: "thinking", id, text: thinkingText, startedAt: 1, endedAt: 2, expanded: EXPANDED });
				break;
			case 2:
				blocks.push({ kind: "tool", id, name: index % 2 === 0 ? "edit" : "bash", args: {}, status: "ok", output: diff, expanded: EXPANDED });
				break;
			default:
				blocks.push({ kind: "assistant", id, text: `${longMarkdown}\n\nassistant ${index}`, startedAt: 1, endedAt: 2 });
				break;
		}
	}
	return blocks;
}

const setup = await createTestRenderer({ width: WIDTH, height: HEIGHT, targetFps: 1000 });
const app = new App(setup.renderer, THEME, { version: "bench", cwd: process.cwd() }, {
	onSubmit: () => undefined,
	onAbort: () => undefined,
	onQuit: () => undefined,
	onToggleThinking: () => undefined,
	onToggleTool: () => undefined,
	onToggleThinkingVisibility: () => undefined,
	onToggleAll: () => undefined,
	onCycleMode: () => undefined,
	onModeClick: () => undefined,
	onToggleDock: () => undefined,
	onKillJob: () => undefined,
	onNewOutput: () => undefined,
});

const base = makeBlocks();
let state: UiState = {
	blocks: base,
	session: { model: "demo/model", contextUsed: 100_000, contextWindow: 200_000 },
	todos: [],
	subagents: [],
	jobs: [],
	dockExpanded: false,
	defaultToolsExpanded: EXPANDED,
	defaultThinkingExpanded: EXPANDED,
	steering: [],
	followUp: [],
};
app.setState(state);
await setup.renderOnce();

async function measure(label: string, iterations: number, update: (index: number) => void): Promise<void> {
	// warmup
	for (let index = 0; index < 3; index += 1) {
		update(index);
		await setup.renderOnce();
	}
	const started = performance.now();
	for (let index = 0; index < iterations; index += 1) {
		update(index);
		await setup.renderOnce();
	}
	const elapsed = performance.now() - started;
	console.log(`${label}: ${(elapsed / iterations).toFixed(2)} ms/frame (${iterations} frames)`);
}

const lastAssistant = base.length - 1;
await measure("text_delta", 40, (index) => {
	const blocks = [...state.blocks];
	const block = blocks[lastAssistant]!;
	if (block.kind === "assistant") blocks[lastAssistant] = { ...block, text: `${block.text}${index % 2 ? "x" : "y"}` };
	state = { ...state, blocks };
	app.setState(state);
});

await measure("thinking_delta", 40, (index) => {
	const at = 1;
	const blocks = [...state.blocks];
	const index2 = 1;
	const block = blocks[index2]!;
	if (block.kind === "thinking") blocks[index2] = { ...block, text: `${block.text}x`, startedAt: at };
	state = { ...state, blocks };
	app.setState(state);
});

await measure("typing_composer", 40, (index) => {
	app.setInput(`draft ${index}`);
});

await measure("gen_bar_tick", 40, (index) => {
	app.setGeneration({ action: "Thinking", startedAt: 1, tokens: index * 10 });
});

await measure("scroll_page", 20, (index) => {
	app.pageScroll(index % 2 === 0 ? "up" : "down", 3);
});

console.log(`blocks=${base.length} lines=${setup.captureCharFrame().split("\n").length}`);
app.destroy();
await setup.dispose();
