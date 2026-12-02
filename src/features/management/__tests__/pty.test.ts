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
	clickText(needle: string, offset?: number): Promise<void>;
	close(): Promise<void>;
};

async function boot(
	modal: string,
	cols = 100,
	rows = 34,
	scenario = "none",
): Promise<Booted> {
	const args = ["src/features/management/demo-harness.ts", "--modal", modal, "--cwd", CWD, "--scenario", scenario];
	const pty = startPty({ args, cols, rows, cwd: CWD });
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
	// Первый кадр: без него первый ввод уходит в пустоту.
	await wait((screen) => screen.has("shigma management"), 10_000);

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
				await new Promise((resolve) => setTimeout(resolve, 25));
			}
			await new Promise((resolve) => setTimeout(resolve, 250));
		},
		async clickText(needle, offset = 2) {
			const screen = await wait((s) => Boolean(s.find(needle)));
			const spot = screen.find(needle)!;
			pty.click(spot.col + offset + 1, spot.row + 1);
			await new Promise((resolve) => setTimeout(resolve, 450));
	// Первый кадр: без него первый ввод уходит в пустоту.
	await wait((screen) => screen.has("shigma management"), 10_000);
		},
		async close() {
			await pty.close();
		},
	};
}

test("PTY /model: список, текущая модель, ←/→ thinking, Enter", async () => {
	const app = await boot("model");
	try {
		await app.wait((s) => s.has("demo/demo-model") && s.has("Alt Model") && s.has("текущая"));
		const screen = app.screen();
		assert.ok(screen.has("Модель"), screen.lines().join("\n"));
		assert.ok(screen.has("RECENT"), "Recent-блок");
		await app.key("right");
		await app.wait((s) => s.has("thinking → high"));
		await app.key("down");
		await app.key("enter");
		await app.wait((s) => s.has("Модель: demo/alt-model"));
	} finally {
		await app.close();
	}
});

test("PTY /model: клик мышью выбирает строку", async () => {
	const app = await boot("model");
	try {
		await app.wait((s) => s.has("Alt Model"));
		await app.clickText("Alt Model", 4);
		await app.wait((s) => s.has("Модель: demo/alt-model"));
	} finally {
		await app.close();
	}
});

test("PTY /sessions: список и переключение на сессию", async () => {
	const app = await boot("sessions");
	try {
		await app.wait((s) => s.has("Рефакторинг авторизации") && s.has("Починить MCP-сервер"));
		await app.key("enter");
		await app.wait((s) => s.has("Сессия:"));
	} finally {
		await app.close();
	}
});

test("PTY /sessions: недоступная модель → fallback-пикер", async () => {
	const app = await boot("sessions", 100, 34, "missing-model");
	try {
		await app.wait((s) => s.has("Рефакторинг авторизации"));
		await app.key("enter");
		const screen = await app.wait((s) => s.has("Модель недоступна") && s.has("demo/demo-model"));
		assert.ok(screen.has("ghost/model"), screen.lines().join("\n"));
		await app.key("enter");
		await app.wait((s) => s.has("Сессия:"));
	} finally {
		await app.close();
	}
});

test("PTY /sessions: n создаёт новую сессию", async () => {
	const app = await boot("sessions");
	try {
		await app.wait((s) => s.has("Рефакторинг авторизации"));
		await app.key("n");
		await app.wait((s) => s.has("Новая сессия"));
	} finally {
		await app.close();
	}
});

test("PTY /tree: дерево, метка и возврат текста в инпут", async () => {
	const app = await boot("tree");
	try {
		const screen = await app.wait((s) => s.has("Подход A") && s.has("[milestone]"));
		assert.ok(screen.has("Дерево диалога"));
		assert.ok(screen.has("Подход B"));
		await app.key("l");
		await app.wait((s) => s.has("Метка"));
		await app.write("checkpoint");
		await app.key("enter");
		await app.wait((s) => s.has("Метка: checkpoint"));
		await app.key("enter");
		await app.wait((s) => s.has("Ветка переключена") && s.has("Сделай фичу"));
	} finally {
		await app.close();
	}
});

test("PTY /mcp: статусы, Space и рестарт RPC на той же сессии", async () => {
	const app = await boot("mcp");
	try {
		const screen = await app.wait((s) => s.has("alpha") && s.has("beta") && s.has("gamma"));
		assert.ok(screen.has("active"), screen.lines().join("\n"));
		assert.ok(screen.has("disabled"), screen.lines().join("\n"));
		await app.key("space");
		await app.wait((s) => s.has("alpha: выключен"));
		await app.key("r");
		const after = await app.wait((s) => s.has("Активных MCP: 0"));
		assert.ok(after.has("сессия восстановлена"), after.lines().join("\n"));
	} finally {
		await app.close();
	}
});

test("PTY автокомплит /: фильтр, вставка и открытие /model", async () => {
	const app = await boot("autocomplete");
	try {
		await app.write("/");
		await app.wait((s) => s.has("/compact") || s.has("/clear"));
		await app.write("mo");
		await app.wait((s) => s.has("выбрать модель"));
		await app.key("enter");
		await app.wait((s) => s.has("> /model"));
		await app.key("enter");
		await app.wait((s) => s.has("Модель") && s.has("Alt Model"));
	} finally {
		await app.close();
	}
});

test("PTY автокомплит @: файлы рабочей директории", async () => {
	const app = await boot("autocomplete");
	try {
		await app.write("@src/feat");
		await app.wait((s) => s.has("src/features/management"), 25_000);
		await app.key("enter");
		await app.wait((s) => s.has("@src/features/management/"));
	} finally {
		await app.close();
	}
});

test("PTY extension_ui_request select: ответ уходит в транспорт", async () => {
	const app = await boot("extension");
	try {
		await app.wait((s) => s.has("Куда деплоить?") && s.has("production"));
		await app.key("down");
		await app.key("enter");
		const screen = await app.wait((s) => s.has("extension:") && s.has('"value":"production"'));
		assert.ok(screen.has("extension_ui_response"), screen.lines().join("\n"));
	} finally {
		await app.close();
	}
});
