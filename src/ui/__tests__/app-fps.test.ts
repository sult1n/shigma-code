import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@opentui/core/testing";
import { App } from "../app.ts";
import { SPINNER_FRAMES, estimateStreamTokens } from "../generation-status.ts";
import { applyEvent, initialState } from "../../state/reducer.ts";
import { DEFAULT_THEME, loadThemes } from "../../themes/index.ts";
import type { UiState } from "../../state/types.ts";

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

const FRAME_INTERVAL_MS = 40;

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

test(
	"App real FPS: Gen Bar ~20 FPS с gradient shimmer, стрим Thinking/текста без секундной задержки",
	{ timeout: 15_000 },
	async () => {
		const { renderer, renderOnce, captureCharFrame, captureSpans, dispose } = await createTestRenderer({
			width: 120,
			height: 40,
			targetFps: 60,
			maxFps: 60,
		});
		const app = new App(renderer, loadThemes().get(DEFAULT_THEME), { version: "test", cwd: "/tmp" }, HANDLERS as never);
		const startedAt = Date.now();
		let state: UiState = {
			...initialState(),
			blocks: [
				{ kind: "user", id: "u0", text: "stream" },
				{ kind: "thinking", id: "th0", text: "", startedAt, expanded: true },
			],
			defaultThinkingExpanded: true,
		};
		type SpanLine = { spans: Array<{ text: string; fg?: { buffer?: ArrayLike<number> }; attributes?: number }> };
		const generationVisualSignature = (): string => {
			const spans = captureSpans() as never as { lines: SpanLine[] };
			const row = spans.lines.find((line) => line.spans.map((span) => span.text).join("").includes("esc to cancel"));
			if (!row) return "";
			return row.spans
				.map((span) => {
					const fg = span.fg?.buffer ? Array.from(span.fg.buffer).join(",") : "";
					return `${span.text}|${fg}|${span.attributes ?? 0}`;
				})
				.join(";");
		};
		const frameLog: Array<{ at: number; line: string; visual: string; spinner?: string }> = [];
		const sentChunks: Array<{ marker: string; sentAt: number }> = [];
		let maxStreamLagMs = 0;
		let observedChunks = 0;
		const onFrame = (): void => {
			const now = performance.now();
			const raw = captureCharFrame();
			const lines = raw.split("\n").map((line) => line.trimEnd());
			const generation = lines.find((line) => line.includes("esc to cancel")) ?? "";
			if (generation) {
				const first = Array.from(generation.trimStart())[0];
				const spinner = first && (SPINNER_FRAMES as readonly string[]).includes(first) ? first : undefined;
				frameLog.push({ at: now, line: generation, visual: generationVisualSignature(), ...(spinner ? { spinner } : {}) });
			}
			const compact = raw.replace(/\s+/g, "");
			for (let index = sentChunks.length - 1; index >= 0; index -= 1) {
				const chunk = sentChunks[index]!;
				if (!compact.includes(chunk.marker)) continue;
				observedChunks += 1;
				maxStreamLagMs = Math.max(maxStreamLagMs, now - chunk.sentAt);
				sentChunks.splice(index, 1);
			}
		};
		try {
			app.setState(state);
			app.setGeneration({ action: "Thinking", startedAt, tokens: 0 });
			await renderOnce();
			renderer.on("frame", onFrame);

			let generationTokens = 0;
			const totalChunks = 25;
			const measurementStart = performance.now();
			const started = new Promise<void>((resolve) => {
				for (let chunk = 0; chunk < totalChunks; chunk += 1) {
					setTimeout(() => {
						if (chunk === 12) {
							state = applyEvent(state, { type: "thinking_end", id: "th0", at: Date.now() });
							app.setState(state);
							state = applyEvent(state, { type: "assistant_start", id: "tx0", at: Date.now() });
							app.setState(state);
						}
						const marker = `M${String(chunk).padStart(2, "0")}Z`;
						if (chunk < 12) {
							const delta = `${marker} `;
							state = applyEvent(state, { type: "thinking_delta", id: "th0", delta, at: Date.now() });
							generationTokens += estimateStreamTokens(delta);
							app.setGeneration({ action: "Thinking", startedAt, tokens: generationTokens });
						} else {
							const delta = `${marker} `;
							state = applyEvent(state, { type: "assistant_text", id: "tx0", delta });
							generationTokens += estimateStreamTokens(delta);
							app.setGeneration({ action: "Generating", startedAt, tokens: generationTokens });
						}
						app.setState(state);
						sentChunks.push({ marker, sentAt: performance.now() });
						if (chunk === totalChunks - 1) resolve();
					}, chunk * FRAME_INTERVAL_MS);
				}
			});

			await started;
			await sleep(180);
			const measurementEnd = measurementStart + 1000;
			const framesDuringSecond = frameLog.filter((frame) => frame.at >= measurementStart && frame.at <= measurementEnd);
			const uniqueLines = new Set(framesDuringSecond.map((frame) => frame.line));
			const uniqueVisual = new Set(framesDuringSecond.map((frame) => frame.visual).filter(Boolean));
			const spinnerChars = new Set(framesDuringSecond.map((frame) => frame.spinner).filter(Boolean));
			// За окно 1s: спиннер + shimmer должны дать >= 18 уникальных
			// визуальных кадров (при 50ms тике ожидается ~20).
			assert.ok(framesDuringSecond.length >= 18, `ожидалось >= 18 кадров Gen Bar за 1s, увидели ${framesDuringSecond.length}`);
			assert.ok(
				uniqueVisual.size >= 18,
				`ожидалось >= 18 уникальных визуальных состояний Gen Bar за 1s, увидели ${uniqueVisual.size}`,
			);
			assert.ok(
				uniqueLines.size >= 8,
				`ожидалось >= 8 уникальных текстовых состояний Gen Bar за 1s, увидели ${uniqueLines.size}: ${[...uniqueLines].join(" | ")}`,
			);
			assert.ok(
				spinnerChars.size >= 8,
				`ожидалось >= 8 уникальных кадров спиннера за 1s, увидели ${spinnerChars.size}: ${[...spinnerChars].join("")}`,
			);
			assert.equal(sentChunks.length, 0, `не дошли чанки до экрана: ${sentChunks.map((chunk) => chunk.marker).join(",")}`);
			assert.equal(observedChunks, totalChunks, "каждый стриминговый чанк должен попасть в буфер экрана");
			assert.ok(
				maxStreamLagMs <= 60,
				`задержка стрима ${maxStreamLagMs.toFixed(1)}ms > 60ms (end=${measurementEnd.toFixed(0)})`,
			);
		} finally {
			renderer.off("frame", onFrame);
			app.destroy();
			await dispose();
		}
	},
);
