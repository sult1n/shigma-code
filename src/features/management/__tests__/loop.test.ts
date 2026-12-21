import assert from "node:assert/strict";
import test from "node:test";
import {
	applyLoopSpec,
	beginLoopIteration,
	disableLoop,
	evaluateLoopCondition,
	evaluateLoopLimit,
	finishLoopIteration,
	initialLoopState,
	loopConditionNotice,
	loopIndicator,
	parseDurationMs,
	parseLoopCommand,
	pauseLoop,
	resetLoopCounter,
	resumeLoop,
	splitShellArgs,
	shouldSteerLoopMessage,
	toggleLoopCompact,
	withLoopPrompt,
} from "../services/loop.ts";

test("loop parse: подкоманды off/stop/compact/reset/resume и пустой аргумент", () => {
	assert.deepEqual(parseLoopCommand(""), { kind: "off" });
	assert.deepEqual(parseLoopCommand("  "), { kind: "off" });
	assert.deepEqual(parseLoopCommand("off"), { kind: "off" });
	assert.deepEqual(parseLoopCommand("stop"), { kind: "off" });
	assert.deepEqual(parseLoopCommand("compact"), { kind: "compact" });
	assert.deepEqual(parseLoopCommand("reset"), { kind: "reset" });
	assert.deepEqual(parseLoopCommand("resume"), { kind: "resume" });
	// Слова-подкоманды в составе prompt не перехватываются.
	assert.deepEqual(parseLoopCommand("compact the output"), {
		kind: "start",
		spec: { prompt: "compact the output" },
	});
});

test("loop parse: count, duration и prompt", () => {
	assert.deepEqual(parseLoopCommand("10 fix tests"), {
		kind: "start",
		spec: { count: 10, prompt: "fix tests" },
	});
	assert.deepEqual(parseLoopCommand("10m keep going"), {
		kind: "start",
		spec: { durationMs: 600_000, prompt: "keep going" },
	});
	assert.deepEqual(parseLoopCommand("30s"), {
		kind: "start",
		spec: { durationMs: 30_000, prompt: "" },
	});
	assert.deepEqual(parseLoopCommand("1h watch"), {
		kind: "start",
		spec: { durationMs: 3_600_000, prompt: "watch" },
	});
	assert.equal(parseDurationMs("30s"), 30_000);
	assert.equal(parseDurationMs("10m"), 600_000);
	assert.equal(parseDurationMs("1h"), 3_600_000);
	assert.equal(parseDurationMs("soon"), undefined);

	const invalidCount = parseLoopCommand("0 fix");
	assert.equal(invalidCount.kind, "error");
	const negativeCount = parseLoopCommand("-2 fix");
	assert.equal(negativeCount.kind, "error");
	const zeroDuration = parseLoopCommand("0s fix");
	assert.equal(zeroDuration.kind, "error");
	assert.match(zeroDuration.kind === "error" ? zeroDuration.message : "", /duration must be positive/);
	const badUnit = parseLoopCommand("10d fix");
	assert.equal(badUnit.kind, "error");
	assert.match(badUnit.kind === "error" ? badUnit.message : "", /seconds, minutes, or hours/);
});

test("loop parse: --while/--until, кавычки и ошибки", () => {
	assert.deepEqual(parseLoopCommand("--until 'test -f done' keep going"), {
		kind: "start",
		spec: { condition: { kind: "until", command: "test -f done" }, prompt: "keep going" },
	});
	assert.deepEqual(parseLoopCommand('20 --while "npm test" fix'), {
		kind: "start",
		spec: { count: 20, condition: { kind: "while", command: "npm test" }, prompt: "fix" },
	});
	assert.deepEqual(parseLoopCommand("--until=test"), {
		kind: "start",
		spec: { condition: { kind: "until", command: "test" }, prompt: "" },
	});
	assert.deepEqual(splitShellArgs(`fix "the \\"bug\\"" 'now'`).tokens, ["fix", 'the "bug"', "now"]);

	const both = parseLoopCommand("--while a --until b task");
	assert.equal(both.kind, "error");
	assert.match(both.kind === "error" ? both.message : "", /only one of --while or --until/);
	const missing = parseLoopCommand("--until");
	assert.equal(missing.kind, "error");
	assert.match(missing.kind === "error" ? missing.message : "", /needs a shell command/);
	const unclosed = parseLoopCommand("--until 'oops");
	assert.equal(unclosed.kind, "error");
	assert.match(unclosed.kind === "error" ? unclosed.message : "", /unclosed quote/);
});

test("loop condition: exit-code семантика 0/1/>=2, signal и spawn error", () => {
	assert.deepEqual(evaluateLoopCondition("while", { exitCode: 0 }), { action: "continue" });
	assert.deepEqual(evaluateLoopCondition("while", { exitCode: 1 }), { action: "stop", reason: "no-longer-holds" });
	assert.deepEqual(evaluateLoopCondition("until", { exitCode: 0 }), { action: "stop", reason: "satisfied" });
	assert.deepEqual(evaluateLoopCondition("until", { exitCode: 1 }), { action: "continue" });
	assert.deepEqual(evaluateLoopCondition("while", { exitCode: 2 }), { action: "error", detail: "exit 2" });
	assert.deepEqual(evaluateLoopCondition("until", { exitCode: 7 }), { action: "error", detail: "exit 7" });
	assert.equal(evaluateLoopCondition("until", { exitCode: null, signal: "SIGTERM" }).action, "error");
	assert.equal(evaluateLoopCondition("while", { exitCode: null, error: "ENOENT" }).action, "error");
	assert.equal(evaluateLoopCondition("while", { exitCode: null }).action, "error");

	assert.equal(
		loopConditionNotice("until", "test -f done", { action: "stop", reason: "satisfied" }),
		"Loop condition `test -f done` is now satisfied. Loop mode disabled.",
	);
	assert.equal(
		loopConditionNotice("while", "npm test", { action: "stop", reason: "no-longer-holds" }),
		"Loop condition `npm test` no longer holds. Loop mode disabled.",
	);
	assert.match(
		loopConditionNotice("until", "broken", { action: "error", detail: "exit 2" }),
		/failed \(exit 2\).*Loop mode disabled/,
	);
	assert.equal(loopConditionNotice("until", "x", { action: "continue" }), "");
});

test("loop state: armed, запуск итераций, лимиты, индикатор", () => {
	let loop = initialLoopState();
	assert.equal(loopIndicator(loop), undefined);
	assert.equal(evaluateLoopLimit(loop).reached, false);

	// `/loop 2` — armed: следующий обычный промпт становится loop prompt.
	loop = applyLoopSpec(loop, { count: 2, prompt: "" }, 1000);
	assert.equal(loop.status, "armed");
	assert.equal(loopIndicator(loop), ">> loop 0/2");
	loop = withLoopPrompt(loop, "keep going", 2000);
	assert.equal(loop.status, "running");
	assert.equal(loop.prompt, "keep going");
	assert.equal(loop.count, 2);
	assert.equal(loopIndicator(loop), ">> loop 0/2");

	loop = beginLoopIteration(loop, 2000);
	assert.equal(loop.iteration, 1);
	assert.equal(loop.inFlight, true);
	assert.equal(loop.startedAt, 2000);
	assert.equal(loopIndicator(loop), ">> loop 1/2");
	assert.equal(shouldSteerLoopMessage(loop), true);
	assert.deepEqual(evaluateLoopLimit(loop, 3000), { reached: false });

	loop = finishLoopIteration(loop);
	assert.equal(loop.inFlight, false);
	loop = beginLoopIteration(loop, 4000);
	assert.equal(loop.iteration, 2);
	assert.equal(loopIndicator(loop), ">> loop 2/2");
	assert.deepEqual(evaluateLoopLimit(loop, 5000), { reached: true, reason: "count" });

	loop = disableLoop(loop);
	assert.equal(loop.status, "off");
	assert.equal(loopIndicator(loop), undefined);
});

test("loop state: duration, reset, pause/resume, compact, armed resume", () => {
	let loop = applyLoopSpec(initialLoopState(), { durationMs: 1000, prompt: "x" }, 100);
	assert.equal(loopIndicator(loop), ">> loop");
	assert.deepEqual(evaluateLoopLimit(loop, 1099), { reached: false });
	assert.deepEqual(evaluateLoopLimit(loop, 1100), { reached: true, reason: "duration" });

	loop = beginLoopIteration(loop, 100);
	loop = resetLoopCounter(loop, 500);
	assert.equal(loop.iteration, 0);
	assert.equal(loop.startedAt, 500);
	assert.deepEqual(evaluateLoopLimit(loop, 1200), { reached: false });

	loop = toggleLoopCompact(loop);
	assert.equal(loop.compactBetween, true);
	loop = pauseLoop(loop);
	assert.equal(loop.status, "paused");
	assert.equal(loopIndicator(loop), ">> loop paused");
	assert.equal(shouldSteerLoopMessage(loop), false);
	loop = resumeLoop(loop);
	assert.equal(loop.status, "running");
	assert.equal(loopIndicator(loop), ">> loop");

	// armed-loop после паузы возвращается в armed с пустым prompt.
	let armed = applyLoopSpec(initialLoopState(), { prompt: "" }, 100);
	armed = toggleLoopCompact(armed);
	armed = pauseLoop(armed);
	armed = resumeLoop(armed);
	assert.equal(armed.status, "armed");
	assert.equal(armed.compactBetween, true);
	assert.equal(disableLoop(armed).compactBetween, true);
});
