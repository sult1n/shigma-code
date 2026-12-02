import assert from "node:assert/strict";
import test from "node:test";
import {
	RingLog,
	RpcWatchdog,
	requestFrame,
	restartOnSameSession,
	waitForReady,
	type RestartReport,
} from "../rpc-watchdog.ts";
import type { RpcFrame, RpcTransport, RpcWorker } from "../types.ts";

class FakeTransport implements RpcTransport {
	readonly sent: Array<{ id?: string; type: string; [key: string]: unknown }> = [];
	private listeners = new Set<(frame: RpcFrame) => void>();
	handler?: (command: { id?: string; type: string; [key: string]: unknown }) => void;
	emitOnSubscribe = false;

	send(command: { id?: string; type: string; [key: string]: unknown }): void {
		this.sent.push(command);
		this.handler?.(command);
	}

	subscribe(listener: (frame: RpcFrame) => void): () => void {
		this.listeners.add(listener);
		if (this.emitOnSubscribe) {
			this.emitOnSubscribe = false;
			queueMicrotask(() => this.emit({ type: "ready", protocolVersion: 2, supportedProtocolVersions: [1, 2] }));
		}
		return () => this.listeners.delete(listener);
	}

	emit(frame: RpcFrame): void {
		for (const listener of this.listeners) listener(frame);
	}

	last(type: string) {
		return [...this.sent].reverse().find((command) => command.type === type);
	}
}

function worker(transport: FakeTransport, sessionFile?: string): RpcWorker {
	return { transport, sessionFile, async stop() {} };
}

test("ring log: ёмкость 200, stderr склеивает разрезанные строки", () => {
	const ring = new RingLog(5, () => 1000);
	for (let index = 0; index < 8; index += 1) ring.push("info", `line ${index}`);
	assert.equal(ring.size, 5);
	assert.ok(ring.entries()[0]!.text.includes("line 3"));
	ring.pushStderr("first half ");
	ring.pushStderr("second half\nnext\n");
	assert.ok(ring.entries().some((entry) => entry.text === "first half second half"));
	assert.ok(ring.entries().some((entry) => entry.text === "next"));
});

test("watchdog: unexpected exit → disconnected и понятная строка", () => {
	const states: string[] = [];
	const watchdog = new RpcWatchdog({ onState: (state) => states.push(state.status) });
	watchdog.markSpawned();
	watchdog.markReady();
	watchdog.noteFrame({ type: "response", command: "set_model", success: false, error: { message: "Model not found" }, code: "model_not_found" });
	watchdog.handleExit(7, undefined, false);
	assert.equal(watchdog.stateValue.status, "disconnected");
	assert.equal(watchdog.statusLine(), "RPC disconnected (code 7) · [R] Restart on same session · [L] Logs");
	assert.ok(watchdog.log.entries().some((entry) => entry.level === "error" && entry.text.includes("Model not found")));
	assert.deepEqual(states, ["starting", "ready", "disconnected"]);
});

test("watchdog: restart переводит в ready и считает попытки", async () => {
	const reports: RestartReport[] = [
		{ ok: true, sessionRestored: true, durationMs: 12 },
		{ ok: false, sessionRestored: false, error: "boom", durationMs: 3 },
	];
	const states: string[] = [];
	const watchdog = new RpcWatchdog({
		onState: (state) => states.push(state.status),
		restarter: async () => reports.shift()!,
	});
	watchdog.handleExit(1);
	const first = await watchdog.restart();
	assert.equal(first.ok, true);
	assert.equal(watchdog.stateValue.status, "ready");
	assert.equal(watchdog.stateValue.restarts, 1);
	const second = await watchdog.restart();
	assert.equal(second.ok, false);
	assert.equal(watchdog.stateValue.status, "disconnected");
	assert.deepEqual(states, ["disconnected", "restarting", "ready", "restarting", "disconnected"]);
});

test("requestFrame коррелирует по id и отдаёт ошибку", async () => {
	const transport = new FakeTransport();
	transport.handler = (command) => {
		queueMicrotask(() => {
			if (command.type === "get_state") transport.emit({ id: command.id, type: "response", command: "get_state", success: true, data: { sessionFile: "/s/a.jsonl" } });
			else transport.emit({ id: command.id, type: "response", command: command.type, success: false, error: "nope" });
		});
	};
	const response = await requestFrame(transport, { type: "get_state" }, 500);
	assert.equal((response.data as { sessionFile: string }).sessionFile, "/s/a.jsonl");
	await assert.rejects(() => requestFrame(transport, { type: "open_session" }, 500), /nope/);
});

test("restartOnSameSession: negotiate v2 и open_session на ту же сессию", async () => {
	const oldTransport = new FakeTransport();
	const oldWorker = worker(oldTransport, "/sessions/work/a.jsonl");
	const newTransport = new FakeTransport();
	newTransport.emitOnSubscribe = true;
	newTransport.handler = (command) => {
		queueMicrotask(() => {
			if (command.type === "open_session") {
				newTransport.emit({ id: command.id, type: "response", command: "open_session", success: true, data: { sessionFile: "/sessions/work/a.jsonl" } });
			} else if (command.type === "get_state") {
				newTransport.emit({ id: command.id, type: "response", command: "get_state", success: true, data: { sessionFile: "/sessions/work/a.jsonl" } });
			} else {
				newTransport.emit({ id: command.id, type: "response", command: command.type, success: true });
			}
		});
	};
	let starts = 0;
	const report = await restartOnSameSession({
		current: oldWorker,
		start: () => {
			starts += 1;
			return worker(newTransport, "/sessions/work/a.jsonl");
		},
		timeoutMs: 500,
		readyTimeoutMs: 500,
	});
	assert.equal(report.ok, true);
	assert.equal(report.sessionRestored, true);
	assert.equal(starts, 1);
	assert.equal(newTransport.last("negotiate_protocol")?.protocolVersion, 2);
	const open = newTransport.last("open_session")!;
	assert.equal(open.sessionDir, "/sessions/work");
	assert.equal(newTransport.last("switch_session"), undefined);
});

test("restartOnSameSession: рассинхрон open_session → switch_session", async () => {
	const oldTransport = new FakeTransport();
	const newTransport = new FakeTransport();
	newTransport.emitOnSubscribe = true;
	newTransport.handler = (command) => {
		queueMicrotask(() => {
			if (command.type === "open_session") {
				newTransport.emit({ id: command.id, type: "response", command: "open_session", success: true, data: { sessionFile: "/other/newer.jsonl" } });
			} else {
				newTransport.emit({ id: command.id, type: "response", command: command.type, success: true });
			}
		});
	};
	const report = await restartOnSameSession({
		current: worker(oldTransport, "/sessions/a.jsonl"),
		start: () => worker(newTransport, "/sessions/a.jsonl"),
		timeoutMs: 500,
		readyTimeoutMs: 500,
	});
	assert.equal(report.ok, true);
	assert.equal(newTransport.last("switch_session")?.sessionPath, "/sessions/a.jsonl");
});

test("waitForReady резолвится и отправляет negotiate", async () => {
	const transport = new FakeTransport();
	transport.emitOnSubscribe = true;
	await waitForReady(transport, 500);
	assert.equal(transport.last("negotiate_protocol")?.type, "negotiate_protocol");
});
