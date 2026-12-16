import assert from "node:assert/strict";
import test from "node:test";
import { TokenSmoother, type SmoothableTokenEvent } from "../token-smoother.ts";

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

test("TokenSmoother: небольшой буфер отдаётся плавными порциями по 2–4 символа", async () => {
	const emitted: SmoothableTokenEvent[] = [];
	const smoother = new TokenSmoother({
		tickMs: 5,
		baseChars: 3,
		thresholdChars: 150,
		onEmit: (event) => emitted.push(event),
	});
	try {
		smoother.push({ type: "thinking_delta", id: "th1", delta: "abcdefghij", at: 10 });
		assert.equal(emitted.length, 0, "push не должен отдавать текст мгновенно");
		assert.equal(smoother.bufferedLength, 10);
		await sleep(120);
		assert.ok(emitted.length >= 3, "должно быть несколько тиков сглаживания");
		assert.ok(emitted.every((event) => event.delta.length >= 1 && event.delta.length <= 4));
		assert.equal(emitted.map((event) => event.delta).join(""), "abcdefghij");
		assert.equal(emitted.every((event) => event.type === "thinking_delta" && event.id === "th1"), true);
		assert.equal(smoother.bufferedLength, 0);
	} finally {
		smoother.dispose();
	}
});

test("TokenSmoother: буфер >150 символов ускоряется пропорционально", async () => {
	const emitted: SmoothableTokenEvent[] = [];
	const smoother = new TokenSmoother({
		tickMs: 2,
		baseChars: 3,
		thresholdChars: 150,
		drainTicks: 8,
		onEmit: (event) => emitted.push(event),
	});
	try {
		const text = "x".repeat(400);
		smoother.push({ type: "assistant_text", id: "tx1", delta: text });
		await sleep(300);
		assert.ok(emitted.length > 0);
		assert.ok(emitted[0]!.delta.length > 3, `ожидали ускоренный сброс, получили ${emitted[0]!.delta.length}`);
		assert.equal(emitted.map((event) => event.delta).join(""), text);
		assert.equal(smoother.bufferedLength, 0);
	} finally {
		smoother.dispose();
	}
});

test("TokenSmoother: flush мгновенно отдаёт остаток и не рвёт суррогаты", () => {
	const emitted: SmoothableTokenEvent[] = [];
	const smoother = new TokenSmoother({ tickMs: 16, baseChars: 1, onEmit: (event) => emitted.push(event) });
	try {
		smoother.push({ type: "assistant_text", id: "tx2", delta: "😀😀привет" });
		smoother.flush();
		assert.equal(emitted.map((event) => event.delta).join(""), "😀😀привет");
		assert.equal(smoother.bufferedLength, 0);
		assert.equal(emitted.every((event) => !/[\uD800-\uDBFF]$/.test(event.delta)), true);
	} finally {
		smoother.dispose();
	}
});
