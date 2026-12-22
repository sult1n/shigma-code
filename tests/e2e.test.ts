import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty, sleep, type PtySession } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

async function boot(cols = 100, rows = 34, delayScale = 0.1): Promise<PtySession> {
	const app = startPty({ cols, rows, cwd: CWD, delayScale });
	await app.waitForText("MCP:", 20_000);
	return app;
}

function lineWith(lines: readonly string[], needle: string): string | undefined {
	return lines.find((line) => line.includes(needle));
}

test("context: абсолютные значения без процентов в инфобаре и футере", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		const screen = await app.waitForText("1.2k / 128k context");
		const footer = lineWith(screen, "context");
		assert.ok(footer?.includes("1.2k / 128k context"), screen.join("\n"));
		const info = lineWith(screen, "1.2k / 128k");
		assert.ok(info, screen.join("\n"));
		assert.ok(!info!.includes("%"), info);
		assert.ok(!screen.join("\n").includes("% context"), "в футере не должно быть процентов");
	} finally {
		await app.close();
	}
});

test("/thinking: пикер без аргумента, ошибка на hui, применение max", { timeout: 90_000 }, async () => {
	const app = await boot();
	try {
		await app.type("/thinking");
		await app.key("enter");
		let screen = await app.waitFor(
			(lines) => lines.some((line) => line.includes("Thinking")) && lines.some((line) => line.includes("max")) && lines.some((line) => line.includes("current")),
		);
		assert.ok(screen.some((line) => line.includes("↑/↓ — select · Enter — apply · Esc — close")), screen.join("\n"));

		// Выбираем max как в обычном пикере (фильтр + Enter).
		await app.type("max");
		await app.key("enter");
		screen = await app.waitForText("thinking: max");
		assert.ok(screen.some((line) => line.includes("• max")), screen.join("\n"));

		await app.type("/thinking hui");
		await app.key("enter");
		screen = await app.waitForText('Invalid thinking level "hui". Allowed:');
		assert.ok(screen.some((line) => line.includes('Invalid thinking level "hui". Allowed: off, minimal, low, medium, high, xhigh, max, auto')), screen.join("\n"));

		await app.type("/thinking max");
		await app.key("enter");
		screen = await app.waitForText("thinking: max");
		assert.ok(screen.some((line) => line.includes("• max")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("/effort is an alias for /thinking", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		await app.type("/effort max");
		await app.key("enter");
		const screen = await app.waitForText("thinking: max");
		assert.ok(screen.some((line) => line.includes("• max")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("thinking: свёрнуто ровно 1 строка без превью; клик и Ctrl+T раскрывают тело", { timeout: 90_000 }, async () => {
	const app = await boot();
	try {
		await app.waitForText("context");
		// Завершённый ход свёрнут в серию шагов; раскрываем её для проверки Thinking.
		await app.key("ctrl+o");
		await app.key("pageup");
		let screen = await app.waitForText("✻ Thinking");
		const headers = screen.filter((line) => line.includes("✻ Thinking"));
		assert.ok(headers.length >= 1, screen.join("\n"));
		assert.ok(!screen.some((line) => line.includes("The user asks")), "свёрнутый ризонинг не показывает превью");

		let spot = await app.find("✻ Thinking");
		for (let attempt = 0; !spot && attempt < 6; attempt += 1) {
			await app.key("pageup");
			await new Promise((resolve) => setTimeout(resolve, 80));
			spot = await app.find("✻ Thinking");
		}
		assert.ok(spot, screen.join("\n"));
		await app.click(spot!.col + 3, spot!.row + 1);
		// Инспектор уменьшает вьюпорт: тело Thinking могло уйти вверх.
		await app.key("pageup");
		screen = await app.waitForText("The user asks");

		// После локального клика defaultThinkingExpanded ещё false: два Ctrl+T
		// возвращают глобальный флаг в true, затем одно нажатие скрывает тело.
		await app.key("ctrl+t");
		await app.key("ctrl+t");
		await app.waitFor((lines) => !lines.some((line) => line.includes("The user asks")));
		await app.key("ctrl+t");
		screen = await app.waitForText("The user asks");

		// Новый Thinking при выключенном Ctrl+T снова рождается в одну строку.
		await app.key("ctrl+t");
		await app.waitFor((lines) => !lines.some((line) => line.includes("The user asks")));
		await app.key("end");
		await app.type("second question");
		await app.key("enter");
		screen = await app.waitFor(
			(lines) => lines.some((line) => line.includes("second question")) && lines.some((line) => line.includes("✻ Thinking")),
		);
		assert.ok(!screen.some((line) => line.includes("The user asks")), "новый Thinking тоже без превью");
	} finally {
		await app.close();
	}
});

test("tools: Ctrl+O раскрывает существующий !ls и новый !pwd без повторного Ctrl+O", { timeout: 90_000 }, async () => {
	const app = await boot();
	try {
		await app.type("!ls");
		await app.key("enter");
		let screen = await app.waitForText("● ! ls");
		assert.ok(!screen.some((line) => line.includes("ls: ok")), "по умолчанию вывод скрыт");

		await app.key("ctrl+o");
		await app.key("end");
		screen = await app.waitForText("ls: ok");
		assert.ok(screen.some((line) => line.includes("● ! ls")), screen.join("\n"));

		await app.type("!pwd");
		await app.key("enter");
		await app.key("end");
		screen = await app.waitForText("pwd: ok");
		assert.ok(screen.some((line) => line.includes("● ! pwd")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("logs: /logs закрывается по Esc", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		await app.type("/logs");
		await app.key("enter");
		await app.waitForText("RPC logs");
		await app.key("escape");
		const screen = await app.waitFor((lines) => !lines.some((line) => line.includes("RPC logs")));
		assert.ok(screen.some((line) => line.includes("MCP:")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("generation: живая строка со спиннером, таймером, токенами и shift+esc to cancel", { timeout: 60_000 }, async () => {
	const app = await boot(100, 34, 1);
	try {
		await app.type("hello");
		await app.key("enter");
		let screen = await app.waitFor((lines) => lines.some((line) => line.includes("esc to cancel")));
		const activity = lineWith(screen, "esc to cancel");
		assert.ok(activity, screen.join("\n"));
		assert.match(
			activity!.trim(),
			/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] (Thinking|Generating|Running [^.]*)\.\.\. \(\d+s · ↑ [\d.]+k? tokens · shift\+esc to cancel\)/,
			activity,
		);
		assert.ok(!screen.join("\n").toLowerCase().includes("hamster"), "без шуточных фраз");

		screen = await app.waitFor((lines) => !lines.some((line) => line.includes("esc to cancel")), 10_000);
		assert.ok(screen.some((line) => line.includes("MCP:")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("input: история ↑/↓ с черновиком, QoL-хоткеи и пробел после Tab", { timeout: 90_000 }, async () => {
	const app = await boot();
	try {
		await app.type("first prompt");
		await app.key("enter");
		await sleep(500);
		await app.type("draft");
		await app.key("up");
		let screen = await app.waitForText("> first prompt");
		assert.ok(screen.some((line) => line.includes("> first prompt")), screen.join("\n"));
		await app.key("down");
		screen = await app.waitForText("> draft");
		assert.ok(screen.some((line) => line.includes("> draft")), screen.join("\n"));

		// Ctrl+A / Ctrl+E / Ctrl+W на текущей строке.
		await app.key("ctrl+u");
		await app.type("alpha beta");
		await app.key("ctrl+a");
		await app.key("x");
		screen = await app.waitForText("> xalpha beta");
		assert.ok(screen.some((line) => line.includes("> xalpha beta")), screen.join("\n"));
		await app.key("ctrl+e");
		await app.key("y");
		screen = await app.waitForText("> xalpha betay");
		assert.ok(screen.some((line) => line.includes("> xalpha betay")), screen.join("\n"));
		await app.key("ctrl+w");
		screen = await app.waitForText("> xalpha");
		assert.ok(screen.some((line) => line.includes("> xalpha")), screen.join("\n"));

		// Tab после /thinking добавляет пробел: следующий текст — уже аргумент.
		await app.key("ctrl+u");
		await app.type("/thinking");
		await app.key("tab");
		await app.type("hui");
		screen = await app.waitForText("> /thinking hui");
		assert.ok(screen.some((line) => line.includes("> /thinking hui")), "Tab должен добавить пробел");
	} finally {
		await app.close();
	}
});

test("selection: drag по прокрученной кириллице, highlight, тулз не переключён, Ctrl+C OSC52", { timeout: 90_000 }, async () => {
	const app = await boot();
	try {
		await app.waitForText("context");
		// Раскрываем только серию шагов, тулзы остаются свёрнутыми.
		const group = await app.find("Thought for");
		assert.ok(group, "collapsed turn group");
		await app.click(group!.col + 2, group!.row + 1);
		await app.key("pageup");
		await app.waitForText("✻ Thinking");
		await app.key("ctrl+t");
		await app.key("pageup");
		await app.key("pageup");
		await app.key("pageup");

		const screen = await app.waitForText("The user asks");
		const body = await app.find("The user asks");
		const tool = await app.find("● Read ~/.zshrc");
		assert.ok(body && tool, screen.join("\n"));
		assert.ok(!screen.some((line) => line.includes("110: # Wrapper")), "до drag тулз свёрнут");

		const accent = 0xe07557;
		await app.drag(tool!.col + 2, tool!.row, body!.col + 20, body!.row);
		let highlighted = 0;
		for (let row = 0; row < app.rows; row += 1) highlighted += await app.bgCount(row, accent);
		assert.ok(highlighted > 0, `визуальный highlight, ячеек: ${highlighted}`);
		const afterDrag = await app.lines();
		assert.ok(!afterDrag.some((line) => line.includes("110: # Wrapper")), "drag не должен раскрывать тулз");

		await app.key("ctrl+c");
		await sleep(300);
		const payloads = app.osc52();
		assert.ok(payloads.length > 0, "OSC 52 отправлен");
		assert.ok(payloads.at(-1)!.trim().length > 0, payloads.at(-1));
		const after = await app.lines();
		assert.ok(after.some((line) => line.includes("MCP:")), "приложение живо после Ctrl+C");
		let afterCopy = 0;
		for (let row = 0; row < app.rows; row += 1) afterCopy += await app.bgCount(row, accent);
		assert.equal(afterCopy, 0, "выделение сброшено после копирования");

		await app.drag(tool!.col + 2, tool!.row, body!.col + 20, body!.row);
		let selectedAgain = 0;
		for (let row = 0; row < app.rows; row += 1) selectedAgain += await app.bgCount(row, accent);
		assert.ok(selectedAgain > 0, "повторное выделение мышью работает");
		await app.click(2, app.rows - 1);
		await sleep(150);
		let afterClick = 0;
		for (let row = 0; row < app.rows; row += 1) afterClick += await app.bgCount(row, accent);
		assert.equal(afterClick, 0, "одиночный левый клик сбрасывает выделение");
	} finally {
		await app.close();
	}
});

for (const [cols, rows] of [
	[80, 24],
	[100, 34],
] as const) {
	test(`layout ${cols}x${rows}: обе строки инфобара видны при раскрытых тулзах, ризонинге и генерации`, { timeout: 90_000 }, async () => {
		const app = await boot(cols, rows, 1);
		try {
			await app.key("ctrl+o");
			await app.key("ctrl+t");
			await app.type("hello");
			await app.key("enter");
			const screen = await app.waitFor((lines) => lines.some((line) => line.includes("esc to cancel")));
			assert.ok(screen[rows - 2]!.includes("deepseek/"), screen.join("\n"));
			assert.ok(screen[rows - 1]!.includes("MCP:"), screen.join("\n"));
			const activity = lineWith(screen, "esc to cancel");
			assert.ok(activity, screen.join("\n"));
			assert.ok(activity!.includes("tokens"), activity);
		} finally {
			await app.close();
		}
	});
}

test("/name renames the session via RPC", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		await app.type("/name My session");
		await app.key("enter");
		const screen = await app.waitForText("Session renamed: My session");
		assert.ok(screen.some((line) => line.includes("Session renamed: My session")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("/switch opens the model picker", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		await app.type("/switch");
		await app.key("enter");
		const screen = await app.waitForText("Models");
		assert.ok(screen.some((line) => line.includes("demo/demo-model")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("input: Russian layout Kitty CSI-u keeps Ctrl+W/A/E/U/C working and still types Cyrillic", { timeout: 90_000 }, async () => {
	const app = await boot();
	try {
		const emptyComposer = (lines: readonly string[]): boolean => lines.some((line) => line.trim() === ">");
		await app.waitForText("MCP:");
		// Обычный набор кириллицей не должен ломаться нормализацией имён.
		await app.type("привет");
		let screen = await app.waitForText("> привет");
		assert.ok(screen.some((line) => line.includes("> привет")), screen.join("\n"));
		await app.key("ctrl+u");

		// Ctrl+Ц (kitty CSI-u) = Ctrl+W: удалить слово назад.
		await app.type("alpha beta");
		await app.writeRaw("\x1b[1094;5u");
		screen = await app.waitForText("> alpha");
		assert.ok(screen.some((line) => line.trim() === "> alpha"), screen.join("\n"));
		await app.writeRaw("\x1b[1075;5u");
		await app.waitFor(emptyComposer);

		// Ctrl+Ф = Ctrl+A в начало, Ctrl+У = Ctrl+E в конец.
		await app.type("abc");
		await app.writeRaw("\x1b[1092;5u");
		await app.type("x");
		screen = await app.waitForText("> xabc");
		assert.ok(screen.some((line) => line.includes("> xabc")), screen.join("\n"));
		await app.writeRaw("\x1b[1091;5u");
		await app.type("y");
		screen = await app.waitForText("> xabcy");
		assert.ok(screen.some((line) => line.includes("> xabcy")), screen.join("\n"));

		// Ctrl+Г = Ctrl+U: удалить до начала строки.
		await app.writeRaw("\x1b[1075;5u");
		screen = await app.waitFor(emptyComposer);
		assert.ok(emptyComposer(screen), screen.join("\n"));

		// Ctrl+С = Ctrl+C: при непустом вводе очищает его, не выходя из приложения.
		await app.type("clear me");
		await app.waitForText("> clear me");
		await app.writeRaw("\x1b[1089;5u");
		screen = await app.waitFor(emptyComposer);
		assert.ok(emptyComposer(screen), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("MCP:")), screen.join("\n"));
	} finally {
		await app.close();
	}
});

test("/clear clears both the feed and RPC context", { timeout: 60_000 }, async () => {
	const app = await boot();
	try {
		await app.waitForText("What is claudex");
		await app.type("/clear");
		await app.key("enter");
		const screen = await app.waitForText("Context cleared");
		assert.ok(!screen.some((line) => line.includes("What is claudex")), screen.join("\n"));
	} finally {
		await app.close();
	}
});
