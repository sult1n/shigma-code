import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@opentui/core/testing";
import { App } from "../app.ts";
import {
	ANIMATION_SPEED_PRESETS,
	DEFAULT_ANIMATION_SPEED,
	animationTickMs,
	composerRuleFlashColor,
	formatAnimationSpeed,
	nextAnimationSpeed,
	normalizeAnimationSpeed,
	subagentSpinnerColor,
	subagentSpinnerForTick,
	thinkingStarForTick,
	toolPulseColor,
} from "../animation.ts";
import { buildTranscriptLines } from "../transcript.ts";
import { formatGenerationLine } from "../generation-status.ts";
import { initialState } from "../../state/reducer.ts";
import type { UiState } from "../../state/types.ts";
import { BUILTIN_THEMES } from "../../themes/builtin.ts";
import { DEFAULT_THEME, loadThemes } from "../../themes/index.ts";
import { DEFAULT_SETTINGS, SettingsStore, describeSettings } from "../../features/management/services/settings-store.ts";
import { DEFAULT_CONFIG, loadConfig, type ConfigIO } from "../../features/resilience/cli-config.ts";

const COLORS = BUILTIN_THEMES["claude-dark"]!.colors;

const HANDLERS = {
	onSubmit() {},
	onAbort() {},
	onQuit() {},
	onToggleThinking() {},
	onToggleTool() {},
	onToggleTurnGroup() {},
	onToggleThinkingVisibility() {},
	onToggleAll() {},
	onToggleDock() {},
	onKillJob() {},
	onNewOutput() {},
	onSelectionFinished() {},
};

function baseState(overrides: Partial<UiState> = {}): UiState {
	return { ...initialState(), ...overrides };
}

test("animation speed: дефолт 0.60x ≈ 83ms, пресеты и клэмп 0.20–2.00", () => {
	assert.equal(DEFAULT_ANIMATION_SPEED, 0.6);
	assert.equal(DEFAULT_SETTINGS.animationSpeed, 0.6);
	assert.equal(DEFAULT_CONFIG.animationSpeed, 0.6);
	assert.equal(animationTickMs(0.6), 83);
	assert.equal(animationTickMs(1), 50);
	assert.equal(animationTickMs(0.35), Math.round(50 / 0.35));
	assert.equal(normalizeAnimationSpeed(0.1), 0.2);
	assert.equal(normalizeAnimationSpeed(5), 2);
	assert.equal(normalizeAnimationSpeed(Number.NaN), 0.6);
	assert.equal(formatAnimationSpeed(0.6), "0.60x");
	assert.equal(formatAnimationSpeed(1), "1.00x");
	assert.deepEqual([...ANIMATION_SPEED_PRESETS], [0.35, 0.6, 1, 1.6]);
	assert.equal(nextAnimationSpeed(0.6, 1), 1);
	assert.equal(nextAnimationSpeed(0.6, -1), 0.35);
	assert.equal(nextAnimationSpeed(1.6, 1), 0.35);
	assert.equal(nextAnimationSpeed(0.35, -1), 1.6);
});

test("config/settings: animationSpeed сохраняется, клэмпится и читается read-only fallback", () => {
	const loaded = loadConfig("/tmp/config.json", {
		readFile: () => JSON.stringify({ animationSpeed: 1.6 }),
		writeFile: () => undefined,
		mkdir: () => undefined,
	});
	assert.equal(loaded.config.animationSpeed, 1.6);
	const clamped = loadConfig("/tmp/config.json", {
		readFile: () => JSON.stringify({ animationSpeed: 0.01 }),
		writeFile: () => undefined,
		mkdir: () => undefined,
	});
	assert.equal(clamped.config.animationSpeed, 0.2);

	let saved: number | undefined;
	const store = new SettingsStore({}, {
		load: () => ({ animationSpeed: 0.6 }),
		save: (value) => {
			saved = value.animationSpeed;
		},
	});
	assert.equal(store.current.animationSpeed, 0.6);
	store.set({ animationSpeed: 1.6 });
	assert.equal(saved, 1.6);
	assert.equal(describeSettings(store.current).find((row) => row.key === "animationSpeed")?.value, "1.60x");

	const readonly: ConfigIO = {
		readFile: () => undefined,
		writeFile: () => {
			throw new Error("EROFS");
		},
		mkdir: () => undefined,
	};
	const ro = new SettingsStore({}, {
		load: () => undefined,
		save: () => {
			throw new Error("read-only");
		},
	});
	ro.set({ animationSpeed: 1 });
	assert.equal(ro.current.animationSpeed, 1, "in-memory speed still applies in read-only sandbox");
	const roIo = loadConfig("/ro/config.json", readonly);
	assert.equal(roIo.config.animationSpeed, 0.6);
});

test("thinking star: меняется каждые 2 тика, завершённый — статичный ✻", () => {
	const expected = ["·", "·", "✢", "✢", "✳", "✳", "✶", "✶", "✻", "✻", "✽", "✽", "·"];
	assert.deepEqual(Array.from({ length: 13 }, (_, tick) => thinkingStarForTick(tick, true)), expected);
	assert.equal(thinkingStarForTick(7, false), "✻");
});

test("thinking header: активная звездочка, завершённая статична; тело с вертикальной линией", () => {
	const active = baseState({
		blocks: [{ kind: "thinking", id: "t", text: "one two three", startedAt: 0, expanded: true }],
	});
	const activeLines = buildTranscriptLines(active, COLORS, 80, 1000, { thinkingStar: "✳" });
	assert.ok(activeLines.some((line) => line.text.startsWith("✳ Thinking")), activeLines.map((line) => line.text).join("\n"));
	const body = activeLines.filter((line) => line.kind === "thinking" && !line.click);
	assert.ok(body.length >= 1);
	for (const line of body) {
		assert.ok(line.text.startsWith("  │ "), line.text);
		assert.equal(line.parts[0]?.text, "  │ ", line.text);
	}

	const completed = baseState({
		blocks: [{ kind: "thinking", id: "t", text: "done", startedAt: 0, endedAt: 1000, durationMs: 1000, expanded: true }],
	});
	const completedLines = buildTranscriptLines(completed, COLORS, 80, 2000, { thinkingStar: "✳" });
	assert.ok(completedLines.some((line) => line.text.startsWith("✻ Thinking")), completedLines.map((line) => line.text).join("\n"));
	assert.ok(!completedLines.some((line) => line.text.startsWith("✳ Thinking")));
});

test("thinking header and Gen Bar format the same token count identically", () => {
	const state = baseState({
		blocks: [{ kind: "thinking", id: "t", text: "x".repeat(4500), startedAt: 0, expanded: false }],
	});
	const lines = buildTranscriptLines(state, COLORS, 100, 1000, { thinkingStar: "✻" });
	const header = lines.find((line) => line.click?.kind === "thinking")!;
	assert.match(header.text, /1\.1k tokens/);
	const gen = formatGenerationLine({ frame: 0, action: "Thinking", startedAt: 0, now: 1000, tokens: 1125 });
	assert.match(gen, /↑ 1\.1k tokens/);
	assert.ok(header.text.includes("1.1k tokens") && gen.includes("↑ 1.1k tokens"));
});

test("user highlight and tool pulse/flash colors", () => {
	const user = baseState({
		blocks: [
			{ kind: "user", id: "u1", text: "hello" },
			{ kind: "tool", id: "t1", name: "read", args: { path: "a.ts" }, status: "pending", output: "", expanded: false },
			{ kind: "tool", id: "t2", name: "read", args: { path: "b.ts" }, status: "ok", output: "", expanded: false },
			{ kind: "tool", id: "t3", name: "read", args: { path: "c.ts" }, status: "error", output: "boom", expanded: false },
		],
	});
	const lines = buildTranscriptLines(user, COLORS, 100, 0, {
		highlightUserId: "u1",
		toolPulseColor: COLORS.dim,
		toolFlashIds: new Set(["t2"]),
	});
	const userLine = lines.find((line) => line.kind === "user")!;
	assert.notEqual(userLine.bg, COLORS.userBg);
	assert.equal(userLine.parts[0]?.bg, COLORS.accent, "left accent strip");
	const tools = lines.filter((line) => line.kind === "tool" && line.click);
	const pending = tools.find((line) => line.click?.id === "t1")!;
	assert.equal(pending.parts[0]?.fg, COLORS.dim, "running tool dot follows pulse color");
	const flashed = tools.find((line) => line.click?.id === "t2")!;
	assert.equal(flashed.parts[1]?.fg, COLORS.success, "completed tool summary flashes --success");
	const failed = tools.find((line) => line.click?.id === "t3")!;
	assert.equal(failed.parts[1]?.fg, COLORS.warn, "failed tool stays --warn");
});

test("subagent spinner: ◐◓◑◒ каждые 2 тика, мягкая пульсация акцента, tool pulse cycle", () => {
	assert.deepEqual(
		Array.from({ length: 9 }, (_, tick) => subagentSpinnerForTick(tick)),
		["◐", "◐", "◓", "◓", "◑", "◑", "◒", "◒", "◐"],
	);
	assert.notEqual(subagentSpinnerColor(COLORS, 0), COLORS.accent);
	assert.equal(subagentSpinnerColor(COLORS, 4), COLORS.accent);
	assert.equal(toolPulseColor(COLORS, 0), COLORS.dim);
	assert.equal(toolPulseColor(COLORS, 4), COLORS.accent);
	assert.equal(toolPulseColor(COLORS, 8), COLORS.fg);
	assert.equal(toolPulseColor(COLORS, 12), COLORS.accent);
	assert.equal(toolPulseColor(COLORS, 16), COLORS.dim);
	assert.notEqual(toolPulseColor(COLORS, 2), COLORS.dim);
	assert.notEqual(toolPulseColor(COLORS, 2), COLORS.accent);
	assert.equal(composerRuleFlashColor(COLORS, 0), COLORS.warn);
	assert.equal(composerRuleFlashColor(COLORS, 1), COLORS.rule);
	assert.notEqual(composerRuleFlashColor(COLORS, 0.4), COLORS.warn);
	assert.notEqual(composerRuleFlashColor(COLORS, 0.4), COLORS.rule);
});

test("App: анимационный таймер масштабируется и останавливается в простое", async () => {
	const { renderer, dispose } = await createTestRenderer({ width: 100, height: 30 });
	const app = new App(renderer, loadThemes().get(DEFAULT_THEME), { version: "test", cwd: "/tmp" }, HANDLERS as never);
	type Internals = {
		animationTimer?: ReturnType<typeof setTimeout>;
		animationTimerDelay: number;
		animationTick: number;
		promptFlashTimer?: ReturnType<typeof setTimeout>;
		composerFlashTimer?: ReturnType<typeof setTimeout>;
		flashTimers: Set<ReturnType<typeof setTimeout>>;
	};
	const internals = app as unknown as Internals;
	try {
		assert.equal(internals.animationTimer, undefined, "idle App must not run animation timer");
		app.setGeneration({ action: "Thinking", startedAt: Date.now(), tokens: 0 });
		assert.ok(internals.animationTimer, "active generation starts animation timer");
		assert.equal(internals.animationTimerDelay, 83);
		app.setAnimationSpeed(1);
		assert.equal(internals.animationTimerDelay, 50);
		app.setAnimationSpeed(0.6);
		assert.equal(internals.animationTimerDelay, 83);
		app.setGeneration(undefined);
		assert.equal(internals.animationTimer, undefined, "generation end stops animation timer");

		app.setState(baseState({
			blocks: [{ kind: "thinking", id: "t", text: "x", startedAt: Date.now(), expanded: false }],
		}));
		assert.ok(internals.animationTimer, "active Thinking starts animation timer");
		app.setState(baseState({
			blocks: [{ kind: "thinking", id: "t", text: "x", startedAt: Date.now() - 100, endedAt: Date.now(), expanded: false }],
		}));
		assert.equal(internals.animationTimer, undefined, "completed Thinking stops animation timer");

		app.setState(baseState({ blocks: [{ kind: "user", id: "u1", text: "hello" }] }));
		app.jumpToPrompt("u1");
		assert.ok(internals.promptFlashTimer, "jump starts prompt flash");
		app.cancelTransientAnimations();
		assert.equal(internals.promptFlashTimer, undefined, "cancel clears flash timers");
		assert.equal(internals.flashTimers.size, 0);

		// Esc-flash использует свой плавный таймер и чистится abort/cancel.
		app.cancelTransientAnimations();
		app.flashComposerRule();
		assert.ok(internals.composerFlashTimer, "Esc flash schedules smooth fade timer after abort pause");
		app.cancelTransientAnimations();
		assert.equal(internals.composerFlashTimer, undefined);
		assert.equal(internals.flashTimers.size, 0);
	} finally {
		app.destroy();
		await dispose();
	}
});
