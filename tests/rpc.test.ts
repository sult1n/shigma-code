import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { OmpRpcBackend } from "../src/backend/rpc.ts";
import type { BackendEvent } from "../src/state/types.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-rpc.mjs", import.meta.url));

function backend(): OmpRpcBackend {
	return new OmpRpcBackend({ command: process.execPath, args: [FAKE] });
}

async function collect(run: (backend: OmpRpcBackend) => void, timeoutMs = 4000): Promise<BackendEvent[]> {
	const events: BackendEvent[] = [];
	const rpc = backend();
	const done = new Promise<void>((resolve) => {
		rpc.onEvent((event) => {
			events.push(event);
			if (event.type === "turn_metrics") resolve();
		});
	});
	rpc.start();
	run(rpc);
	await Promise.race([done, new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
	rpc.dispose();
	return events;
}

test("RPC: negotiate v2, стриминг ризонинга, тулз и метрики", async () => {
	const events = await collect((rpc) => rpc.sendPrompt("привет"));
	const kinds = events.map((event) => event.type);
	assert.ok(kinds.includes("user_message"), "плашка пользователя");
	assert.ok(kinds.includes("thinking_start") && kinds.includes("thinking_delta"), "ризонинг стримится");
	assert.ok(kinds.includes("tool_call") && kinds.includes("tool_result"), "тулз и результат");
	assert.ok(kinds.includes("assistant_text"), "текст ответа");
	assert.ok(kinds.includes("turn_metrics"), "метрики хода");

	const thinking = events
		.filter((event) => event.type === "thinking_delta")
		.map((event) => (event as { delta: string }).delta)
		.join("");
	assert.equal(thinking, "Думаю про read.");
	const tool = events.find((event) => event.type === "tool_call") as { name: string; args: unknown };
	assert.equal(tool.name, "bash");
	assert.deepEqual(tool.args, { command: "echo fake" });
});

test("RPC: JSONL без потерь — кадры склеиваются и режутся на любых границах", async () => {
	// Проверяем парсер: три кадра, приходящие одним куском и по частям.
	const rpc = new OmpRpcBackend({ command: process.execPath, args: [FAKE] });
	const events: BackendEvent[] = [];
	rpc.onEvent((event) => events.push(event));
	type Internals = { onData(chunk: string): void };
	const internals = rpc as unknown as Internals;
	internals.onData('{"type":"agent_start"}\n{"type":"message_end","messageId":"u9","message":{"role":"user","content":[{"type":"text","text":"а"}]}}\n');
	internals.onData('{"type":"notic');
	internals.onData('e","level":"info","message":"готово"}\n');
	assert.deepEqual(events.map((event) => event.type), ["user_message", "notice"]);
	assert.equal((events[0] as { text: string }).text, "а");
	assert.equal((events[1] as { text: string }).text, "готово");
});

test("RPC: extension_ui_request уходит в хендлер и получает ответ", async () => {
	const answered: unknown[] = [];
	const rpc = new OmpRpcBackend({
		command: process.execPath,
		args: [FAKE],
		onUiRequest: (request) => {
			answered.push({ kind: request.kind, title: request.title });
			request.resolve("да");
		},
	});
	type Internals = { handleFrame(frame: Record<string, unknown>): void };
	const internals = rpc as unknown as Internals;
	internals.handleFrame({ type: "extension_ui_request", id: "ui-1", method: "confirm", title: "Продолжить?" });
	assert.deepEqual(answered, [{ kind: "confirm", title: "Продолжить?" }]);
	rpc.dispose();
});
