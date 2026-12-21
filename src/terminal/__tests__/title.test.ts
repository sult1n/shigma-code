import assert from "node:assert/strict";
import test from "node:test";
import {
	TERMINAL_TITLE_PUSH,
	TERMINAL_TITLE_RESET,
	TERMINAL_TITLE_SPINNER_FRAMES,
	buildTerminalTitle,
	createTerminalTitle,
} from "../title.ts";

const FRAMES = TERMINAL_TITLE_SPINNER_FRAMES;

function oscTitles(writes: readonly string[]): string[] {
	return writes
		.filter((sequence) => sequence.startsWith("\x1b]0;") && sequence.endsWith("\x07"))
		.map((sequence) => sequence.slice(4, -1));
}

function spinnerTitles(writes: readonly string[]): string[] {
	return oscTitles(writes).filter((title) => FRAMES.some((frame) => title.includes(frame)));
}

test("buildTerminalTitle: idle/attention/working и пустой label", () => {
	assert.equal(buildTerminalTitle("task", "idle", 0), "shigma > task");
	assert.equal(buildTerminalTitle("task", "attention", 0), "shigma ! task");
	for (let frame = 0; frame < FRAMES.length; frame++) {
		assert.equal(buildTerminalTitle("task", "working", frame), `shigma ${FRAMES[frame]} task`);
	}
	assert.equal(buildTerminalTitle("", "idle", 0), "shigma >");
	assert.equal(buildTerminalTitle("   ", "attention", 0), "shigma !");
	assert.equal(buildTerminalTitle(undefined, "idle", 0), "shigma >");
	assert.equal(buildTerminalTitle(null, "working", 0), `shigma ${FRAMES[0]}`);
});

test("buildTerminalTitle: кадр спиннера нормализуется (wrap, отрицательные, NaN)", () => {
	assert.equal(buildTerminalTitle("x", "working", 4), `shigma ${FRAMES[0]} x`);
	assert.equal(buildTerminalTitle("x", "working", 5), `shigma ${FRAMES[1]} x`);
	assert.equal(buildTerminalTitle("x", "working", -1), `shigma ${FRAMES[FRAMES.length - 1]} x`);
	assert.equal(buildTerminalTitle("x", "working", Number.NaN), `shigma ${FRAMES[0]} x`);
});

test("buildTerminalTitle: label санитизируется от escape/control, пробелов и длины", () => {
	assert.equal(
		buildTerminalTitle("\x1b]0;hacked\x07task\x1b[31m  red\x07\n\tnext", "idle", 0),
		"shigma > task red next",
	);
	const cleaned = buildTerminalTitle("a\x1b]2;pwn\x07\x1b[2Jb\x9d0;c\x9c\x00\x7f", "attention", 0);
	assert.equal(cleaned, "shigma ! ab");
	assert.ok(!cleaned.includes("\x1b"));
	assert.ok(!cleaned.includes("\x07"));

	const long = "x".repeat(120);
	const truncated = buildTerminalTitle(long, "idle", 0);
	assert.equal(truncated, `shigma > ${"x".repeat(80)}`);

	const custom = buildTerminalTitle("abcdef", "idle", 0, { maxLabelLength: 3 });
	assert.equal(custom, "shigma > abc");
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
	assert.deepEqual(writes, [TERMINAL_TITLE_PUSH, "\x1b]0;shigma > build\x07"]);
	assert.equal(title.current(), "shigma > build");

	title.setLabel("build");
	title.setLabel("  build ");
	assert.equal(writes.length, 2, "одинаковый санитизированный заголовок не пишется повторно");

	title.setLabel("test");
	assert.equal(writes.length, 3);
	assert.equal(writes[2], "\x1b]0;shigma > test\x07");

	title.setState("attention");
	title.setState("attention");
	assert.equal(writes.length, 4);
	assert.equal(writes[3], "\x1b]0;shigma ! test\x07");

	title.setLabel("");
	assert.equal(writes.at(-1), "\x1b]0;shigma !\x07");

	title.dispose();
	assert.equal(writes.at(-1), TERMINAL_TITLE_RESET);
	assert.equal(title.current(), undefined);

	const afterDispose = writes.length;
	title.dispose();
	title.setLabel("ignored");
	title.setState("working");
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
		title.setState("working");
		t.mock.timers.tick(20);
		title.setState("attention");
		title.dispose();
		assert.deepEqual(writes, [], `неожиданные записи для ${JSON.stringify(variant)}`);
		assert.equal(title.current(), undefined);
	}
});

test("createTerminalTitle: working крутит кадры спиннера и останавливает таймер вне working", (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	t.after(() => t.mock.timers.reset());
	const writes: string[] = [];
	const title = createTerminalTitle({
		write: (sequence) => writes.push(sequence),
		isTTY: true,
		env: {},
		intervalMs: 2,
	});

	title.setLabel("job");
	title.setState("working");
	assert.equal(writes.at(-1), `\x1b]0;shigma ${FRAMES[0]} job\x07`);

	for (let tick = 0; tick < FRAMES.length; tick++) t.mock.timers.tick(2);
	const animated = spinnerTitles(writes).slice(0, FRAMES.length + 1);
	assert.deepEqual(
		animated,
		[0, 1, 2, 3, 0].map((frame) => `shigma ${FRAMES[frame]} job`),
	);

	title.setState("idle");
	assert.equal(writes.at(-1), "\x1b]0;shigma > job\x07");
	const idleWrites = writes.length;
	t.mock.timers.tick(100);
	assert.equal(writes.length, idleWrites, "в idle таймер остановлен");

	title.setState("working");
	assert.equal(writes.at(-1), `\x1b]0;shigma ${FRAMES[0]} job\x07`, "вход в working начинает с первого кадра");
	title.setState("attention");
	assert.equal(writes.at(-1), "\x1b]0;shigma ! job\x07");
	const attentionWrites = writes.length;
	t.mock.timers.tick(100);
	assert.equal(writes.length, attentionWrites, "в attention таймер остановлен");

	title.dispose();
	assert.equal(writes.at(-1), TERMINAL_TITLE_RESET);
	const disposedWrites = writes.length;
	t.mock.timers.tick(100);
	assert.equal(writes.length, disposedWrites);
});

test("createTerminalTitle: повторный setState(working) не перезапускает таймер и не сбрасывает кадр", (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	t.after(() => t.mock.timers.reset());
	const writes: string[] = [];
	const title = createTerminalTitle({
		write: (sequence) => writes.push(sequence),
		isTTY: true,
		env: {},
		intervalMs: 2,
	});

	title.setLabel("job");
	title.setState("working");
	t.mock.timers.tick(2);
	const beforeRepeat = writes.length;
	title.setState("working");
	assert.equal(writes.length, beforeRepeat, "повторный setState(working) не пишет кадр заново");

	t.mock.timers.tick(2);
	t.mock.timers.tick(2);
	const animated = spinnerTitles(writes).slice(0, 4);
	assert.deepEqual(
		animated,
		[0, 1, 2, 3].map((frame) => `shigma ${FRAMES[frame]} job`),
	);
	title.dispose();
});
