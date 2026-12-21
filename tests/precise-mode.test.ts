import assert from "node:assert/strict";
import test from "node:test";
import preciseModeExtension from "../src/backend/precise-mode-extension.ts";
import { startPty } from "./harness/pty.ts";

test("precise extension: prompt-only, без tool_call, сброс на смене/очистке сессии", async () => {
	const handlers = new Map<string, (event: unknown) => unknown>();
	let commandHandler: ((args: string) => void | Promise<void>) | undefined;
	const pi = {
		registerCommand(name: string, options: { handler: (args: string) => void | Promise<void> }) {
			if (name === "precise") commandHandler = options.handler;
		},
		on(event: string, handler: (event: unknown) => unknown) {
			handlers.set(event, handler);
		},
	};
	preciseModeExtension(pi);
	assert.ok(commandHandler);
	assert.equal(handlers.get("tool_call"), undefined);
	assert.equal(handlers.get("before_agent_start")?.({ systemPrompt: ["base"] }), undefined);

	await commandHandler!("on");
	const start = handlers.get("before_agent_start")?.({ systemPrompt: ["base"] });
	assert.ok(start && typeof start === "object" && "systemPrompt" in start);
	assert.match(String(start.systemPrompt), /Precise mode is active/);
	assert.match(String(start.systemPrompt), /verify assumptions/);

	await commandHandler!("off");
	assert.equal(handlers.get("before_agent_start")?.({ systemPrompt: ["base"] }), undefined);

	await commandHandler!("toggle");
	assert.ok(handlers.get("before_agent_start")?.({ systemPrompt: ["base"] }));
	handlers.get("session_switch")?.({});
	assert.equal(handlers.get("before_agent_start")?.({ systemPrompt: ["base"] }), undefined);

	await commandHandler!("on");
	handlers.get("session_clear")?.({});
	assert.equal(handlers.get("before_agent_start")?.({ systemPrompt: ["base"] }), undefined);
});

test("PTY mock: /precise включает индикатор, off выключает, <task> отправляет задачу", { timeout: 40_000 }, async () => {
	const app = startPty({ cols: 120, rows: 34, cwd: process.cwd(), delayScale: 0.1 });
	try {
		await app.waitForText("Read", 20_000);
		await app.type("/precise");
		await app.key("enter");
		const on = await app.waitForText(">> precise mode", 15_000);
		assert.ok(on.some((line) => line.includes(">> precise mode")));

		await app.type("/precise off");
		await app.key("enter");
		await app.waitFor((lines) => !lines.some((line) => line.includes(">> precise mode")), 15_000);

		await app.type("/precise verify the parser fix");
		await app.key("enter");
		const task = await app.waitFor(
			(lines) => lines.some((line) => line.includes(">> precise mode")) && lines.some((line) => line.includes("verify the parser fix")),
			15_000,
		);
		assert.ok(task.some((line) => line.includes(">> precise mode")), task.join("\n"));
	} finally {
		await app.close();
	}
});
