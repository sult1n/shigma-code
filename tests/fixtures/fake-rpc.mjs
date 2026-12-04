#!/usr/bin/env node
/**
 * Fake RPC-сервер omp для тестов протокола: готовый кадр, negotiate, промпт,
 * стриминг ризонинга/текста, тулз и метрики. Никакой модели и сети.
 */
const out = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const write = out;
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	buffer += chunk;
	let index = buffer.indexOf("\n");
	while (index >= 0) {
		const line = buffer.slice(0, index).trim();
		buffer = buffer.slice(index + 1);
		if (line) handle(JSON.parse(line));
		index = buffer.indexOf("\n");
	}
});

write({ type: "ready", protocolVersion: 1, supportedProtocolVersions: [1, 2], maxFrameBytes: 1_048_576 });

function handle(frame) {
	if (frame.type === "negotiate_protocol") {
		write({ id: frame.id, type: "response", command: "negotiate_protocol", success: true, data: { protocolVersion: 2 } });
		return;
	}
	if (frame.type === "prompt") {
		write({ id: frame.id, type: "response", command: "prompt", success: true });
		write({ type: "agent_start" });
		write({ type: "turn_start" });
		const userId = "msg-1";
		write({ type: "message_end", messageId: userId, message: { role: "user", content: [{ type: "text", text: frame.message }] } });
		const mid = "msg-2";
		write({ type: "message_update", messageId: mid, assistantMessageEvent: { type: "thinking_start", contentIndex: 0, block: {} } });
		write({ type: "message_update", messageId: mid, assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Думаю про " } });
		write({ type: "message_update", messageId: mid, assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "read." } });
		write({ type: "message_update", messageId: mid, assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "Думаю про read." } });
		write({ type: "tool_execution_start", toolCallId: "tc-1", toolName: "bash", args: { command: "echo fake" } });
		write({
			type: "tool_execution_end",
			toolCallId: "tc-1",
			isError: false,
			durationMs: 12,
			result: { content: [{ type: "text", text: "fake" }], details: {} },
		});
		write({ type: "message_update", messageId: mid, assistantMessageEvent: { type: "text_start", contentIndex: 1, block: {} } });
		write({ type: "message_update", messageId: mid, assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Готово." } });
		write({ type: "message_update", messageId: mid, assistantMessageEvent: { type: "text_end", contentIndex: 1, content: "Готово." } });
		write({
			type: "agent_end",
			messages: [{ role: "assistant", model: "fake/model", usage: { outputTokens: 42, inputTokens: 700 } }],
			isTerminal: true,
			yielded: true,
		});
		write({ type: "prompt_result", id: frame.id, agentInvoked: true, status: "completed", sessionSettled: true });
		return;
	}
	if (frame.type === "extension_ui_response") return;
	// Тест «без потерь»: два кадра в одном чанке и кадр, разрезанный пополам, шлёт сам тест.
}
