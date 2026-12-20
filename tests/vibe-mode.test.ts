import assert from "node:assert/strict";
import test from "node:test";
import vibeModeExtension from "../src/backend/vibe-mode-extension.ts";
import { startPty } from "./harness/pty.ts";

test("vibe extension: промпт директора только для main, инструменты не меняются", async () => {
	type Ctx = { agent?: { kind?: string } };
	const handlers = new Map<string, (event: unknown, ctx?: Ctx) => unknown>();
	let commandHandler: ((args: string) => void | Promise<void>) | undefined;
	const pi = {
		registerCommand(name: string, options: { handler: (args: string) => void | Promise<void> }) {
			if (name === "vibe") commandHandler = options.handler;
		},
		on(event: string, handler: (event: unknown, ctx?: Ctx) => unknown) {
			handlers.set(event, handler);
		},
	};
	vibeModeExtension(pi);
	assert.ok(commandHandler);
	assert.equal(handlers.get("tool_call"), undefined);
	await commandHandler!("on");
	const start = handlers.get("before_agent_start")?.({ systemPrompt: ["base"] }, { agent: { kind: "main" } });
	assert.ok(start && typeof start === "object" && "systemPrompt" in start);
	assert.match(String(start.systemPrompt), /Vibe mode ON/);
	assert.equal(handlers.get("before_agent_start")?.({ systemPrompt: ["base"] }, { agent: { kind: "sub" } }), undefined);
	await commandHandler!("off");
	assert.equal(handlers.get("before_agent_start")?.({ systemPrompt: ["base"] }, { agent: { kind: "main" } }), undefined);
});

test("PTY mock: /vibe включает и выключает индикатор, /vibe <task> отправляет задачу", { timeout: 40_000 }, async () => {
	const app = startPty({ cols: 120, rows: 34, cwd: process.cwd(), delayScale: 0.1 });
	try {
		await app.waitForText("Read", 20_000);
		await app.type("/vibe");
		await app.key("enter");
		const on = await app.waitForText(">> vibe mode", 15_000);
		assert.ok(on.some((line) => line.includes(">> vibe mode")));
		await app.type("/vibe off");
		await app.key("enter");
		await app.waitFor((lines) => !lines.some((line) => line.includes(">> vibe mode")), 15_000);
		await app.type("/vibe delegate the refactor");
		await app.key("enter");
		const task = await app.waitFor(
			(lines) => lines.some((line) => line.includes(">> vibe mode")) && lines.some((line) => line.includes("delegate the refactor")),
			15_000,
		);
		assert.ok(task.some((line) => line.includes(">> vibe mode")), task.join("\n"));
	} finally {
		await app.close();
	}
});
