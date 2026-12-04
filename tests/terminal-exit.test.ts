import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sleep, startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

async function waitUntil(predicate: () => boolean, timeoutMs = 6_000): Promise<void> {
	const started = Date.now();
	while (!predicate()) {
		if (Date.now() - started > timeoutMs) throw new Error("timeout waiting for condition");
		await sleep(100);
	}
}

test("PTY: SIGTERM сбрасывает mouse/kitty/alternate screen", { timeout: 30_000 }, async () => {
	const app = startPty({ cols: 100, rows: 34, cwd: CWD });
	try {
		await app.waitForText("MCP:");
		await waitUntil(() => app.raw().includes("\x1b[?1006h"));
		const resetSent = () =>
			app.raw().includes("\x1b[?1006l") &&
			app.raw().includes("\x1b[<u") &&
			app.raw().includes("\x1b[?1049l") &&
			app.raw().includes("\x1b[?25h");
		// SIGTERM может прийти в момент, когда node ещё не установил дочерние
		// процессы/обработчик; повторяем до пяти раз, как делает systemd.
		for (let attempt = 0; attempt < 5 && !resetSent(); attempt += 1) {
			app.signal("SIGTERM");
			await sleep(700);
		}
		await waitUntil(resetSent);
	} finally {
		await app.close();
	}
});

test("PTY: uncaught exception пишет crash-dump и чистит терминал", { timeout: 30_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-crash-"));
	const crashPath = join(root, "crash.log");
	const app = startPty({
		cols: 100,
		rows: 34,
		cwd: CWD,
		extraEnv: {
			SHIGMA_TEST_UNHANDLED: "1",
			SHIGMA_CRASH_LOG: crashPath,
			SHIGMA_LOG_FILE: join(root, "shigma.log"),
			SHIGMA_LOG_FALLBACK: join(root, "fallback.log"),
		},
	});
	try {
		await app.waitForText("MCP:");
		await waitUntil(() => existsSync(crashPath));
		await waitUntil(() => app.raw().includes("\x1b[?1049l"));
		await waitUntil(() => app.raw().includes("shigma-code crashed:"));
		const dump = readFileSync(crashPath, "utf8");
		assert.match(dump, /shigma-code crash dump/);
		assert.match(dump, /test unhandled exception/);
		assert.match(dump, /stack:/);
		assert.match(dump, /memory: rss=/);
		assert.match(dump, /recent log/);
		assert.match(app.raw(), /shigma-code crashed: shigma-code test unhandled exception\. Log: /);
		assert.match(app.raw(), /\x1b\[\?1006l/);
		assert.match(app.raw(), /\x1b\[<u/);
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});
