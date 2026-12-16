import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@opentui/core/testing";
import { App } from "../app.ts";
import { applyEvent, initialState } from "../../state/reducer.ts";
import { estimateStreamTokens } from "../generation-status.ts";
import { DEFAULT_THEME, loadThemes } from "../../themes/index.ts";
import type { Block, UiState } from "../../state/types.ts";
import type { ViewLine } from "../transcript.ts";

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
	onToggleDock() {},
	onKillJob() {},
	onNewOutput() {},
	onSelectionFinished() {},
};

type Internals = {
	lineViews: ViewLine[];
	blockRenders: { box: unknown; text: { content: string }; lines: ViewLine[]; count: number }[];
	generation?: { tokens: number; action: string };
	generationText: { content: string };
};

const HISTORY_BLOCKS = 140;
const STREAM_CHUNKS = 100;
const CHUNK_INTERVAL_MS = 20;
const THINKING_CHUNKS = 50;

function longText(prefix: string, lines: number): string {
	return Array.from({ length: lines }, (_, index) => `${prefix} line ${index} with enough words to wrap across the terminal`).join("\n");
}

function buildHistory(): Block[] {
	const blocks: Block[] = [];
	for (let index = 0; index < HISTORY_BLOCKS; index += 1) {
		const id = `b${index}`;
		switch (index % 4) {
			case 0:
				blocks.push({ kind: "user", id, text: `request ${index}` });
				break;
			case 1:
				blocks.push({
					kind: "thinking",
					id,
					text: longText(`thought ${index}`, 20),
					startedAt: 1,
					endedAt: 2,
					expanded: true,
				});
				break;
			case 2:
				blocks.push({
					kind: "assistant",
					id,
					text: longText(`answer ${index}`, 16),
					startedAt: 1,
					endedAt: 2,
				});
				break;
			default:
				blocks.push({
					kind: "tool",
					id,
					name: "bash",
					args: { command: `echo ${index}` },
					status: "ok",
					output: longText(`output ${index}`, 12),
					expanded: true,
				});
		}
	}
	return blocks;
}

function thinkingHeaderTokens(line: ViewLine | undefined): number {
	const match = /· (\d+) tokens ·/.exec(line?.text ?? "");
	return match ? Number(match[1]) : Number.NaN;
}

test(
	"App stream perf: 100+ блоков, 100 чанков по 20ms без фризов и рассинхрона Gen Bar",
	{ timeout: 15_000 },
	async () => {
		const { renderer, dispose } = await createTestRenderer({ width: 120, height: 40 });
		const theme = loadThemes().get(DEFAULT_THEME);
		const app = new App(renderer, theme, { version: "test", cwd: "/tmp" }, HANDLERS as never);
		const internals = app as never as Internals;
		try {
			const history = buildHistory();
			// Активный Thinking-блок в конце ленты, раскрытый: стрим добавляет
			// визуальные строки, но не должен пересобирать предыдущие 140 блоков.
			history.push({ kind: "thinking", id: "active-th", text: "", startedAt: Date.now(), expanded: true });
			let state: UiState = {
				...initialState(),
				blocks: history,
				defaultThinkingExpanded: true,
				defaultToolsExpanded: true,
			};
			app.setState(state);
			assert.ok(internals.lineViews.length > 1500, "длинная сессия должна идти через виртуализацию");
			const stableHistoryBox = internals.blockRenders[0]!.box;
			const thinkingBox = internals.blockRenders.at(-1)!.box;
			assert.ok(internals.blockRenders.at(-1)!.lines.length > 0);

			const startedAt = Date.now();
			let generationTokens = 0;
			app.setGeneration({ action: "Thinking", startedAt, tokens: 0 });

			const updateTimes: number[] = [];
			const gaps: number[] = [];
			let maxThinkingLagMs = 0;
			let maxTokenDelta = 0;
			let lastChunkAt = 0;

			// Здесь намеренно реальные 20ms-таймеры: тест измеряет именно
			// поведение event loop под потоком чанков, fake timers это не покажут.
			const { promise, resolve, reject } = Promise.withResolvers<void>();
			let chunk = 0;
			const next = () => {
				try {
					const now = performance.now();
					if (lastChunkAt > 0) gaps.push(now - lastChunkAt);
					lastChunkAt = now;
					const emittedAt = now;
					const updateStart = performance.now();

					if (chunk === THINKING_CHUNKS) {
						// Thinking закончился, начинаем текстовый ответ: как в main.ts,
						// события обрабатываются по одному (append без full rebuild).
						state = applyEvent(state, { type: "thinking_end", id: "active-th", at: Date.now() });
						app.setState(state);
						state = applyEvent(state, { type: "assistant_start", id: "active-tx", at: Date.now() });
						app.setState(state);
					}

					if (chunk < THINKING_CHUNKS) {
						const delta = `reasoning chunk ${chunk}: token accounting stays in sync. `;
						state = applyEvent(state, { type: "thinking_delta", id: "active-th", delta, at: Date.now() });
						generationTokens += estimateStreamTokens(delta);
						app.setState(state);
						app.setGeneration({ action: "Thinking", startedAt, tokens: generationTokens });

						const header = internals.lineViews.find(
							(line) => line.blockId === "active-th" && line.kind === "thinking" && line.click?.kind === "thinking",
						);
						const headerTokens = thinkingHeaderTokens(header);
						const genTokens = internals.generation?.tokens ?? Number.NaN;
						const activeBlock = state.blocks.find((block) => block.id === "active-th");
						const expectedHeaderTokens =
							activeBlock?.kind === "thinking" ? Math.round(activeBlock.text.length / 4) : Number.NaN;
						maxTokenDelta = Math.max(maxTokenDelta, Math.abs(headerTokens - genTokens));
						if (headerTokens === expectedHeaderTokens && genTokens === generationTokens) {
							maxThinkingLagMs = Math.max(maxThinkingLagMs, performance.now() - emittedAt);
						} else {
							maxThinkingLagMs = Number.POSITIVE_INFINITY;
						}
					} else {
						const delta = `answer chunk ${chunk}: text streams into the active tail block. `;
						state = applyEvent(state, { type: "assistant_text", id: "active-tx", delta });
						generationTokens += estimateStreamTokens(delta);
						app.setState(state);
						app.setGeneration({ action: "Generating", startedAt, tokens: generationTokens });
						const tailTokens = internals.blockRenders.at(-1)?.lines.map((line) => line.text).join(" ") ?? "";
						assert.ok(
							tailTokens.replace(/\s+/g, " ").includes(`answer chunk ${chunk}`),
							`chunk ${chunk}: текст активного блока не обновлён: ${tailTokens.slice(0, 160)}`,
						);
					}

					updateTimes.push(performance.now() - updateStart);
					// Старые блоки и активный Thinking-узел не пересоздаются.
					assert.equal(internals.blockRenders[0]!.box, stableHistoryBox, "история не пересоздана");
					assert.equal(internals.blockRenders[HISTORY_BLOCKS]!.box, thinkingBox, "Thinking-узел обновляется in-place");

					chunk += 1;
					if (chunk >= STREAM_CHUNKS) {
						resolve();
						return;
					}
					setTimeout(next, CHUNK_INTERVAL_MS);
				} catch (error) {
					reject(error);
				}
			};
			setTimeout(next, 0);
			await promise;

			const maxUpdateMs = Math.max(...updateTimes);
			const maxGapMs = Math.max(...gaps);
			assert.ok(maxUpdateMs < 10, `инкрементальное обновление ${maxUpdateMs.toFixed(2)}ms >= 10ms`);
			assert.ok(maxGapMs < 100, `event loop заблокирован: пауза между чанками ${maxGapMs.toFixed(2)}ms`);
			// Thinking-заголовок считается из длины текста, Gen Bar — сумма
			// оценок по дельтам; допускаем только погрешность округления.
			assert.ok(maxTokenDelta <= 10, `счётчик токенов Thinking и Gen Bar расходится на ${maxTokenDelta}`);
			assert.ok(maxThinkingLagMs <= 100, `отставание Thinking от Gen Bar ${maxThinkingLagMs.toFixed(2)}ms > 100ms`);
		} finally {
			app.destroy();
			await dispose();
		}
	},
);
