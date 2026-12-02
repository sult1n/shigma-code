import assert from "node:assert/strict";
import test from "node:test";
import { BELL, copyText, osc52 } from "../../../format/osc52.ts";
import { copyText as selectionCopyText, osc52 as selectionOsc52 } from "../selection.ts";

function payloadOf(sequence: string): string {
	const match = /^\x1b\]52;[cps];(.*)\x07$/s.exec(sequence);
	assert.ok(match, `unexpected OSC52 sequence: ${JSON.stringify(sequence)}`);
	return match[1]!;
}

test("osc52: UTF-8 кириллица без переводов строк", () => {
	const sequence = osc52("привет");
	const payload = payloadOf(sequence);
	assert.equal(Buffer.from(payload, "base64").toString("utf8"), "привет");
	assert.ok(!payload.includes("\n"));
	assert.ok(sequence.startsWith("\x1b]52;c;"));
	assert.ok(sequence.endsWith(BELL));
});

test("osc52: выбор буфера c/p/s", () => {
	for (const clipboard of ["c", "p", "s"] as const) {
		const sequence = osc52("x", { clipboard });
		assert.ok(sequence.startsWith(`\x1b]52;${clipboard};`));
		assert.equal(Buffer.from(payloadOf(sequence), "base64").toString("utf8"), "x");
	}
});

test("osc52: tmux DCS-обёртка точная", () => {
	const plain = osc52("x");
	assert.equal(osc52("x", { tmux: true }), `\x1bPtmux;\x1b${plain}\x1b\\`);
	assert.ok(osc52("x", { tmux: true }).startsWith("\x1bPtmux;\x1b\x1b]52;c;"));
	assert.ok(osc52("x", { tmux: true }).endsWith("\x1b\\"));
});

test("copyText: статус Copied N chars и запись OSC52", () => {
	const writes: string[] = [];
	const result = copyText("привет", { write: (data) => writes.push(data), env: {} });
	assert.equal(result.ok, true);
	assert.equal(result.status, "Copied 6 chars");
	assert.equal(writes.length, 1);
	assert.equal(Buffer.from(payloadOf(writes[0]!), "base64").toString("utf8"), "привет");
});

test("copyText: tmux определяется по env", () => {
	const writes: string[] = [];
	copyText("x", { write: (data) => writes.push(data), env: { TMUX: "1" } });
	assert.ok(writes[0]!.startsWith("\x1bPtmux;\x1b"));
});

test("copyText: read-only GUI env не бросает и остаётся успешным", () => {
	const env = Object.freeze({ WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" }) as NodeJS.ProcessEnv;
	const writes: string[] = [];
	let result: ReturnType<typeof copyText> | undefined;
	assert.doesNotThrow(() => {
		result = copyText("ok", { write: (data) => writes.push(data), env, clipboardFallback: true });
	});
	assert.equal(result?.ok, true);
	assert.equal(result?.status, "Copied 2 chars");
	assert.equal(writes.length, 1);
});

test("copyText: clipboardFallback:false не запускает внешние утилиты", () => {
	const env = Object.freeze({ WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" }) as NodeJS.ProcessEnv;
	const result = copyText("ok", { write: () => {}, env, clipboardFallback: false });
	assert.equal(result.ok, true);
	assert.equal(result.status, "Copied 2 chars");
});

test("copyText: никогда не бросает при ошибке записи", () => {
	let result: ReturnType<typeof copyText> | undefined;
	assert.doesNotThrow(() => {
		result = copyText("x", {
			write: () => {
				throw new Error("readonly");
			},
			env: {},
			clipboardFallback: false,
		});
	});
	assert.equal(result?.ok, false);
	assert.ok(result?.status.startsWith("Copy failed:"));
});

test("selection реэкспортирует osc52/copyText", () => {
	assert.equal(selectionOsc52, osc52);
	assert.equal(selectionCopyText, copyText);
});
