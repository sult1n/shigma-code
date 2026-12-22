#!/usr/bin/env node
/**
 * Fake RPC-сервер omp для проверки stall watchdog во время стрима аргументов
 * tool call: после prompt шлёт только toolcall_start/toolcall_delta/...,
 * без thinking/text дельт, и завершает ход после последнего delta.
 */
import { appendFileSync, writeFileSync } from "node:fs";

if (process.argv.includes("--version")) {
	console.log("omp/19.8.3");
	process.exit(0);
}

const logPath = process.env.FAKE_RPC_LOG;
const donePath = process.env.FAKE_RPC_DONE;
const deltaCount = Number(process.env.FAKE_RPC_DELTAS ?? "16");
const deltaMs = Number(process.env.FAKE_RPC_DELTA_MS ?? "80");
const log = (entry) => {
	if (logPath) appendFileSync(logPath, `${entry}\n`);
};
const out = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
const respond = (frame, data = {}) => out({ id: frame.id, type: "response", command: frame.type, success: true, data });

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

out({ type: "ready", protocolVersion: 1, supportedProtocolVersions: [1, 2], maxFrameBytes: 1_048_576 });

function finish(frame, mid) {
	out({
		type: "message_update",
		messageId: mid,
		assistantMessageEvent: {
			type: "toolcall_end",
			contentIndex: 0,
			toolCall: { id: "tc-stream", name: "bash", arguments: { command: "echo streamed" } },
		},
	});
	out({ type: "tool_execution_start", toolCallId: "tc-stream", toolName: "bash", args: { command: "echo streamed" } });
	out({
		type: "tool_execution_update",
		toolCallId: "tc-stream",
		toolName: "bash",
		args: { command: "echo streamed" },
		partialResult: { content: [{ type: "text", text: "partial" }], details: {} },
	});
	out({
		type: "tool_execution_end",
		toolCallId: "tc-stream",
		isError: false,
		durationMs: 5,
		result: { content: [{ type: "text", text: "streamed-ok" }], details: {} },
	});
	out({ type: "message_update", messageId: mid, assistantMessageEvent: { type: "text_start", contentIndex: 1, block: {} } });
	out({ type: "message_update", messageId: mid, assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Tool args streamed." } });
	out({ type: "message_update", messageId: mid, assistantMessageEvent: { type: "text_end", contentIndex: 1, content: "Tool args streamed." } });
	out({
		type: "message_end",
		messageId: mid,
		message: {
			role: "assistant",
			content: [{ type: "text", text: "Tool args streamed." }],
			model: "fake/stream-model",
			usage: { output: 12, outputTokens: 12, inputTokens: 700 },
			stopReason: "stop",
		},
	});
	out({
		type: "agent_end",
		messages: [
			{
				role: "assistant",
				model: "fake/stream-model",
				content: [{ type: "text", text: "Tool args streamed." }],
				usage: { outputTokens: 12, inputTokens: 700 },
			},
		],
		isTerminal: true,
		yielded: true,
	});
	out({ type: "prompt_result", id: frame.id, agentInvoked: true, status: "completed", sessionSettled: true });
	log("done");
	if (donePath) writeFileSync(donePath, "done\n");
}

function handle(frame) {
	log(`recv:${frame.type}`);
	if (frame.type === "negotiate_protocol") {
		respond(frame, { protocolVersion: 2 });
		return;
	}
	if (frame.type === "get_state") {
		respond(frame, {
			model: { provider: "fake", id: "stream-model", contextWindow: 128_000 },
			contextUsage: { tokens: 1200, contextWindow: 128_000 },
			hasPendingAsyncWork: false,
			isSettled: true,
			sessionName: "Tool stream test",
		});
		return;
	}
	if (frame.type === "get_available_commands") {
		respond(frame, { commands: [] });
		return;
	}
	if (frame.type === "set_event_filter" || frame.type === "set_subagent_subscription") {
		respond(frame, {});
		return;
	}
	if (frame.type === "resume") {
		log("resume");
		respond(frame, {});
		return;
	}
	if (frame.type === "abort") {
		log("abort");
		respond(frame, {});
		return;
	}
	if (frame.type === "prompt") {
		respond(frame, {});
		out({ type: "agent_start" });
		out({ type: "turn_start" });
		out({
			type: "message_end",
			messageId: "u1",
			message: { role: "user", content: [{ type: "text", text: String(frame.message ?? "") }] },
		});
		const mid = "m1";
		const partial = () => ({
			role: "assistant",
			content: [{ type: "toolCall", id: "tc-stream", name: "bash", arguments: {} }],
		});
		out({ type: "message_start", messageId: mid, message: { role: "assistant", content: [] } });
		out({
			type: "message_update",
			messageId: mid,
			assistantMessageEvent: { type: "toolcall_start", contentIndex: 0, partial: partial() },
		});
		let sent = 0;
		const tick = () => {
			if (sent < deltaCount) {
				sent += 1;
				// Инкрементальные дельты: start даёт `{"command":"echo `, дальше x,
				// последняя дельта закрывает строку и объект.
				const delta = sent === 1 ? '{"command":"echo ' : sent === deltaCount ? '"}' : '"x"';
				out({
					type: "message_update",
					messageId: mid,
					assistantMessageEvent: {
						type: "toolcall_delta",
						contentIndex: 0,
						delta,
						partial: partial(),
					},
				});
				log(`delta:${sent}`);
				setTimeout(tick, deltaMs);
				return;
			}
			finish(frame, mid);
		};
		setTimeout(tick, deltaMs);
	}
}
