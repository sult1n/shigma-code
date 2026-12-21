import assert from "node:assert/strict";
import test from "node:test";
import { StreamStallWatchdog } from "../rpc.ts";
import { formatGenerationLine } from "../../ui/generation-status.ts";

test("StreamStallWatchdog: 45s Stalled, 90s abort, activity сбрасывает", () => {
	let now = 1_000;
	const watchdog = new StreamStallWatchdog({ warnMs: 45_000, abortMs: 90_000, now: () => now });
	assert.deepEqual(watchdog.poll(now + 44_999), { stalled: false, abort: false, silenceMs: 44_999 });
	now += 45_000;
	assert.deepEqual(watchdog.poll(now), { stalled: true, abort: false, silenceMs: 45_000 });
	now += 44_999;
	const warn = watchdog.poll(now);
	assert.equal(warn.stalled, true);
	assert.equal(warn.abort, false);
	now += 1;
	const abort = watchdog.poll(now);
	assert.equal(abort.abort, true, "на 90s тишины пора прерывать");
	assert.equal(watchdog.poll(now + 1).abort, false, "abort срабатывает один раз");
	watchdog.activity(now);
	assert.deepEqual(watchdog.poll(now), { stalled: false, abort: false, silenceMs: 0 });
});

test("StreamStallWatchdog: непрерывная активность сбрасывает таймер и не даёт abort", () => {
	let now = 0;
	const watchdog = new StreamStallWatchdog({ warnMs: 100, abortMs: 200, now: () => now });
	for (let step = 0; step < 10; step += 1) {
		now += 150;
		watchdog.activity(now);
		assert.deepEqual(watchdog.poll(now), { stalled: false, abort: false, silenceMs: 0 });
	}
	assert.equal(watchdog.poll(now + 99).stalled, false);
	assert.equal(watchdog.poll(now + 100).stalled, true);
	assert.equal(watchdog.poll(now + 200).abort, true);
});

test("StreamStallWatchdog: не считает тишину при активном туле/retry", () => {
	let now = 0;
	const watchdog = new StreamStallWatchdog({ warnMs: 100, abortMs: 200, now: () => now });
	watchdog.activity(0);
	now = 500;
	const suppressed = watchdog.poll(now, false);
	assert.equal(suppressed.stalled, false);
	assert.equal(suppressed.abort, false);
	watchdog.activity(now);
	assert.equal(watchdog.poll(now + 100, true).stalled, true);
});

test("Gen Bar: Stalled текст и цвет (status.stalledMs)", () => {
	assert.equal(
		formatGenerationLine({ frame: 3, action: "Thinking", startedAt: 0, now: 45_000, tokens: 12, stalledMs: 45_000 }),
		"⠸ Stalled (no tokens for 45s) · shift+esc to cancel",
	);
});
