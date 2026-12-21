import assert from "node:assert/strict";
import test from "node:test";
import {
	extractMessageText,
	isTerminalAgentEnd,
	messageErrorText,
	normalizeFlavor,
	parseRpcLine,
	promptResultError,
	resolveOmpExecutable,
	resolveWorkerSessionDir,
	splitRpcLines,
	truncateOutput,
	VibeWorkerRuntime,
	type WorkerChild,
	type WorkerSpawner,
} from "../vibe-worker-runtime.ts";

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
	pid: number | undefined;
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

	constructor(pid = 4242) {
		this.pid = pid;
	}

	on(event: string, listener: (...args: never[]) => void): unknown {
		return (this.events as Emitter).on(event, listener);
	}

	private readonly events = new Emitter();

	sendFrame(frame: Record<string, unknown>): void {
		this.stdout.emit("data", `${JSON.stringify(frame)}\n`);
	}

	sendData(chunk: string): void {
		this.stdout.emit("data", chunk);
	}

	emitExit(code: number | null = 0, signal: string | null = null): void {
		this.exitCode = code;
		this.events.emit("exit", code, signal);
	}

	kill(signal?: NodeJS.Signals | string): boolean {
		this.killed = true;
		this.killSignals.push(String(signal ?? "SIGTERM"));
		this.emitExit(null, String(signal ?? "SIGTERM"));
		return true;
	}

	frames(): Record<string, unknown>[] {
		return this.written
			.join("")
			.split("\n")
			.filter((line) => line.trim().length > 0)
			.map((line) => JSON.parse(line) as Record<string, unknown>);
	}
}

type Harness = {
	runtime: VibeWorkerRuntime;
	children: FakeChild[];
	spawned: { command: string; args: string[]; options: { cwd: string; env: NodeJS.ProcessEnv } }[];
};

function makeHarness(): Harness {
	const children: FakeChild[] = [];
	const spawned: Harness["spawned"] = [];
	const spawn: WorkerSpawner = (command, args, options) => {
		const child = new FakeChild(1000 + children.length);
		children.push(child);
		spawned.push({ command, args, options: { cwd: options.cwd, env: options.env } });
		return child;
	};
	const runtime = new VibeWorkerRuntime({
		spawn,
		cwd: "/work",
		env: { OMP_BIN: "/bin/omp", FOO: "bar", PI_CODING_AGENT_DIR: "/agent" } as NodeJS.ProcessEnv,
		readyTimeoutMs: 0,
		killTimeoutMs: 50,
	});
	return { runtime, children, spawned };
}

function assistantFrame(text: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
	return { type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], ...extra } };
}

test("vibe runtime helpers: protocol parsing, text extraction, errors, executable resolution", () => {
	assert.deepEqual(splitRpcLines("{\"a\":1}", "\n{\"b\":2}\n"), { lines: ["{\"a\":1}", "{\"b\":2}"], rest: "" });
	assert.deepEqual(parseRpcLine("{\"type\":\"ready\"}"), { type: "ready" });
	assert.equal(parseRpcLine("not json"), undefined);
	assert.equal(extractMessageText({ role: "assistant", content: [{ type: "text", text: "hi" }, { type: "thinking", thinking: "x" }, { type: "text", text: " there" }] }), "hi there");
	assert.equal(extractMessageText({ content: "plain" }), "plain");
	assert.equal(isTerminalAgentEnd({ type: "agent_end", isTerminal: true }), true);
	assert.equal(isTerminalAgentEnd({ type: "agent_end", isTerminal: false }), false);
	assert.equal(isTerminalAgentEnd({ type: "agent_end", willRetry: true }), false);
	assert.equal(messageErrorText({ role: "assistant", stopReason: "error", errorMessage: "boom" }), "boom");
	assert.equal(messageErrorText({ role: "assistant", stopReason: "stop" }), undefined);
	assert.equal(promptResultError({ type: "prompt_result", error: { message: "bad" } }), "bad");
	assert.equal(promptResultError({ type: "prompt_result", status: "completed" }), undefined);
	assert.equal(normalizeFlavor(undefined), "good");
	assert.equal(normalizeFlavor("fast"), "fast");
	assert.throws(() => normalizeFlavor("turbo"), /Invalid flavor/);
	assert.equal(resolveOmpExecutable({ OMP_BIN: "/custom/omp" }, "/usr/bin/node"), "/custom/omp");
	assert.equal(resolveOmpExecutable({}, "/home/u/.local/bin/omp"), "/home/u/.local/bin/omp");
	assert.equal(resolveOmpExecutable({}, "/usr/bin/node"), "omp");
	assert.equal(resolveWorkerSessionDir({ PI_CODING_AGENT_DIR: "/agent" }, "/home/u"), "/agent/vibe-sessions");
	assert.equal(resolveWorkerSessionDir({}, "/home/u"), "/home/u/.omp/agent/vibe-sessions");
	assert.match(truncateOutput("x".repeat(20), 10), /^\[truncated\]\nx{10}$/);
	assert.equal(truncateOutput("short", 10), "short");
});

test("vibe runtime: spawn negotiates, runs consecutive turns in one process, steers busy worker", async () => {
	const { runtime, children, spawned } = makeHarness();
	const snap = runtime.spawn({ instruction: "first brief", flavor: "fast", name: "alpha" });
	assert.equal(snap.id, "vibe-1");
	assert.equal(snap.name, "alpha");
	assert.equal(snap.flavor, "fast");
	assert.equal(snap.status, "starting");
	assert.equal(children.length, 1);
	const child = children[0];
	assert.equal(spawned[0].command, "/bin/omp");
	assert.deepEqual(spawned[0].args, ["--mode", "rpc-ui", "--session-dir", "/agent/vibe-sessions"]);
	assert.equal(spawned[0].options.cwd, "/work");
	assert.equal(spawned[0].options.env.PI_NO_TITLE, "1");
	assert.equal(spawned[0].options.env.FOO, "bar");
	const initialFrames = child.frames();
	assert.deepEqual(initialFrames[0], { type: "negotiate_protocol", protocolVersion: 2 });
	assert.equal(initialFrames.some((frame) => frame.type === "prompt"), false);

	child.sendFrame({ type: "ready" });
	const prompt1 = child.frames().find((frame) => frame.type === "prompt");
	assert.equal(prompt1?.message, "first brief");
	assert.equal(typeof prompt1?.id, "string");
	assert.equal(runtime.list()[0].status, "running");
	assert.equal(runtime.list()[0].currentRunningTurn, "turn-1");

	const steer = runtime.send("alpha", "please focus on tests");
	assert.equal(steer.action, "steered");
	assert.equal(steer.status, "running");
	const steerFrame = child.frames().at(-1);
	assert.equal(steerFrame?.type, "steer");
	assert.equal(steerFrame?.message, "please focus on tests");
	assert.equal(child.frames().filter((frame) => frame.type === "prompt").length, 1);

	child.sendFrame(assistantFrame("first answer"));
	assert.equal(runtime.list()[0].lastOutput, "first answer");
	child.sendFrame({ type: "agent_end", messages: [{ role: "assistant", content: [{ type: "text", text: "first answer" }] }], isTerminal: true });
	child.sendFrame({ type: "prompt_result", id: prompt1?.id, agentInvoked: true, status: "completed", sessionSettled: true });
	child.sendFrame({ type: "session_settled" });
	const waited = await runtime.wait({ timeoutSeconds: 1 });
	assert.equal(waited.timedOut, false);
	assert.equal(waited.workers[0].status, "idle");
	assert.equal(waited.workers[0].currentRunningTurn, null);
	assert.equal(waited.workers[0].lastOutput, "first answer");

	const second = runtime.send("vibe-1", "second brief");
	assert.equal(second.action, "prompted");
	const prompts = child.frames().filter((frame) => frame.type === "prompt");
	assert.equal(prompts.length, 2);
	assert.equal(prompts[1].message, "second brief");
	assert.notEqual(prompts[1].id, prompts[0].id);
	child.sendData(`${JSON.stringify(assistantFrame("second answer"))}\n`);
	child.sendFrame({ type: "agent_end", messages: [], isTerminal: true });
	child.sendFrame({ type: "prompt_result", id: prompts[1].id, agentInvoked: true, status: "completed" });
	const secondWait = await runtime.wait({ workers: ["alpha"], timeoutSeconds: 1 });
	assert.equal(secondWait.workers[0].lastOutput, "second answer");
	assert.equal(children.length, 1, "worker process is reused across turns");
	assert.ok(runtime.history("alpha").some((entry) => entry.role === "assistant" && entry.text === "second answer"));
	assert.throws(() => runtime.spawn({ instruction: "dup", name: "alpha" }), /already in use/);
	assert.throws(() => runtime.spawn({ instruction: "x", flavor: "turbo" }), /Invalid flavor/);
	assert.throws(() => runtime.spawn({ instruction: "  " }), /instruction is required/);
	assert.throws(() => runtime.send("missing", "hi"), /Unknown worker/);
	await runtime.stopAll();
});

test("vibe runtime: late session_settled from previous turn does not complete the next turn", async () => {
	const { runtime, children } = makeHarness();
	runtime.spawn({ instruction: "first brief", name: "alpha" });
	const child = children[0];
	child.sendFrame({ type: "ready" });
	const prompt1 = child.frames().find((frame) => frame.type === "prompt");
	assert.equal(typeof prompt1?.id, "string");

	child.sendFrame(assistantFrame("first answer"));
	child.sendFrame({ type: "agent_end", messages: [{ role: "assistant", content: [{ type: "text", text: "first answer" }] }], isTerminal: true });
	const first = await runtime.wait({ timeoutSeconds: 1 });
	assert.equal(first.workers[0].lastOutput, "first answer");

	// Next turn is sent while prompt_result/session_settled of turn 1 are still in flight.
	const second = runtime.send("vibe-1", "second brief");
	assert.equal(second.action, "prompted");
	const prompts = child.frames().filter((frame) => frame.type === "prompt");
	assert.equal(prompts.length, 2);
	child.sendFrame({ type: "prompt_result", id: prompt1?.id, agentInvoked: true, status: "completed", sessionSettled: true });
	child.sendFrame({ type: "session_settled" });

	const stillRunning = await runtime.wait({ timeoutSeconds: 0 });
	assert.equal(stillRunning.timedOut, true);
	assert.equal(stillRunning.workers[0].currentRunningTurn, "turn-2");
	assert.equal(stillRunning.workers[0].status, "running");

	child.sendFrame(assistantFrame("second answer"));
	child.sendFrame({ type: "agent_end", messages: [], isTerminal: true });
	child.sendFrame({ type: "prompt_result", id: prompts[1].id, agentInvoked: true, status: "completed" });
	const secondWait = await runtime.wait({ timeoutSeconds: 1 });
	assert.equal(secondWait.timedOut, false);
	assert.equal(secondWait.workers[0].lastOutput, "second answer");
	assert.equal(secondWait.workers[0].turns, 2);
	await runtime.stopAll();
});

test("vibe runtime: wait timeout, error frames, process exit and kill remove active worker", async () => {
	const { runtime, children } = makeHarness();
	runtime.spawn({ instruction: "work", flavor: "good" });
	const child = children[0];
	child.sendFrame({ type: "ready" });
	const timed = await runtime.wait({ timeoutSeconds: 0 });
	assert.equal(timed.timedOut, true);
	assert.equal(timed.workers[0].status, "running");

	child.sendFrame(assistantFrame("", { stopReason: "error", errorMessage: "provider boom" }));
	child.sendFrame({ type: "prompt_result", id: child.frames().find((frame) => frame.type === "prompt")?.id, status: "error" });
	const failed = await runtime.wait({ timeoutSeconds: 1 });
	assert.equal(failed.timedOut, false);
	assert.equal(failed.workers[0].status, "error");
	assert.match(failed.workers[0].lastError ?? "", /provider boom/);

	const next = runtime.send("vibe-1", "try again");
	assert.equal(next.action, "prompted");
	child.sendFrame(assistantFrame("recovered"));
	child.sendFrame({ type: "agent_end", messages: [], isTerminal: true });
	const recovered = await runtime.wait({ timeoutSeconds: 1 });
	assert.equal(recovered.workers[0].status, "idle");
	assert.equal(recovered.workers[0].lastOutput, "recovered");

	const killed = await runtime.kill("vibe-1");
	assert.equal(killed.id, "vibe-1");
	assert.equal(killed.status, "stopped");
	assert.equal(killed.killed, true);
	assert.ok(child.killSignals.includes("SIGTERM"));
	assert.equal(runtime.list().length, 0);
	assert.equal(runtime.resolveWorker("vibe-1"), undefined);
	assert.throws(() => runtime.send("vibe-1", "after kill"), /Unknown worker/);

	runtime.spawn({ instruction: "exit soon", name: "beta" });
	const beta = children[1];
	beta.sendFrame({ type: "ready" });
	beta.emitExit(2, null);
	const afterExit = runtime.list();
	assert.equal(afterExit.length, 1);
	assert.equal(afterExit[0].status, "stopped");
	assert.match(afterExit[0].lastError ?? "", /exited \(code 2/);
	await runtime.stopAll();
	assert.equal(runtime.list().length, 0);
});

test("vibe runtime: pending steers before ready are flushed after prompt", async () => {
	const { runtime, children } = makeHarness();
	runtime.spawn({ instruction: "initial", name: "gamma" });
	const child = children[0];
	const steered = runtime.send("gamma", "early steer");
	assert.equal(steered.action, "steered");
	assert.equal(child.frames().some((frame) => frame.type === "steer"), false);
	child.sendFrame({ type: "ready" });
	const frames = child.frames();
	const promptIndex = frames.findIndex((frame) => frame.type === "prompt");
	const steerIndex = frames.findIndex((frame) => frame.type === "steer");
	assert.ok(promptIndex >= 0 && steerIndex > promptIndex);
	assert.equal(frames[steerIndex].message, "early steer");
	await runtime.stopAll();
});
