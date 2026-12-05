import assert from "node:assert/strict";
import test from "node:test";
import { OmpRpcBackend } from "../src/backend/rpc.ts";
import type { BackendEvent } from "../src/state/types.ts";

function fakeBackend() {
	const backend = new OmpRpcBackend();
	const events: BackendEvent[] = [];
	const sent: Array<Record<string, unknown>> = [];
	backend.onEvent((event) => events.push(event));
	(backend as unknown as { send(frame: Record<string, unknown>): void }).send = (frame) => {
		sent.push(frame);
	};
	const dispatch = (frame: Record<string, unknown>) =>
		(backend as unknown as { handleFrame(frame: Record<string, unknown>): void }).handleFrame(frame);
	return { backend, events, sent, dispatch };
}

test("omp command_output: каждая строка становится notice", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({ type: "command_output", text: "line one\nline two\n" });
	const notices = events.filter((event) => event.type === "notice");
	assert.deepEqual(
		notices.map((event) => (event as Extract<BackendEvent, { type: "notice" }>).text),
		["line one", "line two"],
	);
});

test("omp prompt_result: локальное завершение превращается в command_result", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({ type: "prompt_result", id: "prompt-7", agentInvoked: false, status: "completed" });
	const result = events.find((event) => event.type === "command_result");
	assert.ok(result);
	assert.equal(result.id, "prompt-7");
	assert.equal(result.agentInvoked, false);
	assert.equal(result.status, "completed");
});

test("omp config_update: перезапрашивает get_state", () => {
	const { sent, dispatch } = fakeBackend();
	dispatch({ type: "config_update", model: { provider: "p", id: "m" } });
	assert.ok(sent.some((frame) => frame.type === "get_state"));
});

test("queuePrompt: follow_up-кадр без ожидания", () => {
	const { backend, sent } = fakeBackend();
	backend.queuePrompt("next task");
	const frame = sent.find((entry) => entry.type === "follow_up");
	assert.ok(frame);
	assert.equal(frame.message, "next task");
});

test("queue_update: liveSteered-записи не показываются", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({ type: "queue_update", steering: ["a", "b"], followUp: ["c"], liveSteered: 1 });
	const queue = events.find((event) => event.type === "queue") as Extract<BackendEvent, { type: "queue" }>;
	assert.ok(queue);
	assert.deepEqual(queue.steering, ["b"]);
	assert.deepEqual(queue.followUp, ["c"]);
});

test("runPrompt: резолвится ответом prompt с id и agentInvoked", async () => {
	const { backend, sent, dispatch } = fakeBackend();
	const promise = backend.runPrompt("/slow");
	const frame = sent.find((entry) => entry.type === "prompt");
	assert.ok(frame);
	assert.equal(frame.message, "/slow");
	dispatch({ id: frame.id, type: "response", command: "prompt", success: true, data: { agentInvoked: false } });
	const result = await promise;
	assert.equal(result.agentInvoked, false);
	assert.equal(result.id, frame.id);
});

test("omp prompt_result aborted: завершает локальную команду", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({ type: "prompt_result", id: "prompt-9", agentInvoked: true, status: "aborted" });
	const result = events.find((event) => event.type === "command_result");
	assert.ok(result);
	assert.equal(result.status, "aborted");
});
