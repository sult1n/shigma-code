import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Screen } from "./harness/screen.ts";
import { startPty, type PtySession } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("../../../../", import.meta.url));

type Booted = {
	pty: PtySession;
	screen(): Screen;
	wait(predicate: (screen: Screen) => boolean, timeoutMs?: number): Promise<Screen>;
	key(name: string): Promise<void>;
	write(text: string): Promise<void>;
	dragText(needle: string, endNeedle: string): Promise<void>;
	close(): Promise<void>;
};

async function boot(mode: string, cols = 110, rows = 34): Promise<Booted> {
	const pty = startPty({
		args: ["src/features/resilience/demo-harness.ts", "--mode", mode],
		cols,
		rows,
		cwd: CWD,
	});
	// Демо монтирует keyInput после первого кадра: даём приложению осесть,
	// иначе первый Ctrl+F/Esc может уйти в пустоту.
	await new Promise((resolve) => setTimeout(resolve, 450));

	const render = () => {
		const screen = new Screen(cols, rows);
		screen.write(pty.raw());
		return screen;
	};
	const wait = async (predicate: (screen: Screen) => boolean, timeoutMs = 20_000) => {
		const started = Date.now();
		for (;;) {
			const screen = render();
			if (predicate(screen)) return screen;
			if (Date.now() - started > timeoutMs) {
				throw new Error(`таймаут ожидания; экран:\n${screen.lines().filter(Boolean).join("\n")}`);
			}
			await new Promise((resolve) => setTimeout(resolve, 120));
		}
	};
	return {
		pty,
		screen: render,
		wait,
		async key(name) {
			pty.key(name);
			await new Promise((resolve) => setTimeout(resolve, 350));
		},
		async write(text) {
			for (const char of text) {
				pty.write(char);
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
			await new Promise((resolve) => setTimeout(resolve, 200));
		},
		async dragText(needle, endNeedle) {
			const screen = await wait((s) => Boolean(s.find(needle)) && Boolean(s.find(endNeedle)));
			const start = screen.find(needle)!;
			const end = screen.find(endNeedle)!;
			// SGR-координаты 1-based.
			pty.drag(start.col, start.row + 1, end.col + 1, end.row + 1);
			await new Promise((resolve) => setTimeout(resolve, 400));
		},
		async close() {
			await pty.close();
		},
	};
}

test("PTY selection: drag + Ctrl+C копирует через OSC52 и не закрывает приложение", async () => {
	const app = await boot("selection");
	try {
		await app.wait((s) => s.has("function hello") && s.has("error: something failed"));
		await app.dragText("function hello", "name)");
		await app.wait((s) => s.has("selected") || s.has("Copied"));
		await app.key("ctrl+c");
		const screen = await app.wait((s) => s.has("Copied"));
		assert.ok(screen.has("function hello"));
		const raw = app.pty.raw();
		assert.ok(raw.includes("\x1b]52;c;"), "OSC 52 ушёл в терминал");
		const matches = [...raw.matchAll(/\x1b\]52;c;([A-Za-z0-9+/=]+)\x07/g)];
		assert.ok(matches.length >= 1, "payload OSC 52 найден");
		const decoded = Buffer.from(matches.at(-1)![1]!, "base64").toString("utf8");
		assert.ok(decoded.includes("function hello"), decoded);
		assert.ok(!decoded.includes("1 │"), "гуттер не скопирован");
		// Приложение живо: второй Ctrl+C уже прерывает (а не выходит).
		await app.key("ctrl+c");
		await app.wait((s) => s.has("Aborted"));
	} finally {
		await app.close();
	}
});

test("PTY search: Ctrl+F, строка поиска, Enter/Shift+Enter, Esc", async () => {
	const app = await boot("search");
	try {
		await app.wait((s) => s.has("resilience · search"));
		await app.key("ctrl+f");
		await app.wait((s) => s.has("Find:"));
		await app.write("error");
		const first = await app.wait((s) => s.has("1/"));
		assert.ok(first.has("Enter/Shift+Enter"), first.lines().join("\n"));
		await app.key("enter");
		await app.wait((s) => s.has("2/"));
		await app.key("enter");
		await app.key("enter");
		await app.key("escape");
		await app.wait((s) => s.has("search closed"));
	} finally {
		await app.close();
	}
});

test("PTY /logs: модалка показывает кольцевой stderr-лог и закрывается Esc", async () => {
	const app = await boot("logs");
	try {
		await app.wait((s) => s.has("resilience · logs"));
		await app.write("/logs");
		await app.key("enter");
		const screen = await app.wait((s) => s.has("RPC logs") && s.has("omp stderr line"));
		assert.ok(screen.has("errors"), screen.lines().join("\n"));
		await app.key("escape");
		await app.wait((s) => s.has("logs closed"));
	} finally {
		await app.close();
	}
});

function visibleLogIndices(lines: readonly string[]): number[] {
	const out: number[] = [];
	for (const line of lines) {
		const match = /omp stderr line (\d+)/.exec(line);
		if (match) out.push(Number(match[1]));
	}
	return out;
}

test("PTY /logs: plain PageDown/PageUp — половина страницы, Shift — полная, границы clamp", async () => {
	const app = await boot("logs", 110, 34);
	try {
		await app.wait((s) => s.has("resilience · logs"));
		await app.write("/logs");
		await app.key("enter");
		const screen = await app.wait((s) => s.has("RPC logs") && visibleLogIndices(s.lines()).length > 0);
		const visible = visibleLogIndices(screen.lines());
		const full = visible.length;
		const half = Math.max(1, Math.floor(full / 2));
		assert.ok(full >= 6, `maxVisible=${full}`);
		assert.equal(visible[0], 0);

		await app.key("pagedown");
		await app.wait((s) => visibleLogIndices(s.lines())[0] === half);
		await app.key("pagedown");
		await app.wait((s) => visibleLogIndices(s.lines())[0] === half * 2);
		await app.key("shift+pagedown");
		await app.wait((s) => visibleLogIndices(s.lines())[0] === half * 2 + full);
		await app.key("pageup");
		await app.wait((s) => visibleLogIndices(s.lines())[0] === half + full);
		await app.key("shift+pageup");
		await app.wait((s) => visibleLogIndices(s.lines())[0] === half);

		await app.key("home");
		await app.wait((s) => visibleLogIndices(s.lines())[0] === 0);
		await app.key("pageup");
		await app.wait((s) => visibleLogIndices(s.lines())[0] === 0);
		await app.key("shift+pageup");
		await app.wait((s) => visibleLogIndices(s.lines())[0] === 0);

		await app.key("end");
		const bottom = await app.wait((s) => visibleLogIndices(s.lines())[0] === 60 - full);
		assert.equal(visibleLogIndices(bottom.lines()).length, full);
		await app.key("pagedown");
		await app.wait((s) => visibleLogIndices(s.lines())[0] === 60 - full);
		await app.key("shift+pagedown");
		await app.wait((s) => visibleLogIndices(s.lines())[0] === 60 - full);
	} finally {
		await app.close();
	}
});

test("PTY crash: RPC disconnected → R рестарт на той же сессии → L логи", async () => {
	const app = await boot("crash");
	try {
		const crashed = await app.wait((s) => s.has("RPC disconnected (code 7)") && s.has("[R] Restart on same session"));
		assert.ok(crashed.has("[L] Logs"), crashed.lines().join("\n"));
		await app.key("r");
		const restarted = await app.wait((s) => s.has("RPC connected") && s.has("restarts 1"));
		assert.ok(restarted.has("session restored"), restarted.lines().join("\n"));
		await app.key("l");
		await app.wait((s) => s.has("RPC logs"));
		await app.key("end");
		await app.wait((s) => s.has("omp exited"));
	} finally {
		await app.close();
	}
});
