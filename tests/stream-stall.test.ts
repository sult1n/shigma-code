import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty, sleep } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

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
