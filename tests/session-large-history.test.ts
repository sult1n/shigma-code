import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { encodeSessionCwd } from "../src/features/management/services/session-store.ts";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));
const MARKER = "LARGE-HISTORY-MARKER";
const TOOL_BLOB = "tool-output-line\n".repeat(90_000); // ~1.6 MiB

function largeSession(root: string): string {
	const bucket = join(root, "sessions", encodeSessionCwd(CWD));
	mkdirSync(bucket, { recursive: true });
	const timestamp = "2026-12-03T10:00:00.000Z";
	const lines: string[] = [
		JSON.stringify({ type: "session", id: "large-session", cwd: CWD, timestamp }),
		JSON.stringify({
			type: "message",
			id: "u0",
			timestamp,
			message: { role: "user", content: [{ type: "text", text: "Large history title" }] },
		}),
	];
	for (let index = 0; index < 350; index += 1) {
		const role = index % 2 === 0 ? "user" : "assistant";
		lines.push(
			JSON.stringify({
				type: "message",
				id: `m-${index}`,
				timestamp,
				message: {
					role,
					...(role === "assistant" ? { model: "demo/demo-model" } : {}),
					content: [{ type: "text", text: `history message ${index}` }],
				},
			}),
		);
		if (index === 120 || index === 240) {
			lines.push(
				JSON.stringify({
					type: "message",
					id: `tool-${index}`,
					timestamp,
					message: {
						role: "toolResult",
						toolCallId: `call-${index}`,
						toolName: "bash",
						content: [{ type: "text", text: TOOL_BLOB }],
					},
				}),
			);
		}
	}
	lines.push(
		JSON.stringify({
			type: "message",
			id: "last",
			timestamp,
			message: { role: "assistant", model: "demo/demo-model", content: [{ type: "text", text: MARKER }] },
		}),
	);
	const path = join(bucket, "large-session.jsonl");
	writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
	return path;
}

test("sessions PTY: большая история грузится с диска, если RPC упал", { timeout: 90_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-large-session-"));
	const path = largeSession(root);
	assert.ok(statSync(path).size > 3 * 1024 * 1024, "session JSONL > 3 MiB");
	const app = startPty({
		cols: 120,
		rows: 40,
		cwd: CWD,
		delayScale: 0.1,
		extraEnv: { PI_CODING_AGENT_DIR: root, SHIGMA_MOCK_HISTORY_FAIL: "1" },
	});
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/resume");
		await app.key("enter");
		await app.waitForText("Large history title", 20_000);
		await app.key("enter");
		const screen = await app.waitForText(MARKER, 30_000);
		const text = screen.join("\n");
		assert.ok(screen.some((line) => line.includes("history from disk")), text);
		assert.ok(screen.some((line) => line.includes("MCP:")), "инфобар на месте");
		assert.ok(screen.some((line) => line.includes("demo/demo-model")), "history model rendered");
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});
