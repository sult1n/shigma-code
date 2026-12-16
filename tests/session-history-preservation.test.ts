import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { encodeSessionCwd } from "../src/features/management/services/session-store.ts";
import { startPty, sleep, type PtySession } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));
const FIRST = "FIRST-USER-MARKER";
const MIDDLE = "MIDDLE-USER-MARKER";
const LAST = "LAST-USER-MARKER";
const ANSWER = "FINAL-ANSWER-MARKER";

function buildLongSession(root: string): void {
	const bucket = join(root, "sessions", encodeSessionCwd(CWD));
	mkdirSync(bucket, { recursive: true });
	const timestamp = "2026-12-15T10:00:00.000Z";
	const lines: string[] = [
		JSON.stringify({ type: "title", v: 1, title: "155-message session", updatedAt: timestamp, pad: " ".repeat(120) }),
		JSON.stringify({ type: "session", version: 3, id: "long-155", cwd: CWD, timestamp }),
	];
	for (let index = 0; index < 155; index += 1) {
		if (index === 0) {
			lines.push(
				JSON.stringify({
					type: "message",
					timestamp,
					message: { role: "user", content: [{ type: "text", text: FIRST }] },
				}),
			);
		} else if (index === 77) {
			lines.push(
				JSON.stringify({
					type: "message",
					timestamp,
					message: { role: "user", content: [{ type: "text", text: MIDDLE }] },
				}),
			);
		} else if (index === 152) {
			lines.push(JSON.stringify({ type: "compaction", id: "compact-1", summary: "earlier turns archived", timestamp }));
		} else if (index === 153) {
			lines.push(
				JSON.stringify({
					type: "message",
					timestamp,
					message: { role: "user", content: [{ type: "text", text: LAST }] },
				}),
			);
		} else if (index === 154) {
			lines.push(
				JSON.stringify({
					type: "message",
					timestamp,
					message: { role: "assistant", model: "demo/model", content: [{ type: "text", text: ANSWER }] },
				}),
			);
		} else if (index % 6 === 0) {
			lines.push(
				JSON.stringify({
					type: "message",
					timestamp,
					message: { role: "user", content: [{ type: "text", text: `user message ${index}` }] },
				}),
			);
		} else if (index === 10 || index === 80 || index === 140) {
			const huge = "tool-output-line\n".repeat(100_000);
			lines.push(
				JSON.stringify({
					type: "message",
					timestamp,
					message: {
						role: "toolResult",
						toolCallId: `call-${index}`,
						toolName: "bash",
						content: [{ type: "text", text: huge }],
						details: { diff: huge },
					},
				}),
			);
		} else if (index % 6 === 3) {
			lines.push(
				JSON.stringify({
					type: "message",
					timestamp,
					message: {
						role: "toolResult",
						toolCallId: `call-${index}`,
						toolName: "bash",
						content: [{ type: "text", text: `tool output ${index}` }],
					},
				}),
			);
		} else {
			lines.push(
				JSON.stringify({
					type: "message",
					timestamp,
					message: { role: "assistant", model: "demo/model", content: [{ type: "text", text: `assistant message ${index}` }] },
				}),
			);
		}
	}
	writeFileSync(join(bucket, "long-155.jsonl"), `${lines.join("\n")}\n`);
	writeFileSync(
		join(bucket, "older-session.jsonl"),
		`${[
			JSON.stringify({ type: "session", version: 3, id: "older", cwd: CWD, timestamp: "2026-12-01T10:00:00.000Z" }),
			JSON.stringify({
				type: "message",
				timestamp: "2026-12-01T10:00:00.000Z",
				message: { role: "user", content: [{ type: "text", text: "Older session prompt" }] },
			}),
		].join("\n")}\n`,
	);
}

async function pageUpUntil(app: PtySession, needle: string, attempts = 30): Promise<string[]> {
	let screen = await app.lines();
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		if (screen.some((line) => line.includes(needle))) return screen;
		await app.key("pageup");
		await sleep(40);
		screen = await app.lines();
	}
	return screen;
}

test("sessions PTY: 155 сообщений с компакцией и длинными тулзами сохраняются после -c и в /sessions", { timeout: 120_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-long-session-"));
	buildLongSession(root);
	const boot = () =>
		startPty({
			cols: 120,
			rows: 40,
			cwd: CWD,
			delayScale: 0.1,
			args: ["--continue"],
			extraEnv: { PI_CODING_AGENT_DIR: root },
		});
	try {
		for (let round = 1; round <= 2; round += 1) {
			const app = boot();
			try {
				await app.waitForText("MCP:", 20_000);
				const screen = await app.waitForText(ANSWER, 20_000);
				assert.ok(screen.some((line) => line.includes(LAST)), `round ${round}: последний user-ход виден`);
				const middle = await pageUpUntil(app, MIDDLE);
				assert.ok(middle.some((line) => line.includes(MIDDLE)), `round ${round}: средний user-ход в ScrollBox\n${middle.join("\n")}`);
				const up = await pageUpUntil(app, FIRST);
				assert.ok(up.some((line) => line.includes(FIRST)), `round ${round}: первый user-ход в ScrollBox\n${up.join("\n")}`);
				await app.writeRaw("/sessions\r");
				const list = await app.waitFor(
					(lines) => lines.some((line) => line.includes("Sessions")) && lines.some((line) => line.includes("155-message session")),
					10_000,
				);
				assert.ok(list.some((line) => line.includes("Older session prompt")), `round ${round}: старая сессия в /sessions\n${list.join("\n")}`);
			} finally {
				await app.close();
			}
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
