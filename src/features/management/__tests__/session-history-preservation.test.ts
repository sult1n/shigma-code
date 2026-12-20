import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { blocksFromHistory } from "../services/session-history.ts";
import { indexSessions, readSessionMessages, readSessionSummary } from "../services/session-store.ts";
import { initialState } from "../../../state/reducer.ts";
import { collapseCompletedTurns, flattenTurnGroups } from "../../../state/turn-groups.ts";

function longOutput(): string {
	return Array.from({ length: 2000 }, (_, index) => `tool output line ${index}`).join("\n");
}

test("history: 155+ сообщений с длинными тулзами сохраняют все ходы, режется только tool.details/output", () => {
	const messages: unknown[] = [];
	const users: string[] = [];
	for (let index = 0; index < 160; index += 1) {
		if (index % 4 === 0) {
			const text = `user turn ${index}`;
			users.push(text);
			messages.push({ role: "user", timestamp: index, content: [{ type: "text", text }] });
		} else if (index % 4 === 1) {
			const callId = `call-${index}`;
			messages.push({
				role: "assistant",
				timestamp: index,
				model: "demo/model",
				content: [
					{ type: "thinking", thinking: `thinking ${index}` },
					{ type: "toolCall", id: callId, name: "bash", arguments: { command: "long" } },
				],
			});
		} else if (index % 4 === 2) {
			messages.push({
				role: "toolResult",
				toolCallId: `call-${index - 1}`,
				toolName: "bash",
				content: [{ type: "text", text: longOutput() }],
				details: { diff: longOutput(), huge: "x".repeat(200_000) },
			});
		} else {
			messages.push({
				role: "assistant",
				timestamp: index,
				model: "demo/model",
				content: [{ type: "text", text: `assistant answer ${index}` }],
			});
		}
	}
	const blocks = blocksFromHistory(messages);
	const userBlocks = blocks.filter((block) => block.kind === "user");
	assert.deepEqual(
		userBlocks.map((block) => (block.kind === "user" ? block.text : "")),
		users,
		"все пользовательские ходы обязаны остаться",
	);
	const tools = blocks.filter((block) => block.kind === "tool");
	assert.ok(tools.length > 0);
	for (const tool of tools) {
		if (tool.kind !== "tool") continue;
		assert.ok(tool.output.split("\n").length <= 501, "длинный tool.output обрезан до лимита");
		assert.ok(tool.output.includes("truncated"), "маркер усечения tool.output на месте");
	}
	const state = collapseCompletedTurns({ ...initialState(), blocks });
	const flatUsers = flattenTurnGroups(state.blocks).filter((block) => block.kind === "user");
	assert.equal(flatUsers.length, users.length, "свёрнутые группы не теряют user-ходы");
});

test("history: compaction в .jsonl не удаляет сообщения до компакции", () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-compaction-"));
	try {
		const path = join(root, "session.jsonl");
		const t = "2026-12-03T10:00:00.000Z";
		const lines = [
			JSON.stringify({ type: "session", version: 3, id: "s-compact", cwd: "/tmp", timestamp: t }),
			JSON.stringify({ type: "message", timestamp: t, message: { role: "user", content: [{ type: "text", text: "before compaction" }] } }),
			JSON.stringify({ type: "message", timestamp: t, message: { role: "assistant", content: [{ type: "text", text: "old answer" }] } }),
			JSON.stringify({ type: "compaction", id: "c1", summary: "earlier turns archived", timestamp: t }),
			JSON.stringify({ type: "message", timestamp: t, message: { role: "user", content: [{ type: "text", text: "after compaction" }] } }),
			JSON.stringify({ type: "message", timestamp: t, message: { role: "assistant", content: [{ type: "text", text: "new answer" }] } }),
		];
		writeFileSync(path, `${lines.join("\n")}\n`);
		const disk = readSessionMessages(path);
		assert.equal(disk.compactions, 1);
		assert.equal(disk.messages.length, 5);
		const blocks = blocksFromHistory(disk.messages);
		const users = blocks.filter((block) => block.kind === "user").map((block) => (block.kind === "user" ? block.text : ""));
		assert.deepEqual(users, ["before compaction", "after compaction"]);
		const compact = blocks.find((block) => block.kind === "tool" && block.name === "compact");
		assert.ok(compact && compact.kind === "tool");
		assert.equal(compact.output, "earlier turns archived");
		assert.ok(compact.details && typeof compact.details === "object" && "summary" in compact.details);
		assert.equal(compact.details.summary, "earlier turns archived");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("sessions: большой файл с огромной первой строкой не теряется в индексе", () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-huge-summary-"));
	try {
		const bucket = join(root, "sessions", "--home-eywan-llms--");
		mkdirSync(bucket, { recursive: true });
		const t = "2026-12-03T10:00:00.000Z";
		const path = join(bucket, "huge.jsonl");
		const lines = [
			JSON.stringify({ type: "title", v: 1, title: "", updatedAt: t, pad: " ".repeat(100) }),
			JSON.stringify({ type: "session", version: 3, id: "huge", cwd: "/home/eywan/llms/", timestamp: t }),
			JSON.stringify({
				type: "message",
				timestamp: t,
				message: { role: "user", content: [{ type: "text", text: `huge prompt ${"x".repeat(5000)}` }] },
			}),
			JSON.stringify({ type: "message", timestamp: t, message: { role: "assistant", content: [{ type: "text", text: "tail answer" }] } }),
		];
		writeFileSync(path, `${lines.join("\n")}\n`);

		const summary = readSessionSummary(path, 512);
		assert.ok(summary, "сессия с длинной первой строкой должна индексироваться");
		assert.equal(summary!.id, "huge");
		assert.equal(summary!.messageCount, 2);

		const found = indexSessions({ sessionsRoot: join(root, "sessions"), cwd: "/home/eywan/llms" });
		assert.equal(found.length, 1, "cwd с trailing slash находится в bucket другого HOME");
		assert.equal(found[0]?.id, "huge");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
