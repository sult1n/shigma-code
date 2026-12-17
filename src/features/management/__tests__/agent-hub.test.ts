import assert from "node:assert/strict";
import test from "node:test";
import { agentStatusKey, formatSubagentTranscript } from "../ui/agent-hub.ts";

test("agent-hub: статусы субагента нормализуются", () => {
	assert.equal(agentStatusKey({ id: "a", status: "running" }), "running");
	assert.equal(agentStatusKey({ id: "a", status: "completed" }), "done");
	assert.equal(agentStatusKey({ id: "b", status: "failed" }), "error");
	assert.equal(agentStatusKey({ id: "c", status: "aborted" }), "aborted");
	assert.equal(agentStatusKey({ id: "d", status: "parked" }), "parked");
	assert.equal(agentStatusKey({ id: "e", status: "idle" }), "idle");
	assert.equal(agentStatusKey({ id: "f" }), "unknown");
});

test("agent-hub: транскрипт субагента отображает роли, thinking, toolCall и toolResult", () => {
	const lines = formatSubagentTranscript(
		[
			{ role: "user", content: [{ type: "text", text: "Inspect repository" }] },
			{
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "Check RPC wiring" },
					{ type: "toolCall", id: "c1", name: "read", arguments: { path: "src/main.ts" } },
				],
			},
			{ role: "toolResult", toolName: "read", content: [{ type: "text", text: "src/main.ts loaded" }] },
			{ role: "assistant", content: [{ type: "text", text: "RPC wiring looks good." }] },
		],
		80,
	);
	assert.deepEqual(lines, [
		"> Inspect repository",
		"✻ Check RPC wiring",
		'→ read {"path":"src/main.ts"}',
		"└ read: src/main.ts loaded",
		"● RPC wiring looks good.",
	]);
});
