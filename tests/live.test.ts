/**
 * Живой end-to-end через omp --mode rpc-ui (SHIGMA_LIVE=1).
 * Просим модель создать временный файл и отредактировать строку, проверяем цветной diff.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Screen, VtScreen } from "./vt.ts";
import { startPty } from "./pty.ts";

const OMP = process.env.OMP_BIN ?? join(homedir(), ".local", "bin", "omp");
const live = process.env.SHIGMA_LIVE === "1" && existsSync(OMP);
const CWD = new URL("..", import.meta.url).pathname;
const TMP = "/tmp/shigma-code-live-diff.txt";

test("LIVE: Edit-дифф реального вызова отрисован в TUI", { skip: !live && "нет omp или SHIGMA_LIVE!=1" }, async () => {
	rmSync(TMP, { force: true });
	const cols = 100;
	const rows = 40;
	const pty = startPty({ args: ["src/main.ts", "--cwd", "/tmp"], cols, rows, cwd: CWD });
	const vt = new VtScreen(cols, rows);
	const waitFor = async (predicate: (screen: Screen) => boolean, timeoutMs = 120_000) => {
		const started = Date.now();
		for (;;) {
			const screen = await vt.sync(pty.raw());
			if (predicate(screen)) return screen;
			if (Date.now() - started > timeoutMs) {
				throw new Error(`таймаут; экран:\n${screen.lines().filter(Boolean).join("\n")}`);
			}
			await new Promise((resolve) => setTimeout(resolve, 250));
		}
	};
	try {
		await waitFor((screen) => screen.lines().some((line) => line.includes("shigma code")));
		pty.write(
			`Create ${TMP} with exactly three lines: alpha, beta, gamma. Then edit it so the middle line beta becomes BETA. Use write then edit tools. Answer DONE.\r`,
		);
		const edited = await waitFor((screen) => screen.lines().some((line) => /● Edited \/tmp\/shigma-code-live-diff\.txt/.test(line)));
		const spot = edited.find("● Edited")!;
		pty.click(spot.col + 3, spot.row + 1);
		const expanded = await waitFor((screen) => screen.lines().some((line) => /│\s+\d+\s+[+-]?\s*\w+/.test(line)), 20_000);
		const text = expanded.lines().join("\n");
		assert.match(text, /│\s+\d+\s+-.*beta/, "удалённая строка в diff");
		assert.match(text, /│\s+\d+\s+\+.*BETA/, "добавленная строка в diff");
		assert.match(pty.raw(), /38;2;206;127;135/, "красный для -");
		assert.match(pty.raw(), /38;2;92;219;122/, "зелёный для +");
		// Файл действительно изменён на диске.
		assert.match(readFileSync(TMP, "utf8"), /BETA/);
	} finally {
		vt.dispose();
		await pty.close();
		rmSync(TMP, { force: true });
	}
});

test("LIVE: !ls выполняет bash через omp rpc и рисует ● ! строку", { skip: !live && "нет omp или SHIGMA_LIVE!=1" }, async () => {
	const cols = 100;
	const rows = 34;
	const pty = startPty({ args: ["src/main.ts", "--cwd", "/tmp"], cols, rows, cwd: CWD });
	const vt = new VtScreen(cols, rows);
	const waitFor = async (predicate: (screen: Screen) => boolean, timeoutMs = 60_000) => {
		const started = Date.now();
		for (;;) {
			const screen = await vt.sync(pty.raw());
			if (predicate(screen)) return screen;
			if (Date.now() - started > timeoutMs) {
				throw new Error(`таймаут; экран:\n${screen.lines().filter(Boolean).join("\n")}`);
			}
			await new Promise((resolve) => setTimeout(resolve, 200));
		}
	};
	try {
		await waitFor((screen) => screen.lines().some((line) => line.includes("shigma code")));
		pty.write("!echo live-shell\r");
		const screen = await waitFor((s) => s.lines().some((line) => line.includes("! echo live-shell")));
		assert.match(screen.lines().join("\n"), /● ! echo live-shell/, "строка прямого шелла из RPC");
	} finally {
		vt.dispose();
		await pty.close();
	}
});
