/**
 * Микробенчмарк кадра App на длинной истории + проверка плавности стрима.
 * Запуск: node --experimental-strip-types scripts/bench-render.ts
 */
import { createTestRenderer } from "@opentui/core/testing";
import { App } from "../src/ui/app.ts";
import { applyEvent, initialState } from "../src/state/reducer.ts";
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

function makeBlocks(count = BLOCKS): Block[] {
	const blocks: Block[] = [];
	for (let index = 0; index < count; index += 1) {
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

const handlers = {
	onSubmit: () => undefined,
	onAbort: () => undefined,
	onQuit: () => undefined,
	onToggleThinking: () => undefined,
	onToggleTool: () => undefined,
	onToggleTurnGroup: () => undefined,
	onToggleThinkingVisibility: () => undefined,
	onToggleAll: () => undefined,
	onCycleMode: () => undefined,
	onModeClick: () => undefined,
	onToggleDock: () => undefined,
	onKillJob: () => undefined,
	onNewOutput: () => undefined,
	onSelectionFinished: () => undefined,
};

function makeState(blocks: Block[]): UiState {
	return {
		...initialState(),
		blocks,
		session: { model: "demo/model", contextUsed: 100_000, contextWindow: 200_000 },
		defaultToolsExpanded: EXPANDED,
		defaultThinkingExpanded: EXPANDED,
	};
}

const setup = await createTestRenderer({ width: WIDTH, height: HEIGHT, targetFps: 1000 });
let app = new App(setup.renderer, THEME, { version: "bench", cwd: process.cwd() }, handlers as never);

let state: UiState = makeState(makeBlocks());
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

const lastAssistant = state.blocks.length - 1;
await measure("text_delta", 40, (index) => {
	const blocks = [...state.blocks];
	const block = blocks[lastAssistant]!;
	if (block.kind === "assistant") blocks[lastAssistant] = { ...block, text: `${block.text}${index % 2 ? "x" : "y"}` };
	state = { ...state, blocks };
	app.setState(state);
});

await measure("thinking_delta", 40, (index) => {
	const blocks = [...state.blocks];
	const block = blocks[1]!;
	if (block.kind === "thinking") blocks[1] = { ...block, text: `${block.text}x`, startedAt: 1 };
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
	app.pageScroll(index % 2 === 0 ? "up" : "down", { lines: 3 });
});

app.destroy();
await setup.dispose();

// ── Активный стрим на 150-блоковой сессии (тик 16ms) ───────────────────────
const streamSetup = await createTestRenderer({ width: WIDTH, height: HEIGHT, targetFps: 60, maxFps: 60 });
const streamApp = new App(streamSetup.renderer, THEME, { version: "bench", cwd: process.cwd() }, handlers as never);
const activeBlocks = makeBlocks(150);
const initialStreamMarkdown = [
	"## Streaming answer",
	"",
	"First completed paragraph with **bold** and `code` that is already frozen.",
	"Second line of the frozen paragraph stays untouched.",
	"",
	"Second paragraph stays cached while the last paragraph grows.",
	"Its second line is also already committed to the cache.",
	"",
	"Third paragraph with a list:",
	"- first item",
	"- second item",
	"",
	"Fourth paragraph with `inline code` and **emphasis**.",
	"Another line keeps the active block above fifteen screen rows.",
	"",
	"Fifth completed paragraph before the live tail.",
	"",
	"Streaming tail:",
].join("\n");
activeBlocks.push({ kind: "assistant", id: "active-stream", text: initialStreamMarkdown, startedAt: 1 });
let streamState: UiState = makeState(activeBlocks);
streamApp.setState(streamState);
await streamSetup.renderOnce();

const tickSyncMs: number[] = [];
const tickRenderMs: number[] = [];
for (let tick = 0; tick < 60; tick += 1) {
	const blocks = [...streamState.blocks];
	const active = blocks[blocks.length - 1]!;
	if (active.kind === "assistant") {
		blocks[blocks.length - 1] = { ...active, text: `${active.text}chunk${tick} ` };
	}
	streamState = { ...streamState, blocks };
	const syncStart = performance.now();
	streamApp.setState(streamState);
	tickSyncMs.push(performance.now() - syncStart);
	const renderStart = performance.now();
	await streamSetup.renderOnce();
	tickRenderMs.push(performance.now() - renderStart);
}
const avg = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const max = (values: number[]) => Math.max(...values);
const tickAvg = avg(tickSyncMs);
const tickMax = max(tickSyncMs);
const renderAvg = avg(tickRenderMs);
const renderMax = max(tickRenderMs);
console.log(`active_stream_16ms_tick (150 blocks): setState avg=${tickAvg.toFixed(2)}ms max=${tickMax.toFixed(2)}ms; render avg=${renderAvg.toFixed(2)}ms max=${renderMax.toFixed(2)}ms`);
if (tickMax >= 5) throw new Error(`16ms tick blocked event loop ${tickMax.toFixed(2)}ms >= 5ms`);

// ── Gen Bar: 1000ms анимации = >= 18 уникальных визуальных кадров ───────────
type SpanLine = { spans: Array<{ text: string; fg?: { buffer?: ArrayLike<number> }; attributes?: number }> };
function generationVisualSignature(): string {
	const spans = streamSetup.captureSpans() as never as { lines: SpanLine[] };
	const row = spans.lines.find((line) => line.spans.map((span) => span.text).join("").includes("esc to cancel"));
	if (!row) return "";
	return row.spans
		.map((span) => {
			const fg = span.fg?.buffer ? Array.from(span.fg.buffer).join(",") : "";
			return `${span.text}|${fg}|${span.attributes ?? 0}`;
		})
		.join(";");
}

const uniqueVisuals = new Set<string>();
let frameCount = 0;
const onFrame = (): void => {
	const signature = generationVisualSignature();
	if (!signature) return;
	frameCount += 1;
	uniqueVisuals.add(signature);
};
streamSetup.renderer.on("frame", onFrame);
streamApp.setGeneration({ action: "Thinking", startedAt: Date.now(), tokens: 1234 });
await new Promise((resolve) => setTimeout(resolve, 1000));
streamSetup.renderer.off("frame", onFrame);
console.log(`gen_bar_1000ms: ${uniqueVisuals.size} unique visual states (${frameCount} rendered frames)`);
if (frameCount < 18) throw new Error(`Gen Bar дал ${frameCount} < 18 отрисованных кадров за 1000ms`);
if (uniqueVisuals.size < 8) throw new Error(`Gen Bar дал ${uniqueVisuals.size} < 8 уникальных состояний спиннера за 1000ms`);

streamApp.destroy();
await streamSetup.dispose();
