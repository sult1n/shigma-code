import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import planModeExtension from "../src/backend/plan-mode-extension.ts";
import { startPty } from "./harness/pty.ts";

test("fallback extension: plan mode добавляет промпт и не трогает инструменты", async () => {
	const handlers = new Map<string, (event: unknown) => unknown>();
	let commandHandler: ((args: string) => void | Promise<void>) | undefined;
	const pi = {
		registerCommand(name: string, options: { handler: (args: string) => void | Promise<void> }) {
			if (name === "plan") commandHandler = options.handler;
		},
		on(event: string, handler: (event: unknown) => unknown) {
			handlers.set(event, handler);
		},
	};
	planModeExtension(pi);
	assert.ok(commandHandler);
	assert.equal(handlers.get("tool_call"), undefined);
	assert.equal(handlers.get("before_agent_start")?.({ systemPrompt: ["base"] }), undefined);
	await commandHandler!("on");
	const start = handlers.get("before_agent_start")?.({ systemPrompt: ["base"] });
	assert.ok(start && typeof start === "object" && "systemPrompt" in start);
	assert.match(String(start.systemPrompt), /Plan mode is active/);
	assert.match(String(start.systemPrompt), /do not create, edit, delete, rename, or overwrite files/);
	await commandHandler!("off");
	assert.equal(handlers.get("before_agent_start")?.({ systemPrompt: ["base"] }), undefined);
});

test("PTY: /plan <task> включает plan mode и отправляет задачу", { timeout: 40_000 }, async () => {
	const app = startPty({ cols: 110, rows: 34, cwd: process.cwd(), delayScale: 0.1 });
	try {
		await app.waitForText("Read", 20_000);
		await app.type("/plan inspect the session picker");
		await app.key("enter");
		const screen = await app.waitFor(
			(lines) => lines.some((line) => line.includes(">> plan mode")) && lines.some((line) => line.includes("inspect the session picker")),
			20_000,
		);
		assert.ok(screen.some((line) => line.includes(">> plan mode")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("PTY: plan approval показывает preview плана и отправляет выбранную опцию", { timeout: 40_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-plan-approval-"));
	const log = join(root, "responses.jsonl");
	const app = startPty({
		cols: 120,
		rows: 36,
		cwd: process.cwd(),
		delayScale: 0.1,
		extraEnv: { SHIGMA_MOCK_ASK: "approval", SHIGMA_MOCK_ASK_LOG: log },
	});
	try {
		const screen = await app.waitForText("Approve plan", 20_000);
		const text = screen.join("\n");
		assert.match(text, /plan approval/);
		assert.match(text, /Approve and execute/);
		assert.match(text, /Refine plan/);
		assert.match(text, /Plan · \/tmp\/live-plan-work\/PLAN\.md/);
		assert.match(text, /Switch plan mode to native omp/);

		// initialIndex=1 — Enter выбирает Refine plan, а не Approve.
		await app.key("enter");
		await app.waitFor(() => {
			try {
				return readFileSync(log, "utf8").includes('"value":"Refine plan"');
			} catch {
				return false;
			}
		}, 10_000);
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});
