import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { encodeSessionCwd } from "../src/features/management/services/session-store.ts";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));
const SEQ_LINES = 300;

function buildSession(root: string): void {
	const bucket = join(root, "sessions", encodeSessionCwd(CWD));
	mkdirSync(bucket, { recursive: true });
	const timestamp = "2026-12-16T10:00:00.000Z";
	const code = Array.from({ length: SEQ_LINES }, (_, index) => `SEQ-${String(index).padStart(3, "0")}`).join("\n");
	const lines = [
		JSON.stringify({ type: "session", version: 3, id: "page-scroll", cwd: CWD, timestamp }),
		JSON.stringify({
			type: "message",
			timestamp,
			message: { role: "user", content: [{ type: "text", text: "HISTORY-TOP-MARKER" }] },
		}),
		JSON.stringify({
			type: "message",
			timestamp,
			message: { role: "assistant", model: "demo/demo-model", content: [{ type: "text", text: "intro answer" }] },
		}),
		JSON.stringify({
			type: "message",
			timestamp,
			message: { role: "assistant", model: "demo/demo-model", content: [{ type: "text", text: `\`\`\`\n${code}\n\`\`\`` }] },
		}),
	];
	writeFileSync(join(bucket, "page-scroll.jsonl"), `${lines.join("\n")}\n`, "utf8");
}

function seqRange(lines: readonly string[]): { min: number; max: number; count: number } | undefined {
	const values: number[] = [];
	for (const line of lines) {
		const match = /\bSEQ-(\d{3})\b/.exec(line);
		if (match) values.push(Number(match[1]));
	}
	if (values.length === 0) return undefined;
	return { min: Math.min(...values), max: Math.max(...values), count: values.length };
}

/** Прежний полный page-step ленты: viewport - 1 (не меньше 10 строк). */
function oldPageStep(viewport: number): number {
	return Math.max(10, viewport - 1);
}

function halfPageStep(viewport: number): number {
	return Math.max(1, Math.floor(oldPageStep(viewport) / 2));
}

/** Высота ленты: до верхней линии композера, без строки «↓ New output». */
function transcriptViewport(lines: readonly string[]): number {
	const ruleRow = lines.findIndex((line) => /^─{20,}$/.test(line));
	assert.ok(ruleRow > 0, lines.join("\n"));
	const dockRows = lines.slice(0, ruleRow).filter((line) => line.includes("↓ New output")).length;
	return ruleRow - dockRows;
}

test("PTY лента: plain PageUp/PageDown — половина страницы, Shift — прежний полный шаг, границы clamp", { timeout: 120_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-page-scroll-"));
	buildSession(root);
	const app = startPty({
		cols: 100,
		rows: 50,
		cwd: CWD,
		delayScale: 0.1,
		args: ["--continue"],
		extraEnv: { PI_CODING_AGENT_DIR: root },
	});
	try {
		await app.waitForText("MCP:", 20_000);
		await app.waitForText("SEQ-299", 20_000);
		// Notice «Session: … history from disk» исчезает через 3s и меняет высоту вьюпорта.
		const initial = await app.waitFor((lines) => !lines.some((line) => line.includes("history from disk")), 8_000);
		const bottom = seqRange(initial);
		assert.ok(bottom, "SEQ-блок должен занимать вьюпорт внизу");
		assert.equal(bottom.max, SEQ_LINES - 1);
		const viewport = transcriptViewport(initial);
		const full = oldPageStep(viewport);
		const half = halfPageStep(viewport);
		assert.ok(full > 10 && half * 2 <= full, `viewport=${viewport}`);

		// Shift+PageUp от низа: ровно старый полный page-step.
		await app.key("shift+pageup");
		const afterFull = await app.waitFor((lines) => {
			const range = seqRange(lines);
			return range !== undefined && range.min === bottom.min - full;
		}, 5_000);
		const pending = seqRange(afterFull)!;
		const pendingViewport = transcriptViewport(afterFull);
		const pendingFull = oldPageStep(pendingViewport);
		const pendingHalf = halfPageStep(pendingViewport);
		assert.equal(bottom.min - pending.min, full);
		assert.equal(pendingViewport, viewport - 1);

		// После появления «↓ New output» вьюпорт короче на строку: plain — половина нового шага.
		await app.key("pagedown");
		await app.waitFor((lines) => seqRange(lines)?.min === pending.min + pendingHalf, 5_000);
		await app.key("pageup");
		await app.waitFor((lines) => seqRange(lines)?.min === pending.min, 5_000);
		await app.key("shift+pagedown");
		const afterShiftDown = await app.waitFor((lines) => {
			const range = seqRange(lines);
			return range !== undefined && range.min === pending.min + pendingFull;
		}, 5_000);
		assert.equal(seqRange(afterShiftDown)!.min - pending.min, pendingFull);
		await app.key("shift+pageup");
		await app.waitFor((lines) => seqRange(lines)?.min === pending.min, 5_000);

		// Верхняя граница: PageUp и Shift+PageUp не уходят выше начала ленты.
		for (let attempt = 0; attempt < 25; attempt += 1) await app.key("pageup");
		const top = await app.waitFor((lines) => lines.some((line) => line.includes("HISTORY-TOP-MARKER")), 5_000);
		await app.key("pageup");
		assert.deepEqual(await app.lines(), top);
		await app.key("shift+pageup");
		assert.deepEqual(await app.lines(), top);

		// Нижняя граница: PageDown и Shift+PageDown не уходят ниже конца ленты.
		await app.key("end");
		const atEnd = await app.waitFor(
			(lines) => seqRange(lines)?.max === SEQ_LINES - 1 && !lines.some((line) => line.includes("↓ New output")),
			5_000,
		);
		await app.key("pagedown");
		assert.deepEqual(await app.lines(), atEnd);
		await app.key("shift+pagedown");
		assert.deepEqual(await app.lines(), atEnd);
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});
