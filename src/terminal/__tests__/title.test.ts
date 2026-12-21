import assert from "node:assert/strict";
import test from "node:test";
import {
	DEFAULT_TERMINAL_TITLE_PRESET,
	DEFAULT_TERMINAL_TITLE_SPEED,
	TERMINAL_TITLE_PRESETS,
	TERMINAL_TITLE_PUSH,
	TERMINAL_TITLE_RESET,
	buildTerminalTitle,
	createTerminalTitle,
	cycleTerminalTitlePreset,
	findTerminalTitlePreset,
	formatTerminalTitleSpeed,
	normalizeTerminalTitlePreset,
	normalizeTerminalTitleSpeed,
	terminalTitleIntervalMs,
	terminalTitlePresetLabel,
} from "../title.ts";

function oscTitles(writes: readonly string[]): string[] {
	return writes
		.filter((sequence) => sequence.startsWith("\x1b]0;") && sequence.endsWith("\x07"))
		.map((sequence) => sequence.slice(4, -1));
}

test("title: все 6 пресетов и состояния рендерятся по спецификации", () => {
	assert.equal(TERMINAL_TITLE_PRESETS.length, 6);
	const cases: Array<[preset: string, expected: Record<string, string>]> = [
		[
			"omp",
			{
				idle: "✦ shigma · app",
				thinking: "⠋ shigma · app",
				generating: "⠋ shigma · app",
				tool: "⠋ shigma · bash · app",
				agents: "◐ shigma · 2 agents · app",
				ask: "? shigma · ask · app",
				done: "✓ shigma · app",
				error: "! shigma · error · app",
			},
		],
		[
			"sparkle",
			{
				idle: "✻ shigma · app",
				thinking: "· shigma · thinking · app",
				generating: "· shigma · writing · app",
				tool: "◰ shigma · bash · app",
				agents: "· shigma · 2 agents · app",
				ask: "◆ shigma · input needed · app",
				done: "✓ shigma · ready · app",
				error: "✕ shigma · error · app",
			},
		],
		[
			"wave",
			{
				idle: "shigma · app",
				thinking: "▓░░░░ shigma · app",
				generating: "▓░░░░ shigma · app",
				tool: "▸░░░░ shigma · bash · app",
				agents: "▓░░░░ 2a · shigma · app",
				ask: "[ ? ] shigma · answer · app",
				done: "▓▓▓▓▓ shigma · done · app",
				error: "[ ! ] shigma · error · app",
			},
		],
		[
			"pulse",
			{
				idle: "○ shigma · app",
				thinking: "○ shigma · app",
				generating: "○ shigma · app",
				tool: "▸ shigma · bash · app",
				agents: "○ shigma · 2 agents · app",
				ask: "◈ shigma · ask · app",
				done: "● shigma · done · app",
				error: "× shigma · error · app",
			},
		],
		[
			"telemetry",
			{
				idle: "shigma · app",
				thinking: "⠋ Thinking · app",
				generating: "⠋ Writing · app",
				tool: "⠋ Bash · app",
				agents: "◐ 2 agents · app",
				ask: "? Needs input · app",
				done: "✓ Done · app",
				error: "! Failed · app",
			},
		],
		[
			"geo",
			{
				idle: "◫ shigma · app",
				thinking: "▖ shigma · app",
				generating: "▖ shigma · app",
				tool: "◰ shigma · bash · app",
				agents: "◰ shigma · 2a · app",
				ask: "▣ shigma · ask · app",
				done: "■ shigma · done · app",
				error: "▤ shigma · err · app",
			},
		],
	];
	for (const [preset, expected] of cases) {
		for (const [state, output] of Object.entries(expected)) {
			assert.equal(
				buildTerminalTitle("app", state as never, 0, { preset }),
				output,
				`${preset}/${state}`,
			);
		}
	}
});

test("title: пресет 2 (Claude Sparkle) и скорость 0.60 — дефолты; таймер и данные подставляются", () => {
	assert.equal(DEFAULT_TERMINAL_TITLE_PRESET, "sparkle");
	assert.equal(DEFAULT_TERMINAL_TITLE_SPEED, 0.6);
	assert.equal(terminalTitleIntervalMs(), 119);
	assert.equal(formatTerminalTitleSpeed(0.6), "0.60x");
	assert.equal(terminalTitlePresetLabel("sparkle"), "2. Claude Sparkle");
	assert.equal(buildTerminalTitle("app", "idle", 0), "✻ shigma · app");
	assert.equal(buildTerminalTitle("app", "thinking", 0), "· shigma · thinking · app");
	assert.equal(
		buildTerminalTitle("app", "thinking", 0, { elapsedSeconds: 14 }),
		"· shigma · thinking · 14s · app",
	);
	assert.equal(buildTerminalTitle("app", "done", 0, { elapsedSeconds: 14 }), "✓ shigma · ready · 14s · app");
	assert.equal(buildTerminalTitle("app", "tool", 0, { toolName: "grep" }), "◰ shigma · grep · app");
	assert.equal(buildTerminalTitle("app", "agents", 0, { agentCount: 3 }), "· shigma · 3 agents · app");
	assert.equal(buildTerminalTitle("app", "agents", 0, { agentCount: 1 }), "· shigma · 1 agent · app");
	assert.equal(
		buildTerminalTitle("app", "thinking", 0, { preset: "telemetry", elapsedSeconds: 14 }),
		"⠋ Thinking 14s · app",
	);
	assert.equal(
		buildTerminalTitle("app", "tool", 0, { preset: "telemetry", toolName: "grep", elapsedSeconds: 14 }),
		"⠋ Grep 14s · app",
	);
});

test("title: нормализация пресетов и скоростей", () => {
	assert.equal(normalizeTerminalTitlePreset(1), "omp");
	assert.equal(normalizeTerminalTitlePreset("2"), "sparkle");
	assert.equal(normalizeTerminalTitlePreset("Claude Sparkle"), "sparkle");
	assert.equal(normalizeTerminalTitlePreset("bogus"), "sparkle");
	assert.equal(findTerminalTitlePreset("geo")?.number, 6);
	assert.equal(findTerminalTitlePreset("bogus"), undefined);
	assert.equal(cycleTerminalTitlePreset("sparkle", 1), "wave");
	assert.equal(cycleTerminalTitlePreset("omp", -1), "geo");
	assert.equal(normalizeTerminalTitleSpeed(0.01), 0.25);
	assert.equal(normalizeTerminalTitleSpeed(99), 2);
	assert.equal(normalizeTerminalTitleSpeed(Number.NaN), 0.6);
});

test("title: label санитизируется от escape/control, пробелов и длины", () => {
	assert.equal(
		buildTerminalTitle("\x1b]0;hacked\x07task\x1b[31m  red\x07\n\tnext", "idle", 0),
		"✻ shigma · task red next",
	);
	const cleaned = buildTerminalTitle("a\x1b]2;pwn\x07\x1b[2Jb\x9d0;c\x9c\x00\x7f", "error", 0);
	assert.equal(cleaned, "✕ shigma · error · ab");
	assert.ok(!cleaned.includes("\x1b"));
	assert.ok(!cleaned.includes("\x07"));

	const long = "x".repeat(120);
	assert.equal(buildTerminalTitle(long, "idle", 0), `✻ shigma · ${"x".repeat(80)}`);
	assert.equal(buildTerminalTitle("abcdef", "idle", 0, { maxLabelLength: 3 }), "✻ shigma · abc");
	assert.equal(buildTerminalTitle("", "idle", 0), "✻ shigma");
});

test("createTerminalTitle: первая запись делает push + OSC 0, повторы дедуплицируются", () => {
	const writes: string[] = [];
	const title = createTerminalTitle({
		write: (sequence) => writes.push(sequence),
		isTTY: true,
		env: {},
	});

	assert.equal(title.current(), undefined);
	title.setLabel("build");
	assert.deepEqual(writes, [TERMINAL_TITLE_PUSH, "\x1b]0;✻ shigma · build\x07"]);
	assert.equal(title.current(), "✻ shigma · build");

	title.setLabel("build");
	title.setLabel("  build ");
	assert.equal(writes.length, 2, "одинаковый санитизированный заголовок не пишется повторно");

	title.setLabel("test");
	assert.equal(writes.length, 3);
	assert.equal(writes[2], "\x1b]0;✻ shigma · test\x07");

	title.setState("error");
	title.setState("error");
	assert.equal(writes.length, 4);
	assert.equal(writes[3], "\x1b]0;✕ shigma · error · test\x07");

	title.setPreset("omp");
	assert.equal(writes.at(-1), "\x1b]0;! shigma · error · test\x07");

	title.setState("ask");
	assert.equal(writes.at(-1), "\x1b]0;? shigma · ask · test\x07");

	title.setLabel("");
	assert.equal(writes.at(-1), "\x1b]0;? shigma · ask\x07");

	title.dispose();
	assert.equal(writes.at(-1), TERMINAL_TITLE_RESET);
	assert.equal(title.current(), undefined);

	const afterDispose = writes.length;
	title.dispose();
	title.setLabel("ignored");
	title.setState("thinking");
	assert.equal(writes.length, afterDispose, "после dispose записей нет");
});

test("createTerminalTitle: dispose без записей ничего не пишет (нет push — нет pop)", () => {
	const writes: string[] = [];
	const title = createTerminalTitle({
		write: (sequence) => writes.push(sequence),
		isTTY: true,
		env: {},
	});
	title.dispose();
	assert.deepEqual(writes, []);
});

test("createTerminalTitle: no-op при !isTTY, SHIGMA_NO_TITLE=1|true и enabled=false", (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	t.after(() => t.mock.timers.reset());
	const disabledVariants = [
		{ isTTY: false, env: {} },
		{ isTTY: true, env: { SHIGMA_NO_TITLE: "1" } },
		{ isTTY: true, env: { SHIGMA_NO_TITLE: "true" } },
		{ isTTY: true, env: { SHIGMA_NO_TITLE: "TRUE" } },
		{ isTTY: true, env: {}, enabled: false },
	];
	for (const variant of disabledVariants) {
		const writes: string[] = [];
		const title = createTerminalTitle({
			write: (sequence) => writes.push(sequence),
			intervalMs: 2,
			...variant,
		});
		title.setLabel("job");
		title.setState("thinking");
		t.mock.timers.tick(20);
		title.setState("error");
		title.dispose();
		assert.deepEqual(writes, [], `неожиданные записи для ${JSON.stringify(variant)}`);
		assert.equal(title.current(), undefined);
	}
});

test("createTerminalTitle: анимированные пресеты крутят кадры и останавливаются вне анимации", (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	t.after(() => t.mock.timers.reset());
	const writes: string[] = [];
	const title = createTerminalTitle({
		write: (sequence) => writes.push(sequence),
		isTTY: true,
		env: {},
		intervalMs: 2,
		preset: "omp",
	});

	title.setLabel("job");
	title.setState("thinking");
	const first = "⠋ shigma · job";
	assert.equal(writes.at(-1), `\x1b]0;${first}\x07`);
	assert.equal(oscTitles(writes).at(-1), first);

	for (let tick = 0; tick < 3; tick += 1) t.mock.timers.tick(2);
	const animated = oscTitles(writes).filter((line) => /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] shigma/.test(line));
	assert.deepEqual(animated, ["⠋ shigma · job", "⠙ shigma · job", "⠹ shigma · job", "⠸ shigma · job"]);

	title.setState("idle");
	assert.equal(writes.at(-1), "\x1b]0;✦ shigma · job\x07");
	const idleWrites = writes.length;
	t.mock.timers.tick(100);
	assert.equal(writes.length, idleWrites, "в idle таймер остановлен");

	title.setState("thinking");
	assert.equal(writes.at(-1), "\x1b]0;⠋ shigma · job\x07", "вход в thinking начинает с первого кадра");
	title.setState("done");
	assert.equal(writes.at(-1), "\x1b]0;✓ shigma · job\x07");

	title.dispose();
	assert.equal(writes.at(-1), TERMINAL_TITLE_RESET);
	const disposedWrites = writes.length;
	t.mock.timers.tick(100);
	assert.equal(writes.length, disposedWrites);
});

test("createTerminalTitle: setPreset/setSpeed меняют рендер и темп кадров", (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	t.after(() => t.mock.timers.reset());
	const writes: string[] = [];
	const title = createTerminalTitle({
		write: (sequence) => writes.push(sequence),
		isTTY: true,
		env: {},
		speed: 0.6,
	});

	title.setLabel("app");
	title.setState("thinking");
	assert.ok(title.current()?.startsWith("· shigma · thinking"));

	title.setPreset(2);
	assert.ok(title.current()?.startsWith("· shigma · thinking"));
	title.setSpeed(1);
	assert.ok(title.current()?.startsWith("· shigma · thinking"));

	// При 1.00x интервал 1000 / 14 ≈ 71ms; один тик двигает кадр на 1.
	t.mock.timers.tick(terminalTitleIntervalMs(1));
	assert.equal(activeTitle(title.current()), true);
	title.setPreset("wave");
	assert.equal(title.current(), "░▓░░░ shigma · app");
	title.setDetails({ elapsedSeconds: 12 });
	assert.equal(title.current(), "░▓░░░ shigma · 12s · app");
	title.dispose();
});

function activeTitle(value: string | undefined): boolean {
	return value !== undefined && value.length > 0;
}
