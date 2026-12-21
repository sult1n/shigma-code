import assert from "node:assert/strict";
import test from "node:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startPty, sleep } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));
const TOOL_STREAM_FAKE = fileURLToPath(new URL("./fixtures/fake-rpc-tool-stream.mjs", import.meta.url));

test("PTY stall watchdog: Thinking без тулзов -> Stalled -> auto-перегенерация", { timeout: 30_000 }, async () => {
	const app = startPty({
		cols: 120,
		rows: 36,
		cwd: CWD,
		delayScale: 0.1,
		extraEnv: {
			SHIGMA_MOCK_STALL: "1",
			SHIGMA_STREAM_STALL_WARN_MS: "300",
			SHIGMA_STREAM_STALL_ABORT_MS: "700",
		},
	});
	try {
		await app.waitForText("MCP:", 15_000);
		await app.writeRaw("stall now\r");
		const stalled = await app.waitForText("Stalled (no tokens for", 10_000);
		assert.ok(stalled.some((line) => /Stalled \(no tokens for \d+s\) · shift\+esc to cancel/.test(line)), stalled.join("\n"));
		const retrying = await app.waitForText("Retrying (1/∞)", 10_000);
		assert.match(retrying.join("\n"), /Retrying \(1\/∞\) · stream stalled/);
		const screen = await app.waitFor(
			(lines) => lines.some((line) => line.includes("Regenerated response for: stall now.")) && !lines.some((line) => line.includes("esc to cancel")),
			10_000,
		);
		const text = screen.join("\n");
		assert.match(text, /Regenerated response for: stall now\./);
		assert.ok(!text.includes("● Error: Stream stalled"), text);
		assert.ok(!text.includes("esc to cancel"), "генерация завершена");

		// Фокус/композер снова рабочие: можно отправить следующий промпт.
		await app.writeRaw("next prompt\r");
		const next = await app.waitForText("esc to cancel", 10_000);
		assert.ok(next.some((line) => line.includes("Thinking")), next.join("\n"));
	} finally {
		await app.close();
	}
});

test("PTY stall watchdog: активные bash/wait тулы не считаются зависшим стримом", { timeout: 30_000 }, async () => {
	for (const env of ["SHIGMA_MOCK_STALL_TOOL", "SHIGMA_MOCK_STALL_WAIT"]) {
		const app = startPty({
			cols: 120,
			rows: 36,
			cwd: CWD,
			delayScale: 0.1,
			extraEnv: {
				[env]: "1",
				SHIGMA_STREAM_STALL_WARN_MS: "200",
				SHIGMA_STREAM_STALL_ABORT_MS: "400",
			},
		});
		try {
			await app.waitForText("MCP:", 15_000);
			await app.writeRaw("run tool\r");
			await app.waitForText(env === "SHIGMA_MOCK_STALL_TOOL" ? "sleep 300" : "Waiting for jobs", 10_000);
			await sleep(900);
			const lines = await app.lines();
			const text = lines.join("\n");
			assert.ok(!text.includes("Stalled (no tokens"), `${env}: ${text}`);
			assert.ok(!text.includes("Stream stalled"), `${env}: ${text}`);
			assert.ok(text.includes("Running bash") || text.includes("Running wait") || text.includes("Thinking"), `${env}: ${text}`);
		} finally {
			await app.close();
		}
	}
});

test("PTY stall watchdog: стрим toolcall_delta дольше порога не вызывает resume", { timeout: 30_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-tool-stream-"));
	const wrapper = join(root, "omp");
	const logPath = join(root, "rpc.log");
	const donePath = join(root, "done");
	const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
	writeFileSync(wrapper, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(TOOL_STREAM_FAKE)} "$@"\n`);
	chmodSync(wrapper, 0o755);
	const app = startPty({
		cols: 120,
		rows: 36,
		cwd: CWD,
		delayScale: 0.1,
		mock: false,
		extraEnv: {
			OMP_BIN: wrapper,
			FAKE_RPC_LOG: logPath,
			FAKE_RPC_DONE: donePath,
			FAKE_RPC_DELTAS: "16",
			FAKE_RPC_DELTA_MS: "80",
			SHIGMA_STREAM_STALL_WARN_MS: "200",
			SHIGMA_STREAM_STALL_ABORT_MS: "500",
		},
	});
	try {
		await app.waitForText("MCP:", 15_000);
		await app.writeRaw("stream tool\r");
		const deadline = Date.now() + 8_000;
		while (!existsSync(donePath)) {
			if (Date.now() > deadline) throw new Error("fake RPC не завершил стрим toolcall");
			await sleep(25);
		}
		await sleep(250);
		const log = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
		assert.ok(log.includes("delta:16"), log);
		assert.ok(!/^resume$/m.test(log), `watchdog отправил resume во время стрима tool call:\n${log}`);
		assert.ok(!/^abort$/m.test(log), `watchdog отправил abort во время стрима tool call:\n${log}`);

		const screen = await app.waitFor(
			(lines) => lines.some((line) => line.includes("Tool args streamed.")) && !lines.some((line) => line.includes("to cancel")),
			5_000,
		);
		const text = screen.join("\n");
		assert.ok(!text.includes("Stalled (no tokens"), text);
		assert.ok(!text.includes("Retrying"), text);
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("PTY stall watchdog: больше 3 попыток подряд, без терминальной ошибки", { timeout: 40_000 }, async () => {
	const app = startPty({
		cols: 120,
		rows: 36,
		cwd: CWD,
		delayScale: 0.1,
		extraEnv: {
			SHIGMA_MOCK_STALL: "1",
			SHIGMA_MOCK_STALL_SILENT_ATTEMPTS: "4",
			SHIGMA_STREAM_STALL_WARN_MS: "120",
			SHIGMA_STREAM_STALL_ABORT_MS: "260",
		},
	});
	try {
		await app.waitForText("MCP:", 15_000);
		await app.writeRaw("stall many\r");
		await app.waitForText("Retrying (1/∞)", 10_000);
		await app.waitForText("Retrying (4/∞)", 15_000);
		const screen = await app.waitFor(
			(lines) => lines.some((line) => line.includes("Regenerated response for: stall many.")) && !lines.some((line) => line.includes("to cancel")),
			15_000,
		);
		const text = screen.join("\n");
		assert.ok(!text.includes("Error: Stream stalled"), text);
	} finally {
		await app.close();
	}
});

test("PTY stall watchdog: бесконечные ретраи прерывает только пользователь", { timeout: 40_000 }, async () => {
	const app = startPty({
		cols: 120,
		rows: 36,
		cwd: CWD,
		delayScale: 0.1,
		extraEnv: {
			SHIGMA_MOCK_STALL: "1",
			SHIGMA_MOCK_STALL_SILENT_ATTEMPTS: "999",
			SHIGMA_STREAM_STALL_WARN_MS: "120",
			SHIGMA_STREAM_STALL_ABORT_MS: "260",
		},
	});
	try {
		await app.waitForText("MCP:", 15_000);
		await app.writeRaw("stall forever\r");
		await app.waitForText("Retrying (2/∞)", 15_000);
		await app.key("shift+escape");
		const screen = await app.waitFor(
			(lines) => lines.some((line) => line.includes("Cancelled")) && !lines.some((line) => line.includes("to cancel")),
			10_000,
		);
		const text = screen.join("\n");
		assert.ok(!text.includes("Error: Stream stalled"), text);
	} finally {
		await app.close();
	}
});
