import assert from "node:assert/strict";
import test from "node:test";
import { applyEvent, finishOpenBlocks, initialState, pruneFinishedJobs, settleRunningJobs, syncLatestMetricsContext } from "../src/state/reducer.ts";
import { formatCwd, formatThinkingDuration } from "../src/state/metrics.ts";
import { buildTranscriptLines } from "../src/ui/transcript.ts";
import { BUILTIN_THEMES } from "../src/themes/builtin.ts";
import type { UiState } from "../src/state/types.ts";

const colors = BUILTIN_THEMES["claude-dark"]!.colors;

test("футер хода: полное время хода, tok/s по стримингу, контекст как в инфобаре", () => {
	const state: UiState = {
		...initialState(),
		blocks: [
			{
				kind: "assistant",
				id: "a1",
				text: "Background job completed; context is consistent.",
				startedAt: 0,
				endedAt: 1_000,
				metrics: {
					mode: "build",
					model: "deepseek/deepseek-v4.1-flash-1017-free",
					// ход: 0.9s Thinking + 3s wait + 1.2s Thinking + 1s ответ
					durationMs: 5_000,
					streamMs: 1_900,
					outputTokens: 38,
					contextUsed: 9_200,
					contextLimit: 1_049_000,
				},
			},
		],
	};
	const lines = buildTranscriptLines(state, colors, 200);
	const footer = lines.find((line) => line.text.includes("└"));
	assert.ok(footer, lines.map((line) => line.text).join("\n"));
	assert.match(footer!.text, /· 5\.0s · 20\.0 tok\/s/, footer!.text);
	assert.ok(footer!.text.includes("9.2k / 1049k context"), footer!.text);
	// tok/s не должен считаться по 5s (38/5 = 7.6 tok/s).
	assert.ok(!footer!.text.includes("7.6 tok/s"), footer!.text);
});

test("футер: короткий ход тоже в секундах, без ms", () => {
	const state: UiState = {
		...initialState(),
		blocks: [
			{
				kind: "assistant",
				id: "a1",
				text: "answer",
				startedAt: 0,
				endedAt: 1,
				metrics: {
					mode: "build",
					model: "demo/model",
					durationMs: 240,
					streamMs: 200,
					outputTokens: 2,
					contextUsed: 100,
					contextLimit: 1_000,
				},
			},
		],
	};
	const footer = buildTranscriptLines(state, colors, 160).find((line) => line.text.includes("└"));
	assert.ok(footer, "footer");
	assert.ok(footer!.text.includes("0.2s"), footer!.text);
	assert.ok(!footer!.text.includes("ms"), footer!.text);
});

test("контекст футера подтягивается к get_state, чтобы совпасть с инфобаром", () => {
	const state: UiState = {
		...initialState(),
		blocks: [
			{
				kind: "assistant",
				id: "a1",
				text: "answer",
				startedAt: 0,
				endedAt: 1_000,
				metrics: {
					mode: "build",
					model: "demo/model",
					durationMs: 1_000,
					streamMs: 900,
					outputTokens: 10,
					contextUsed: 9_200,
					contextLimit: 1_049_000,
				},
			},
		],
	};
	const synced = syncLatestMetricsContext(state, 212_000, 1_049_000);
	assert.equal(synced.blocks[0]!.kind === "assistant" ? synced.blocks[0]!.metrics?.contextUsed : undefined, 212_000);
	assert.equal(state.blocks[0]!.kind === "assistant" ? state.blocks[0]!.metrics?.contextUsed : undefined, 9_200, "без мутации");
	const footer = buildTranscriptLines(synced, colors, 200).find((line) => line.text.includes("└"));
	assert.ok(footer, "footer");
	assert.match(footer!.text, /212k \/ 1049k context/, "футер совпадает с инфобаром: " + footer!.text);
});

test("Thinking всегда в секундах: 0.9s / 1.2s / 1m 12s, без ms", () => {
	assert.equal(formatThinkingDuration(900), "0.9s");
	assert.equal(formatThinkingDuration(1_200), "1.2s");
	assert.equal(formatThinkingDuration(1_000), "1.0s");
	assert.equal(formatThinkingDuration(72_000), "1m 12s");
	assert.ok(!formatThinkingDuration(974).includes("ms"));

	const state: UiState = {
		...initialState(),
		blocks: [{ kind: "thinking", id: "t", text: "x", startedAt: 0, endedAt: 900, durationMs: 900, expanded: false }],
	};
	const header = buildTranscriptLines(state, colors, 120).find((line) => line.text.includes("Thinking"));
	assert.ok(header, "thinking header");
	assert.ok(header!.text.includes("0.9s"), header!.text);
	assert.ok(!header!.text.includes("ms"), header!.text);
});

test("инфобар: полный путь (HOME → ~) с усечением середины на узком экране", () => {
	assert.equal(formatCwd("/app", { home: "/home/sandbox" }), "/app");
	assert.equal(formatCwd("/home/sandbox/workdir", { home: "/home/sandbox" }), "~/workdir");
	assert.equal(formatCwd("/home/sandbox/workdir/shigma-code", { home: "/home/sandbox" }), "~/workdir/shigma-code");

	const wide = formatCwd("/home/sandbox/workdir/shigma-code", { home: "/home/sandbox", width: 24 });
	assert.equal(wide, "~/workdir/shigma-code");
	const narrow = formatCwd("/home/sandbox/workdir/shigma-code", { home: "/home/sandbox", width: 16 });
	assert.ok(narrow.length <= 16, narrow);
	assert.ok(narrow.endsWith("shigma-code"), narrow);
	assert.ok(narrow.startsWith("…"), narrow);
});

test("фоновая джоба: terminal update фиксирует время, settle + prune убирают вкладку", () => {
	const startedAt = 1_000;
	let state = applyEvent(initialState(), {
		type: "job_update",
		job: { id: "job-1", command: "timeout 240 ...", status: "running", startedAt, type: "bash", cancellable: true },
	});
	assert.equal(state.jobs.filter((job) => job.status === "running").length, 1);

	state = applyEvent(state, {
		type: "job_update",
		job: {
			id: "job-1",
			command: "timeout 240 ...",
			status: "done",
			startedAt,
			finishedAt: startedAt + 3_000,
			type: "bash",
			cancellable: false,
		},
	});
	assert.equal(state.jobs[0]!.status, "done");
	assert.equal(state.jobs[0]!.finishedAt, startedAt + 3_000, "итоговая длительность зафиксирована");

	// hasPendingAsyncWork === false закрывает даже джобу без terminal update.
	state = applyEvent(initialState(), {
		type: "job_update",
		job: { id: "job-2", command: "timeout 240 ...", status: "running", startedAt, type: "bash", cancellable: true },
	});
	state = settleRunningJobs(state, startedAt + 5_000);
	assert.equal(state.jobs[0]!.status, "done");
	assert.equal(state.jobs[0]!.finishedAt, startedAt + 5_000);

	state = pruneFinishedJobs(state);
	assert.equal(state.jobs.length, 0, "завершённая bg-джоба не остаётся фантомом");
});

test("свёрнутая группа: turn_metrics, контекст и abort обновляют вложенный ответ", () => {
	const nestedAssistant = {
		kind: "assistant" as const,
		id: "a-nested",
		text: "answer",
		startedAt: 0,
		endedAt: 1,
		metrics: {
			mode: "build",
			model: "demo/model",
			durationMs: 1_000,
			streamMs: 900,
			outputTokens: 10,
			contextUsed: 100,
			contextLimit: 1_000,
		},
	};
	let state: UiState = {
		...initialState(),
		blocks: [
			{
				kind: "turnGroup",
				id: "turn:u:steps",
				expanded: true,
				steps: [nestedAssistant, { kind: "thinking", id: "open", text: "x", startedAt: 0, expanded: false }],
			},
		],
	};
	state = applyEvent(state, {
		type: "turn_metrics",
		assistantId: "a-nested",
		agent: "shigma code",
		mode: "build",
		model: "demo/model",
		durationMs: 2_000,
		streamMs: 500,
		outputTokens: 5,
		contextUsed: 212_000,
		contextLimit: 1_049_000,
	});
	const group = state.blocks[0]!;
	assert.equal(group.kind, "turnGroup");
	if (group.kind !== "turnGroup") return;
	const assistant = group.steps[0]!;
	assert.equal(assistant.kind, "assistant");
	if (assistant.kind !== "assistant") return;
	assert.equal(assistant.metrics?.durationMs, 2_000);
	assert.equal(assistant.metrics?.contextUsed, 212_000);

	state = syncLatestMetricsContext(state, 300_000, 1_049_000);
	const synced = state.blocks[0]!.kind === "turnGroup" ? state.blocks[0]!.steps[0] : undefined;
	assert.equal(synced?.kind === "assistant" ? synced.metrics?.contextUsed : undefined, 300_000);

	const finished = finishOpenBlocks(state, 5_000);
	const inner = finished.blocks[0]!.kind === "turnGroup" ? finished.blocks[0]!.steps[1] : undefined;
	assert.equal(inner?.kind === "thinking" ? inner.endedAt : undefined, 5_000);
});
