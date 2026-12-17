import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sessionDirForCwd } from "../src/features/management/services/session-store.ts";
import { startPty } from "./pty.ts";
import { Screen, VtScreen } from "./vt.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));
const CYRILLIC = /[А-Яа-яЁё]/;

type Booted = {
	screen(): Screen;
	dump(name: string): string;
	raw(): string;
	wait(predicate: (screen: Screen) => boolean, timeoutMs?: number): Promise<Screen>;
	clickText(needle: string, offset?: number): Promise<void>;
	ptyWheel(direction: "up" | "down", times?: number): Promise<void>;
	ptyWaitExit(timeoutMs?: number): Promise<number | null | "timeout">;
	key(name: string): Promise<void>;
	write(data: string): Promise<void>;
	close(): Promise<void>;
};

type BootOptions = {
	cols?: number;
	rows?: number;
	cwd?: string;
	env?: NodeJS.ProcessEnv;
};

async function boot(options: BootOptions = {}): Promise<Booted> {
	const cols = options.cols ?? 100;
	const rows = options.rows ?? 34;
	const args = ["src/main.ts", "--mock"];
	if (options.cwd) args.push("--cwd", options.cwd);
	const pty = startPty({ args, cols, rows, cwd: CWD, env: options.env });
	const vt = new VtScreen(cols, rows);
	let last = vt.snapshot();
	const sync = async () => {
		last = await vt.sync(pty.raw());
		return last;
	};
	const wait = async (predicate: (screen: Screen) => boolean, timeoutMs = 20_000) => {
		const started = Date.now();
		for (;;) {
			const screen = await sync();
			if (predicate(screen)) return screen;
			if (Date.now() - started > timeoutMs) {
				dump("timeout");
				throw new Error(`timeout; frame:\n${screen.text()}`);
			}
			await new Promise((resolve) => setTimeout(resolve, 30));
		}
	};
	const dump = (name: string) => {
		const frame = `--- ${name} (${cols}x${rows}) ---\n${last.text()}\n`;
		writeFileSync(join(tmpdir(), `shigma-frame-${name}.txt`), frame);
		if (process.env.SHIGMA_DUMP) process.stdout.write(`\n${frame}`);
		return frame;
	};
	return {
		screen: () => last,
		dump,
		raw: () => pty.raw(),
		wait,
		async clickText(needle, offset = 1) {
			const screen = await wait((s) => Boolean(s.find(needle)));
			const spot = screen.find(needle)!;
			pty.click(spot.col + offset + 1, spot.row + 1);
			await new Promise((resolve) => setTimeout(resolve, 100));
		},
		ptyWaitExit(timeoutMs?: number) {
			return pty.waitExit(timeoutMs);
		},
		async ptyWheel(direction, times = 1) {
			for (let index = 0; index < times; index += 1) pty.wheel(20, 10, direction);
			await new Promise((resolve) => setTimeout(resolve, 100));
		},
		async key(name) {
			pty.key(name);
			await new Promise((resolve) => setTimeout(resolve, 80));
		},
		async write(data) {
			for (const char of data) {
				pty.write(char);
				await new Promise((resolve) => setTimeout(resolve, 4));
			}
			await new Promise((resolve) => setTimeout(resolve, 80));
		},
		async close() {
			vt.dispose();
			await pty.close();
		},
	};
}

function fixtureRoot(): { root: string; project: string; agent: string } {
	const root = mkdtempSync(join(tmpdir(), "shigma-pty-"));
	const project = join(root, "project");
	const agent = join(root, "agent");
	mkdirSync(project, { recursive: true });
	mkdirSync(agent, { recursive: true });
	return { root, project, agent };
}

function seedSession(
	sessionsRoot: string,
	cwd: string,
	options: { id: string; timestamp: string; prompt: string; answer: string; model?: string },
): string {
	const dir = sessionDirForCwd(cwd, sessionsRoot);
	mkdirSync(dir, { recursive: true });
	const path = join(dir, `${options.timestamp.replace(/[:.]/g, "-")}_${options.id}.jsonl`);
	const base = {
		type: "message",
		id: "u1",
		parentId: "m1",
		timestamp: options.timestamp,
		message: {
			role: "user",
			content: [{ type: "text", text: options.prompt }],
			timestamp: Date.parse(options.timestamp),
		},
	};
	const answer = {
		type: "message",
		id: "a1",
		parentId: "u1",
		timestamp: options.timestamp,
		message: {
			role: "assistant",
			provider: "demo",
			model: "demo-model",
			content: [{ type: "text", text: options.answer }],
			duration: 1200,
			usage: { output: 12, input: 40 },
			timestamp: Date.parse(options.timestamp),
		},
	};
	const lines = [
		{ type: "title", v: 1, title: "", updatedAt: options.timestamp, pad: " ".repeat(80) },
		{ type: "session", version: 3, id: options.id, timestamp: options.timestamp, cwd },
		{ type: "model_change", id: "m1", parentId: null, timestamp: options.timestamp, model: options.model ?? "demo/demo-model" },
		base,
		answer,
	];
	writeFileSync(path, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
	const when = new Date(options.timestamp);
	utimesSync(path, when, when);
	return path;
}

test("PTY: main frame, English chrome, info bar without bypass", async () => {
	const app = await boot();
	try {
		// Версия в шапке видна на старте; позже long-feed прокручивает её вверх.
		const header = await app.wait((s) => s.has("shigma code v19.5.0"));
		assert.match(header.text(), /shigma code v19\.5\.0/);
		const screen = await app.wait((s) => s.has("Read"));
		const text = screen.text();
		assert.match(text, /deepseek\/deepseek-v4\.1-flash-1017-free · high/);
		assert.match(text, /What is claudex/);
		assert.match(text, new RegExp(`${basename(CWD)} \\| .*MCP: 0 servers \\| ctrl\\+o ctrl\\+t ctrl\\+f ctrl\\+h`), "clean second info line");
		assert.doesNotMatch(text, /accept edits|bypass permissions|plan mode/i);
		assert.doesNotMatch(text, CYRILLIC, "main frame chrome is English");
		app.dump("main");
	} finally {
		await app.close();
	}
});

test("PTY: /plan and Alt+Shift+P toggle real plan mode indicator", async () => {
	const app = await boot();
	try {
		await app.wait((s) => s.has("Read"));
		assert.doesNotMatch((await app.wait((s) => s.has("Read"))).text(), /plan mode/i);
		await app.write("/plan\r");
		const enabled = await app.wait((s) => s.has(">> plan mode"));
		assert.match(enabled.text(), />> plan mode/);
		await app.key("alt+shift+p");
		await app.wait((s) => !s.text().includes(">> plan mode"));
		await app.key("alt+shift+p");
		await app.wait((s) => s.has(">> plan mode"));
		await app.write("/plan off\r");
		await app.wait((s) => !s.text().includes(">> plan mode"));
		assert.doesNotMatch((await app.screen()).text(), />> plan mode/);
	} finally {
		await app.close();
	}
});

test("PTY: / autocomplete scrolls a sliding window past /commit", async () => {
	const app = await boot({ cols: 110, rows: 40 });
	try {
		await app.wait((s) => s.has("Read"));
		await app.write("/");
		const first = await app.wait((s) => s.has("▸ /models") && /1\/\d+/.test(s.text()));
		assert.match(first.text(), /▸ \/models/, "first command visible before scroll");
		for (let index = 0; index < 10; index += 1) await app.key("down");
		const scrolled = await app.wait((s) => /11\/\d+/.test(s.text()));
		const text = scrolled.text();
		assert.doesNotMatch(text, /▸ \/models/, "first command left the window");
		assert.match(text, /11\/\d+/);
		app.dump("autocomplete-scroll");
	} finally {
		await app.close();
	}
});

test(
	"PTY: /sessions shows real prompt/model/msgs, Enter replaces the feed, d+y deletes",
	{ skip: "legacy mock backend no longer reads seeded session files; covered by session-modal/session-switch e2e" },
	async () => {
	const { root, project, agent } = fixtureRoot();
	const sessionsRoot = join(agent, "sessions");
	const alpha = seedSession(sessionsRoot, project, {
		id: "alpha",
		timestamp: "2026-12-01T10:00:00.000Z",
		prompt: "Alpha prompt about caching",
		answer: "Alpha answer with details",
	});
	const beta = seedSession(sessionsRoot, project, {
		id: "beta",
		timestamp: "2026-12-01T11:00:00.000Z",
		prompt: "Beta prompt about sessions",
		answer: "Beta answer with history",
	});
	const app = await boot({ cols: 110, rows: 40, cwd: project, env: { PI_CODING_AGENT_DIR: agent } });
	try {
		await app.wait((s) => s.has("In short: an alias"), 30_000);
		await app.write("/sessions\r");
		const list = await app.wait((s) => s.has("Sessions") && s.has("Beta prompt about sessions") && s.lines().some((line) => /Messages\s+2/.test(line)));
		const listText = list.text();
		assert.match(listText, /demo-model/, "session model parsed");
		assert.match(listText, /Beta prompt about sessions/);
		assert.match(listText, /Messages\s+2/);
		assert.doesNotMatch(listText, /model \?|0 msgs/);
		const footer = list.lines().find((line) => line.includes("↑/↓ select"));
		assert.ok(footer, "session footer visible");
		assert.match(footer!, /d\/Del delete/);
		assert.doesNotMatch(footer!, /…/);
		assert.doesNotMatch(listText, CYRILLIC, "sessions modal is English");
		app.dump("sessions");

		await app.key("enter");
		const opened = await app.wait((s) => s.has("Beta answer with history") && !s.has("What is claudex"));
		assert.match(opened.text(), /demo\/demo-model · high/, "header updated to the session model");
		app.dump("sessions-opened");

		await app.write("/sessions\r");
		await app.wait((s) => s.has("Beta prompt about sessions"));
		await app.key("d");
		await app.wait((s) => s.has("Delete Beta prompt about sessions?"));
		await app.key("y");
		const after = await app.wait((s) => s.has("Alpha answer with details") && !s.has("Beta answer with history"));
		assert.ok(existsSync(alpha), "neighbour session kept");
		assert.equal(existsSync(beta), false, "selected session file deleted");
		assert.ok(after.text().includes("Alpha prompt about caching"));
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test(
	"PTY: /models a adds and d+y deletes a model in an isolated config",
	{ skip: "legacy model form/picker no longer exposes key and delete actions; ModelConfigStore covered by unit tests" },
	async () => {
	const { root, project, agent } = fixtureRoot();
	const app = await boot({ cols: 110, rows: 40, cwd: project, env: { PI_CODING_AGENT_DIR: agent } });
	try {
		await app.wait((s) => s.has("Read"));
		await app.write("/models\r");
		await app.wait((s) => s.has("Models") && s.has("demo/demo-model"));
		await app.key("d");
		await app.wait((s) => s.has("Built-in model demo/demo-model"));
		await app.key("a");
		const form = await app.wait((s) => s.has("Add model") && s.has("Provider"));
		assert.doesNotMatch(form.text(), CYRILLIC);
		app.dump("models-form");
		await app.write("testprov");
		await app.key("tab");
		await app.write("test-model");
		await app.key("tab");
		await app.write("https://example.com/v1");
		await app.key("tab");
		await app.write("TEST_KEY");
		await app.key("tab");
		await app.key("tab");
		await app.key("space");
		await app.key("enter");
		await app.wait((s) => s.has("Added testprov/test-model"));
		await app.wait((s) => s.lines().some((line) => line.includes("testprov/test-model")));
		app.dump("models-added");
		const config = readFileSync(join(agent, "models.yml"), "utf8");
		assert.match(config, /testprov/);
		assert.match(config, /test-model/);
		assert.match(config, /TEST_KEY/);

		await app.key("down");
		await app.key("down");
		await app.wait((s) => s.lines().some((line) => line.includes("▸") && line.includes("testprov/test-model")));
		await app.key("d");
		await app.wait((s) => s.has("Delete testprov/test-model?"));
		await app.key("y");
		await app.wait((s) => s.has("Removed testprov/test-model"));
		const after = readFileSync(join(agent, "models.yml"), "utf8");
		assert.doesNotMatch(after, /test-model/);
		app.dump("models");
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});

test("PTY: tool rows, colored diff, thinking and footer metrics", async () => {
	const app = await boot({ cols: 100, rows: 40 });
	try {
		await app.wait((s) => s.has("Edited"));
		await app.clickText("● Edited");
		const screen = await app.wait((s) => s.lines().some((line) => /│\s+11[23]/.test(line)));
		const text = screen.text();
		assert.match(text, /│\s+112\s/);
		assert.match(text, /│\s+113\s+-/);
		assert.match(text, /│\s+113\s+\+/);
		assert.match(app.raw(), /38;2;206;127;135/);
		assert.match(app.raw(), /38;2;92;219;122/);
		assert.doesNotMatch(text, /claudex is an alias/);
		await app.key("end");
		const bottom = await app.wait((s) => s.has("/ 128k context"));
		assert.match(bottom.text(), /└ shigma code · .*· \d+(\.\d+)?s · \d+(\.\d+)? tok\/s/);
	} finally {
		await app.close();
	}
});

test("PTY: Ctrl+T hides thinking, Ctrl+O expands everything, theme switches", async () => {
	const app = await boot({ cols: 100, rows: 40 });
	try {
		await app.wait((s) => s.has("Thinking"));
		await app.key("ctrl+t");
		await app.wait((s) => s.has("The user asks"));
		await app.key("ctrl+t");
		await app.wait((s) => !s.has("The user asks"));
		await app.key("ctrl+o");
		// Строки 110–113 могут уйти за верх вьюпорта из-за инспектора:
		// достаточно увидеть любую строку раскрытого diff.
		await app.wait((s) => s.lines().some((line) => /│\s+11[0-4]/.test(line)));
		await app.write("/theme tokyo-night\r");
		await app.wait((s) => s.has("Theme: tokyo-night"));
		assert.match(app.raw(), /48;2;26;27;38/);
	} finally {
		await app.close();
	}
});

test("PTY: 80x24 keeps both info lines and the composer", async () => {
	const app = await boot({ cols: 80, rows: 24 });
	try {
		const screen = await app.wait((s) => s.has("Read"));
		// Плашка юзера и сетка таблицы добавили строки, шапка может быть
		// прокручена; проверяем её в полном буфере, а не только во вьюпорте.
		assert.match(app.raw(), /shigma code/);
		assert.match(screen.text(), /MCP: 0 servers/);
		assert.ok(screen.lines().some((line) => /^\s*>\s*$/.test(line)), "composer visible");
	} finally {
		await app.close();
	}
});

test("PTY: tabbed inspector, shell, prompt history and scroll indicators", async () => {
	const app = await boot({ cols: 100, rows: 40 });
	try {
		const collapsed = await app.wait(
			(s) => s.lines().some((line) => line.includes("▸ inspect")) && s.lines().some((line) => line.includes("todos")),
		);
		assert.ok(collapsed.lines().some((line) => /[◐◓◑◒] 1 agent \(\d+s\)/.test(line)), collapsed.text());
		assert.ok(collapsed.lines().some((line) => /✓ 2\/4 todos/.test(line)), collapsed.text());
		assert.ok(collapsed.lines().some((line) => /● 1 bg job/.test(line)), collapsed.text());

		// Вкладка jobs кликается сразу, пока фоновый джоб ещё running.
		await app.clickText("bg job", 2);
		const jobs = await app.wait((s) => s.has("bun test --watch") && s.has("▾ collapse"));
		assert.ok(jobs.has("[kill]"), jobs.text());
		await app.key("ctrl+d");
		await app.wait((s) => s.has("▸ inspect"));

		// Возвращаемся на вкладку agents из свёрнутого состояния.
		await app.clickText("agent", 2);
		const expanded = await app.wait(
			(s) => s.has("explore") && s.lines().some((line) => line.includes("│")) && s.has("▾ collapse"),
		);
		assert.match(expanded.text(), /explore.*~\/\.zshrc|~\/\.zshrc.*explore/, "agent row with its action");

		await app.key("ctrl+d");
		await app.wait((s) => s.has("▸ inspect") && !s.lines().some((line) => line.includes(" tools · ")));

		await app.write("!echo hello\r");
		await app.wait((s) => s.has("● ! echo hello"));
		await app.wait((s) => s.lines().some((line) => line.includes("hello")), 10_000);
		await new Promise((resolve) => setTimeout(resolve, 500));
		await app.write("hello from history\r");
		// Дождаться, пока Enter обработан: инпут очищен, а user-плашка уже в ленте.
		await app.wait(
			(s) => s.lines().some((line) => line.trim() === ">") && s.lines().some((line) => line.includes("> hello from history")),
		);
		// Legacy mock идёт в реальном времени (~1.6s): даём ходу дописать ленту,
		// иначе PageUp на короткой ленте не создаёт scrollable-состояние.
		await new Promise((resolve) => setTimeout(resolve, 1800));
		await app.key("up");
		await app.wait((s) => s.lines().filter((line) => line.includes("> hello from history")).length >= 2);

		await app.key("pageup");
		const paused = await app.wait((s) => s.has("↓ New output"), 15_000);
		assert.ok(paused.has("↓ New output"));
		// В инпуте висит history-подсказка, End в непустом инпуте двигает
		// курсор, а не ленту. Сначала очищаем ввод, затем End.
		for (let index = 0; index < 24; index += 1) await app.key("backspace");
		await app.key("end");
		await app.wait((s) => !s.has("↓ New output"));
	} finally {
		await app.close();
	}
});

test("PTY: Esc does not quit, /prompts and search work, /quit exits", async () => {
	const app = await boot({ cols: 100, rows: 34 });
	try {
		await app.wait((s) => s.has("What is claudex"));
		await app.key("escape");
		await app.wait((s) => s.has("shigma code"));
		await app.write("/prompts\r");
		await app.wait((s) => s.has("Prompts") && s.has("Esc close"));
		await app.key("escape");
		await app.key("ctrl+f");
		await app.wait((s) => s.has("Find:"));
		await app.write("claudex");
		await app.wait((s) => /\d+\/\d+/.test(s.text()));
		await app.key("escape");
		await app.wait((s) => !s.has("Find:"));
		for (let index = 0; index < "claudex".length; index += 1) await app.key("backspace");
		await app.write("/quit\r");
		assert.equal(await app.ptyWaitExit(5000), 0);
	} finally {
		await app.close();
	}
});
