import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
	ConfigStore,
	DEFAULT_CONFIG,
	configPath,
	loadConfig,
	parseCliArgs,
	type ConfigIO,
} from "../cli-config.ts";

test("CLI: все флаги и значения", () => {
	const parsed = parseCliArgs([
		"-c",
		"-r",
		"01a2",
		"--model=openai/gpt",
		"-p",
		"hello",
		"--theme",
		"tokyo-night",
		"--mock",
		"--config",
		"/tmp/x.json",
		"positional",
	]);
	assert.equal(parsed.continue, true);
	assert.equal(parsed.resume, "01a2");
	assert.equal(parsed.model, "openai/gpt");
	assert.equal(parsed.print, "hello");
	assert.equal(parsed.theme, "tokyo-night");
	assert.equal(parsed.mock, true);
	assert.equal(parsed.configPath, "/tmp/x.json");
	assert.deepEqual(parsed.positional, ["positional"]);
	assert.deepEqual(parsed.errors, []);
});

test("CLI: help/version, неизвестный флаг и пропущенное значение", () => {
	const parsed = parseCliArgs(["-h", "-v", "--bogus", "--theme"]);
	assert.equal(parsed.help, true);
	assert.equal(parsed.version, true);
	assert.ok(parsed.errors.some((error) => error.includes("--bogus")));
	assert.ok(parsed.errors.some((error) => error.includes("--theme")));
});

test("configPath: XDG_CONFIG_HOME и fallback в ~/.config", () => {
	assert.equal(configPath({ XDG_CONFIG_HOME: "/xdg" } as NodeJS.ProcessEnv, "/home/u"), "/xdg/shigma-code/config.json");
	assert.equal(configPath({} as NodeJS.ProcessEnv, "/home/u"), "/home/u/.config/shigma-code/config.json");
});

test("config: отсутствие файла → defaults", () => {
	const io: ConfigIO = {
		readFile: () => undefined,
		writeFile: () => undefined,
		mkdir: () => undefined,
	};
	const loaded = loadConfig("/tmp/config.json", io);
	assert.deepEqual(loaded.config, DEFAULT_CONFIG);
	assert.equal(loaded.config.terminalTitlePreset, "sparkle");
	assert.equal(loaded.config.terminalTitleSpeed, 0.6);
	assert.equal(loaded.config.toolDisplayVariant, 2);
	assert.equal(loaded.exists, false);
});

test("config: битый JSON → defaults + warning", () => {
	const loaded = loadConfig("/tmp/config.json", {
		readFile: () => "{broken",
		writeFile: () => undefined,
		mkdir: () => undefined,
	});
	assert.deepEqual(loaded.config, DEFAULT_CONFIG);
	assert.match(loaded.warning ?? "", /parse failed/);
});

test("config: валидные поля применяются, мусор игнорируется", () => {
	const loaded = loadConfig("/tmp/config.json", {
		readFile: () =>
			JSON.stringify({
				theme: "gruvbox",
				permissionMode: "plan mode",
				hideThinking: true,
				autoCollapseThinking: false,
				copyOnSelect: true,
				dockExpanded: true,
				collapseLongTurns: false,
				cancelWithEsc: true,
				terminalTitlePreset: "4",
				terminalTitleSpeed: 1.25,
				toolDisplayVariant: "full-stream",
				bogus: 1,
			}),
		writeFile: () => undefined,
		mkdir: () => undefined,
	});
	assert.equal(loaded.config.theme, "gruvbox");
	assert.equal(loaded.config.permissionMode, "plan mode");
	assert.equal(loaded.config.hideThinking, true);
	assert.equal(loaded.config.autoCollapseThinking, false);
	assert.equal(loaded.config.copyOnSelect, true);
	assert.equal(loaded.config.dockExpanded, true);
	assert.equal(loaded.config.collapseLongTurns, false);
	assert.equal(loaded.config.cancelWithEsc, true);
	assert.equal(loaded.config.terminalTitlePreset, "pulse");
	assert.equal(loaded.config.terminalTitleSpeed, 1.25);
	assert.equal(loaded.config.toolDisplayVariant, 3);
});

test("config: read-only/ошибка записи → warning, приложение живо", () => {
	const memory = new Map<string, string>();
	let failWrites = false;
	const io: ConfigIO = {
		readFile: (path) => memory.get(path),
		writeFile: (path, data) => {
			if (failWrites) throw new Error("EROFS: read-only file system");
			memory.set(path, data);
		},
		mkdir: () => undefined,
	};
	const path = "/ro/config.json";
	const store = new ConfigStore({ path, io });
	const saved = store.set({ theme: "catppuccin" });
	assert.equal(saved.ok, true);
	assert.equal(store.config.theme, "catppuccin");
	failWrites = true;
	const failed = store.set({ hideThinking: true });
	assert.equal(failed.ok, false);
	assert.match(failed.warning ?? "", /read-only/);
	// Значение применилось в памяти, несмотря на ошибку диска.
	assert.equal(store.config.hideThinking, true);
});

test("config: сохранение и повторная загрузка через настоящий файл", () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-config-"));
	try {
		const path = join(root, "nested", "config.json");
		const store = new ConfigStore({ path });
		store.set({ theme: "tokyo-night", copyOnSelect: true, toolDisplayVariant: 1 });
		const loaded = loadConfig(path);
		assert.equal(loaded.config.theme, "tokyo-night");
		assert.equal(loaded.config.copyOnSelect, true);
		assert.equal(loaded.config.toolDisplayVariant, 1);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
