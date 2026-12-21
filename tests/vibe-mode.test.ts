import assert from "node:assert/strict";
import test from "node:test";
import vibeModeExtension from "../src/backend/vibe-mode-extension.ts";
import type { WorkerChild, WorkerSpawner } from "../src/backend/vibe-worker-runtime.ts";
import { startPty } from "./harness/pty.ts";

type Ctx = { agent?: { kind?: string } };
type ToolResult = { content: { type: string; text: string }[]; details?: unknown; isError?: boolean };
type ToolDef = {
	name: string;
	execute: (toolCallId: string, params: unknown, signal: AbortSignal, onUpdate: unknown, ctx?: Ctx) => Promise<ToolResult>;
};

class Emitter {
	private readonly listeners = new Map<string, Set<(...args: never[]) => void>>();

	on(event: string, listener: (...args: never[]) => void): this {
		const set = this.listeners.get(event) ?? new Set();
		set.add(listener);
		this.listeners.set(event, set);
		return this;
	}

	emit(event: string, ...args: unknown[]): void {
		for (const listener of [...(this.listeners.get(event) ?? [])]) {
			(listener as unknown as (...values: unknown[]) => void)(...args);
		}
	}
}

class FakeChild implements WorkerChild {
	pid = 321;
	killed = false;
	exitCode: number | null = null;
	readonly written: string[] = [];
	readonly killSignals: string[] = [];
	readonly stdout = new Emitter();
	readonly stderr = new Emitter();
	readonly stdin = {
		writable: true,
		destroyed: false,
		write: (chunk: string): boolean => {
			this.written.push(chunk);
			return true;
		},
	};
	private readonly events = new Emitter();

	on(event: string, listener: (...args: never[]) => void): unknown {
		return this.events.on(event, listener);
	}

	sendFrame(frame: Record<string, unknown>): void {
		this.stdout.emit("data", `${JSON.stringify(frame)}\n`);
	}

	kill(signal?: NodeJS.Signals | string): boolean {
		this.killed = true;
		const reason = String(signal ?? "SIGTERM");
		this.killSignals.push(reason);
		this.exitCode = null;
		this.events.emit("exit", null, reason);
		return true;
	}

	frames(): Record<string, unknown>[] {
		return this.written
			.join("")
			.split("\n")
			.filter((line) => line.trim())
			.map((line) => JSON.parse(line) as Record<string, unknown>);
	}
}

function createMockPi(initialTools = ["read", "edit", "bash"]) {
	const tools = new Map<string, ToolDef>();
	const handlers = new Map<string, ((event: unknown, ctx?: Ctx) => unknown)[]>();
	let commandHandler: ((args: string) => void | Promise<void>) | undefined;
	let active = [...initialTools];
	const setCalls: string[][] = [];
	const pi = {
		registerCommand(name: string, options: { handler: (args: string) => void | Promise<void> }) {
			if (name === "vibe") commandHandler = options.handler;
		},
		registerTool(definition: ToolDef) {
			tools.set(definition.name, definition);
		},
		on(event: string, handler: (event: unknown, ctx?: Ctx) => unknown) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
		},
		getActiveTools: async () => [...active],
		setActiveTools: async (names: string[]) => {
			active = [...names];
			setCalls.push([...names]);
		},
	};
	return {
		pi,
		tools,
		handlers,
		setCalls,
		active: () => [...active],
		command: (args: string) => commandHandler!(args),
		emit: async (event: string, payload?: unknown, ctx?: Ctx) => {
			for (const handler of handlers.get(event) ?? []) await handler(payload, ctx);
		},
	};
}

function makeFakeSpawner() {
	const children: FakeChild[] = [];
	const spawn: WorkerSpawner = () => {
		const child = new FakeChild();
		children.push(child);
		return child;
	};
	return { children, spawn };
}

const signal = new AbortController().signal;

test("vibe extension: промпт директора только для main, инструменты не фильтруются", async () => {
	const mock = createMockPi();
	vibeModeExtension(mock.pi);
	assert.ok(mock.command);
	assert.equal(mock.handlers.get("tool_call"), undefined);
	await mock.command("on");
	const start = await mock.handlers.get("before_agent_start")![0]({ systemPrompt: ["base"] }, { agent: { kind: "main" } });
	assert.ok(start && typeof start === "object" && "systemPrompt" in start);
	const rawPrompt = (start as { systemPrompt: unknown }).systemPrompt;
	assert.ok(Array.isArray(rawPrompt));
	const prompt = rawPrompt.map(String).join(" ");
	assert.match(prompt, /Vibe mode ON/);
	assert.match(prompt, /vibe_spawn/);
	assert.match(prompt, /vibe_wait/);
	assert.match(prompt, /including `read`, `edit`, and `bash`/);
	assert.match(prompt, /task/);
	assert.doesNotMatch(prompt, /NEVER edit files/);
	assert.match(prompt, /<\/vibe-mode>/);
	assert.equal(await mock.handlers.get("before_agent_start")![0]({ systemPrompt: ["base"] }, { agent: { kind: "sub" } }), undefined);
	await mock.command("off");
	assert.equal(await mock.handlers.get("before_agent_start")![0]({ systemPrompt: ["base"] }, { agent: { kind: "main" } }), undefined);
});

test("vibe extension: регистрирует 5 tools, disabled execute, active tools сохраняются и восстанавливаются", async () => {
	const { children, spawn } = makeFakeSpawner();
	const mock = createMockPi();
	vibeModeExtension(mock.pi, { spawn, env: { OMP_BIN: "/bin/omp" } as NodeJS.ProcessEnv });
	for (const name of ["vibe_spawn", "vibe_send", "vibe_wait", "vibe_kill", "vibe_list"]) {
		assert.ok(mock.tools.has(name), `missing tool ${name}`);
	}
	const spawnTool = mock.tools.get("vibe_spawn")!;
	const disabled = await spawnTool.execute("call-1", { instruction: "do work" }, signal, undefined, { agent: { kind: "main" } });
	assert.equal(disabled.isError, true);
	assert.equal(disabled.content[0].text, "Vibe mode is not active.");
	assert.equal(children.length, 0);
	for (const name of ["vibe_send", "vibe_wait", "vibe_kill", "vibe_list"]) {
		const result = await mock.tools.get(name)!.execute("call-disabled", {}, signal, undefined, { agent: { kind: "main" } });
		assert.equal(result.content[0].text, "Vibe mode is not active.");
		assert.equal(children.length, 0);
	}

	assert.deepEqual(mock.active(), ["read", "edit", "bash"]);
	await mock.command("on");
	assert.deepEqual(mock.active(), ["read", "edit", "bash", "vibe_spawn", "vibe_send", "vibe_wait", "vibe_kill", "vibe_list"]);
	await mock.command("off");
	assert.deepEqual(mock.active(), ["read", "edit", "bash"]);
	assert.ok(mock.setCalls.length >= 2);

	await mock.command("on");
	const started = await spawnTool.execute("call-2", { instruction: "brief", name: "alpha", flavor: "fast" }, signal, undefined, { agent: { kind: "main" } });
	assert.equal(started.isError, undefined);
	assert.match(started.content[0].text, /alpha/);
	assert.match(started.content[0].text, /flavor fast/);
	assert.match(started.content[0].text, /status=starting/);
	assert.equal(children.length, 1);
	const negotiate = children[0].frames()[0];
	assert.deepEqual(negotiate, { type: "negotiate_protocol", protocolVersion: 2 });

	children[0].sendFrame({ type: "ready" });
	const listed = await mock.tools.get("vibe_list")!.execute("call-3", {}, signal, undefined, { agent: { kind: "main" } });
	assert.match(listed.content[0].text, /id=vibe-1/);
	assert.match(listed.content[0].text, /status=running/);
	const steered = await mock.tools.get("vibe_send")!.execute("call-4", { worker: "alpha", message: "focus" }, signal, undefined, {});
	assert.match(steered.content[0].text, /Steered/);
	assert.equal(children[0].frames().at(-1)?.type, "steer");
	const invalid = await spawnTool.execute("call-5", { instruction: "x", flavor: "turbo" }, signal, undefined, {});
	assert.equal(invalid.isError, true);
	assert.match(invalid.content[0].text, /Invalid flavor/);

	await mock.emit("session_switch");
	assert.equal(children[0].killed, true);
	assert.ok(children[0].killSignals.includes("SIGTERM"));
	assert.deepEqual(mock.active(), ["read", "edit", "bash"]);
	const afterSwitch = await mock.tools.get("vibe_list")!.execute("call-6", {}, signal, undefined, {});
	assert.equal(afterSwitch.content[0].text, "Vibe mode is not active.");
});

test("vibe extension: session_clear и vibe_kill завершают worker-процессы", async () => {
	const { children, spawn } = makeFakeSpawner();
	const mock = createMockPi();
	vibeModeExtension(mock.pi, { spawn, env: { OMP_BIN: "/bin/omp" } as NodeJS.ProcessEnv });
	await mock.command("on");
	const spawnTool = mock.tools.get("vibe_spawn")!;
	await spawnTool.execute("c1", { instruction: "one", name: "one" }, signal, undefined, {});
	children[0].sendFrame({ type: "ready" });
	const killed = await mock.tools.get("vibe_kill")!.execute("c2", { worker: "one" }, signal, undefined, {});
	assert.equal(killed.isError, undefined);
	assert.match(killed.content[0].text, /killed=true/);
	assert.equal(children[0].killed, true);
	const empty = await mock.tools.get("vibe_list")!.execute("c3", {}, signal, undefined, {});
	assert.equal(empty.content[0].text, "No vibe workers.");

	await spawnTool.execute("c4", { instruction: "two", name: "two" }, signal, undefined, {});
	children[1].sendFrame({ type: "ready" });
	await mock.emit("session_clear");
	assert.equal(children[1].killed, true);
	assert.deepEqual(mock.active(), ["read", "edit", "bash"]);
});

test("vibe extension: без get/setActiveTools не падает и регистрирует tools", async () => {
	const registered: string[] = [];
	let commandHandler: ((args: string) => void | Promise<void>) | undefined;
	const pi = {
		registerCommand(_name: string, options: { handler: (args: string) => void | Promise<void> }) {
			commandHandler = options.handler;
		},
		registerTool(definition: { name: string }) {
			registered.push(definition.name);
		},
		on() {},
	};
	vibeModeExtension(pi);
	assert.deepEqual(registered.sort(), ["vibe_kill", "vibe_list", "vibe_send", "vibe_spawn", "vibe_wait"]);
	await commandHandler!("on");
	await commandHandler!("off");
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
