import assert from "node:assert/strict";
import test from "node:test";
import { OmpRpcBackend } from "../src/backend/rpc.ts";
import type { BackendEvent } from "../src/state/types.ts";
import { sleep, startPty } from "./harness/pty.ts";

test("PTY mock: /fresh показывает notice локального сброса provider state", { timeout: 40_000 }, async () => {
	const app = startPty({ cols: 120, rows: 34, cwd: process.cwd(), delayScale: 0.1 });
	try {
		await app.waitForText("In short", 20_000);
		await sleep(300);
		await app.type("/fresh");
		await app.key("enter");
		const screen = await app.waitForText("Fresh provider session started (0 provider states pruned)", 15_000);
		assert.ok(screen.some((line) => line.includes("Fresh provider session started (0 provider states pruned)")));
	} finally {
		await app.close();
	}
});

test("omp RPC /fresh: command_output становится notice, prompt_result завершает команду", () => {
	const backend = new OmpRpcBackend();
	const events: BackendEvent[] = [];
	backend.onEvent((event) => events.push(event));
	(backend as unknown as { send(frame: Record<string, unknown>): void }).send = () => undefined;
	const dispatch = (frame: Record<string, unknown>) =>
		(backend as unknown as { handleFrame(frame: Record<string, unknown>): void }).handleFrame(frame);

	dispatch({ type: "command_output", text: "Fresh provider session started (0 provider states pruned)." });
	dispatch({ type: "prompt_result", id: "prompt-1", agentInvoked: true, status: "aborted", sessionSettled: false });

	const notices = events.filter((event): event is Extract<BackendEvent, { type: "notice" }> => event.type === "notice");
	assert.deepEqual(notices.map((event) => event.text), ["Fresh provider session started (0 provider states pruned)."]);
	const result = events.find((event): event is Extract<BackendEvent, { type: "command_result" }> => event.type === "command_result");
	assert.ok(result);
	assert.equal(result.id, "prompt-1");
	assert.equal(result.status, "aborted");
	assert.equal(result.agentInvoked, true);
});
