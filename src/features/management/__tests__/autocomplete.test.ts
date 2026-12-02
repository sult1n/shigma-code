import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
	AutocompleteController,
	applyCompletion,
	autocompleteWindow,
	buildCommandIndex,
	buildFileIndex,
	commandItems,
	detectTrigger,
	searchCommands,
	searchFiles,
} from "../services/autocomplete.ts";
import { fuzzyScore } from "../services/fuzzy.ts";
import { builtinCatalog, SUPPORTED_COMMANDS } from "../../../format/commands.ts";

test("fuzzy: subsequence, границы слов и регистр", () => {
	assert.ok((fuzzyScore("mod", "model") ?? -1) > (fuzzyScore("mod", "сommodore") ?? -1));
	assert.equal(fuzzyScore("xyz", "model"), null);
	assert.ok((fuzzyScore("mp", "model-picker") ?? 0) > 0);
	assert.equal(fuzzyScore("", "anything"), 0);
});

test("каталог: все слэш-команды и алиасы, которые обещает README", () => {
	const expected = [
		"model", "models", "thinking", "sessions", "resume", "new", "fork", "tree",
		"prompts", "rewind", "mcp", "theme", "settings", "compact", "handoff", "export",
		"clear", "copy", "find", "logs", "help", "quit", "exit",
	];
	const names = new Set(builtinCatalog().map((command) => command.name));
	for (const name of expected) {
		assert.ok(names.has(name), `/${name} есть в каталоге автокомплита`);
		assert.ok(SUPPORTED_COMMANDS.has(name), `/${name} обрабатывается commandFrom`);
	}
});

test("autocomplete: / открывает список сразу, /models есть в каталоге", () => {
	// Пустой query после `/` — список должен открыться, а не ждать второй символ.
	assert.deepEqual(detectTrigger("/", 1), { kind: "slash", query: "", start: 0, end: 1 });
	const controller = new AutocompleteController({ catalog: builtinCatalog() });
	const state = controller.update("/");
	assert.ok(state, "попап открыт на одном `/`");
	assert.ok(state!.items.length > 0, "список команд не пуст");
	assert.equal(controller.update("/models")?.items[0]?.title, "/models", "fuzzy находит /models первым");
	const accepted = controller.accept("/models");
	assert.deepEqual(accepted, { text: "/models ", cursor: 8 });
	assert.ok(builtinCatalog().some((command) => command.name === "models"), "/models в каталоге");
});

test("autocomplete: / связывает встроенные и серверные команды", () => {
	const index = buildCommandIndex([{ name: "deploy", source: "skill", description: "Задеплоить" }]);
	assert.equal(searchCommands(index, "dep")[0]?.name, "deploy");
	assert.equal(searchCommands(index, "mod")[0]?.name, "model");
	assert.equal(searchCommands(index, "res")[0]?.name, "sessions");
	const items = commandItems(index, "sett");
	assert.equal(items[0]?.title, "/settings");
});

test("autocomplete: триггеры / и @", () => {
	assert.deepEqual(detectTrigger("/mo", 3), { kind: "slash", query: "mo", start: 0, end: 3 });
	assert.deepEqual(detectTrigger("hello @src/mo", 13), { kind: "mention", query: "src/mo", start: 6, end: 13 });
	assert.equal(detectTrigger("/model ", 7), null);
	assert.equal(detectTrigger("x /model", 8), null);
	const accepted = applyCompletion("hello @src/mo", detectTrigger("hello @src/mo", 13)!, "src/model.ts");
	assert.deepEqual(accepted, { text: "hello @src/model.ts ", cursor: 20 });
});

test("autocomplete: скользящее окно держит выбранный пункт видимым", () => {
	// Первая страница: выделение ещё не выходит за maxVisible.
	assert.deepEqual(autocompleteWindow(12, 0, 8), { start: 0, end: 8, selected: 0 });
	assert.deepEqual(autocompleteWindow(12, 7, 8), { start: 0, end: 8, selected: 7 });
	// Выделение на 9-м пункте прокручивает окно на одну строку вниз.
	assert.deepEqual(autocompleteWindow(12, 8, 8), { start: 1, end: 9, selected: 8 });
	// Последний пункт прижимает окно к концу списка.
	assert.deepEqual(autocompleteWindow(12, 11, 8), { start: 4, end: 12, selected: 11 });
	// Короткий список и невалидный индекс не выходят за границы.
	assert.deepEqual(autocompleteWindow(3, 99, 8), { start: 0, end: 3, selected: 2 });
	assert.deepEqual(autocompleteWindow(0, 0, 8), { start: 0, end: 0, selected: 0 });
});

test("autocomplete: индекс файлов уважает .gitignore и node_modules/.git", () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-files-"));
	try {
		mkdirSync(join(root, "src"), { recursive: true });
		mkdirSync(join(root, "dist"), { recursive: true });
		mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
		mkdirSync(join(root, ".git"), { recursive: true });
		writeFileSync(join(root, ".gitignore"), "dist/\nnode_modules/\n*.log\n!keep.log\n");
		writeFileSync(join(root, "src", "model-picker.ts"), "");
		writeFileSync(join(root, "src", "tree.ts"), "");
		writeFileSync(join(root, "dist", "bundle.js"), "");
		writeFileSync(join(root, "node_modules", "pkg", "index.js"), "");
		writeFileSync(join(root, ".git", "config"), "");
		writeFileSync(join(root, "debug.log"), "");
		writeFileSync(join(root, "keep.log"), "");
		writeFileSync(join(root, "README.md"), "");

		const files = buildFileIndex({ cwd: root });
		const paths = files.map((file) => file.relative).sort();
		assert.deepEqual(paths, [".gitignore", "README.md", "keep.log", "src/model-picker.ts", "src/tree.ts"]);
		const found = searchFiles(files, "model", 5);
		assert.equal(found[0]?.entry.relative, "src/model-picker.ts");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("autocomplete: контроллер принимает /model и @file", () => {
	const controller = new AutocompleteController({
		files: [
			{ path: "/w/src/model-picker.ts", relative: "src/model-picker.ts", name: "model-picker.ts", isDir: false },
			{ path: "/w/src/tree.ts", relative: "src/tree.ts", name: "tree.ts", isDir: false },
		],
	});
	const slash = controller.update("/mod");
	assert.equal(slash?.items[0]?.title, "/model");
	assert.match(slash?.items[0]?.description ?? "", /модель/);
	const accepted = controller.accept("/mod");
	assert.deepEqual(accepted, { text: "/model ", cursor: 7 });

	const mention = controller.update("посмотри @tree");
	assert.equal(mention?.items[0]?.title, "src/tree.ts");
	assert.equal(controller.accept("посмотри @tree")?.text, "посмотри @src/tree.ts ");
});
