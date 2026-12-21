import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
	AutocompleteController,
	BUILTIN_COMMANDS,
	applyCompletion,
	autocompleteWindow,
	buildCommandIndex,
	buildFileIndex,
	commandItems,
	detectTrigger,
	fileItems,
	searchCommands,
	searchFiles,
} from "../services/autocomplete.ts";
import {
	AUTOCOMPLETE_DEFAULT_WIDTH,
	AUTOCOMPLETE_FOOTER_HINT,
	AUTOCOMPLETE_TITLE_WIDTH,
	autocompleteFooterCount,
	autocompletePopupWidth,
	autocompleteRowParts,
	autocompleteTitleWidth,
} from "../ui/autocomplete-popup.ts";
import { fuzzyScore } from "../services/fuzzy.ts";
import { COMMAND_HELP, builtinCatalog, SUPPORTED_COMMANDS } from "../../../format/commands.ts";
import { DEFAULT_THEME_TOKENS } from "../types.ts";

test("fuzzy: subsequence, границы слов и регистр", () => {
	assert.ok((fuzzyScore("mod", "model") ?? -1) > (fuzzyScore("mod", "сommodore") ?? -1));
	assert.equal(fuzzyScore("xyz", "model"), null);
	assert.ok((fuzzyScore("mp", "model-picker") ?? 0) > 0);
	assert.equal(fuzzyScore("", "anything"), 0);
});

test("каталог: все слэш-команды и алиасы, которые обещает README", () => {
	const expected = [
		"model", "models", "switch", "thinking", "sessions", "resume", "name", "new", "fork", "tree",
		"prompts", "rewind", "mcp", "agents", "subagents", "skills", "theme", "settings", "compact", "handoff", "export",
		"clear", "copy", "find", "logs", "help", "quit", "exit", "goal", "guided-goal", "btw", "vibe", "precise", "loop", "fresh",
	];
	const names = new Set(builtinCatalog().map((command) => command.name));
	for (const name of expected) {
		assert.ok(names.has(name), `/${name} есть в каталоге автокомплита`);
		assert.ok(SUPPORTED_COMMANDS.has(name), `/${name} обрабатывается commandFrom`);
	}
	assert.match(COMMAND_HELP, /\/guided-goal — Have the agent interview you in chat, then set up goal mode/);
});

test("каталог: видимые имена и описания только на английском", () => {
	const cyrillic = /[\u0400-\u04ff]/;
	for (const command of [...builtinCatalog(), ...BUILTIN_COMMANDS]) {
		assert.doesNotMatch(command.name, cyrillic, `имя /${command.name}`);
		assert.doesNotMatch(command.description ?? "", cyrillic, `описание /${command.name}`);
	}
	const directory = fileItems(
		[{ path: "/w/src", relative: "src", name: "src", isDir: true }],
		"",
	)[0];
	assert.equal(directory?.description, "directory");
});

test("autocomplete popup: ширина, строка и подсказка совпадают с макетом", () => {
	assert.equal(AUTOCOMPLETE_DEFAULT_WIDTH, 72);
	assert.equal(autocompletePopupWidth(120), 72);
	assert.equal(autocompletePopupWidth(60), 56);
	assert.equal(autocompleteFooterCount(0, 26), "1/26 ↑ ↓");
	assert.equal(autocompleteFooterCount(25, 26), "26/26 ↑ ↓");
	assert.equal(AUTOCOMPLETE_FOOTER_HINT, "Tab complete · Enter run · Esc hide");
	assert.equal(autocompleteTitleWidth("slash", ["/model", "/sessions"]), AUTOCOMPLETE_TITLE_WIDTH);
	assert.equal(autocompleteTitleWidth("mention", ["src/features/management"]), "src/features/management".length);

	const item = { id: "cmd:model", title: "/model", description: "select model and thinking level" };
	const parts = autocompleteRowParts(item, true, 71, DEFAULT_THEME_TOKENS);
	assert.equal(parts[0]?.text, "▸ ");
	assert.equal(parts[0]?.fg, DEFAULT_THEME_TOKENS.accent);
	assert.equal(parts[1]?.text, "/model".padEnd(AUTOCOMPLETE_TITLE_WIDTH));
	assert.equal(parts[1]?.bold, true);
	assert.equal(parts[2]?.fg, DEFAULT_THEME_TOKENS.muted);
	assert.match(parts[2]?.text ?? "", /^  select model/);

	const idle = autocompleteRowParts(item, false, 71, DEFAULT_THEME_TOKENS);
	assert.equal(idle[0]?.text, "  ");
	assert.equal(idle[1]?.bold, false);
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

test("autocomplete: точное имя не проигрывает более длинному fuzzy-совпадению", () => {
	const index = buildCommandIndex([
		...builtinCatalog(),
		{ name: "modelpreset", source: "builtin", description: "Manage model presets" },
	]);
	assert.equal(searchCommands(index, "model")[0]?.name, "model");
	assert.equal(commandItems(index, "model")[0]?.title, "/model");
	assert.equal(searchCommands(index, "models")[0]?.name, "models");
	assert.ok(searchCommands(index, "modelp")[0]?.name.includes("modelpreset"));
});

test("autocomplete: / связывает встроенные и серверные команды", () => {
	const index = buildCommandIndex([{ name: "deploy", source: "skill", description: "Задеплоить" }]);
	assert.equal(searchCommands(index, "dep")[0]?.name, "deploy");
	assert.equal(searchCommands(index, "mod")[0]?.name, "model");
	assert.equal(searchCommands(index, "res")[0]?.name, "sessions");
	const items = commandItems(index, "sett");
	assert.equal(items[0]?.title, "/settings");
});

test("autocomplete: мёртвые TUI-команды omp не попадают в индекс", () => {
	const dead = [
		"themes", "editor", "app", "auth", "login", "logout", "config", "update", "upgrade",
	];
	const index = buildCommandIndex(dead.map((name) => ({ name, source: "builtin" })));
	const names = new Set(index.commands.map((command) => command.name));
	for (const name of dead) {
		assert.ok(!names.has(name), `/${name} не показывается в автокомплите`);
	}
});

test("autocomplete: shigma-code builtins идут первыми в заданном порядке", () => {
	const index = buildCommandIndex(builtinCatalog());
	assert.deepEqual(
		index.commands.map((command) => command.name).slice(0, 29),
		[
			"models", "model", "switch", "sessions", "resume", "goal", "guided-goal", "btw", "vibe", "precise", "loop", "fresh", "thinking", "effort", "mcp",
			"agents", "subagents", "prompts", "rewind", "tree", "theme", "settings", "logs", "clear", "copy", "find", "new", "quit", "exit",
		],
	);
});

test("autocomplete: custom-команды не обгоняют builtins и идут по алфавиту", () => {
	const index = buildCommandIndex([
		...builtinCatalog(),
		{ name: "deploy", source: "skill", description: "deploy service" },
		{ name: "review", source: "mcp", description: "review changes" },
		{ name: "aaa", source: "other", description: "first custom" },
	]);
	const names = index.commands.map((command) => command.name);
	const lastBuiltin = Math.max(...BUILTIN_COMMANDS.map((command) => names.indexOf(command.name)));
	assert.ok(names.indexOf("aaa") > lastBuiltin);
	assert.deepEqual(names.slice(-3), ["aaa", "deploy", "review"]);
	assert.notEqual(names[0], "aaa", "custom-команда не может быть первой при пустом query");
});

test("autocomplete: алиасы стоят рядом с канонической командой", () => {
	const index = buildCommandIndex([
		...builtinCatalog(),
		{ name: "deploy", source: "skill", description: "deploy service", aliases: ["ship"] },
		{ name: "ship", source: "skill", description: "deploy alias" },
	]);
	const names = index.commands.map((command) => command.name);
	assert.equal(names.indexOf("model"), names.indexOf("models") + 1);
	assert.equal(names.indexOf("resume"), names.indexOf("sessions") + 1);
	assert.equal(names.indexOf("rewind"), names.indexOf("prompts") + 1);
	assert.equal(names.indexOf("exit"), names.indexOf("quit") + 1);
	assert.equal(names.indexOf("ship"), names.indexOf("deploy") + 1);
});

test("autocomplete: fuzzy-поиск продолжает находить custom-команды", () => {
	const index = buildCommandIndex([
		...builtinCatalog(),
		{ name: "deploy", source: "skill", description: "deploy service" },
	]);
	assert.equal(searchCommands(index, "dpl")[0]?.name, "deploy");
	assert.equal(searchCommands(index, "deploy")[0]?.name, "deploy");
	assert.equal(commandItems(index, "dpl")[0]?.title, "/deploy");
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

test("autocomplete: список и счётчик не ограничены константой 30", () => {
	const many = Array.from({ length: 45 }, (_, index) => ({
		name: `cmd${index}`,
		source: "skill",
		description: `command ${index}`,
	}));
	const controller = new AutocompleteController({ catalog: many });
	const state = controller.update("/cmd");
	assert.ok(state);
	assert.ok(state!.items.length >= 45, "все 45 совпадений доступны в списке");
	for (const command of many) {
		assert.ok(state!.items.some((item) => item.title === `/${command.name}`), `/${command.name} в списке`);
	}
	const filtered = controller.update("/cmd4");
	assert.equal(
		filtered?.items.filter((item) => item.title.startsWith("/cmd4")).length,
		6,
		"cmd4 + cmd40..cmd44",
	);
	const files = Array.from({ length: 35 }, (_, index) => ({
		path: `/w/file${index}.ts`,
		relative: `file${index}.ts`,
		name: `file${index}.ts`,
		isDir: false,
	}));
	const mention = new AutocompleteController({ files }).update("@file");
	assert.equal(mention?.items.length, 35);
});

test("autocomplete: setCwd сбрасывает file index и пересчитывает открытый @mention", () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-autocomplete-cwd-"));
	try {
		const dirA = join(root, "a");
		const dirB = join(root, "b");
		mkdirSync(dirA);
		mkdirSync(dirB);
		writeFileSync(join(dirA, "alpha.ts"), "a");
		writeFileSync(join(dirB, "beta.ts"), "b");

		const open = new AutocompleteController({ files: buildFileIndex({ cwd: dirA }) });
		const before = open.update("@");
		assert.equal(before?.items[0]?.title, "alpha.ts");
		open.setCwd(dirB);
		const after = open.state;
		assert.equal(after?.items[0]?.title, "beta.ts");
		assert.ok(!after?.items.some((item) => item.title === "alpha.ts"));

		const lazy = new AutocompleteController({ cwd: dirA, files: buildFileIndex({ cwd: dirA }) });
		lazy.update("@");
		lazy.close();
		lazy.setCwd(dirB);
		lazy.ensureFiles();
		assert.equal(lazy.update("@")?.items[0]?.title, "beta.ts");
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
	assert.match(slash?.items[0]?.description ?? "", /select model/);
	const accepted = controller.accept("/mod");
	assert.deepEqual(accepted, { text: "/model ", cursor: 7 });

	const mention = controller.update("посмотри @tree");
	assert.equal(mention?.items[0]?.title, "src/tree.ts");
	assert.equal(controller.accept("посмотри @tree")?.text, "посмотри @src/tree.ts ");
});
