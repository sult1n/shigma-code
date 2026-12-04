import assert from "node:assert/strict";
import test from "node:test";
import {
	TERMINAL_RESET_ALL,
	TERMINAL_RESET_SEQUENCES,
	cleanupTerminal,
	configureTerminalCleanup,
	resetTerminalCleanupForTests,
	terminalCleanupDone,
} from "../src/terminal/cleanup.ts";

test("cleanupTerminal: идемпотентен и отправляет полный набор сбросов", () => {
	resetTerminalCleanupForTests();
	const writes: string[] = [];
	const rawModes: boolean[] = [];
	let stops = 0;
	let destroys = 0;
	configureTerminalCleanup({
		writeSync: (data) => writes.push(data),
		stdin: { setRawMode: (mode) => rawModes.push(mode) },
		stop: () => {
			stops += 1;
		},
		destroy: () => {
			destroys += 1;
		},
	});

	assert.equal(terminalCleanupDone(), false);
	assert.equal(cleanupTerminal(), true);
	assert.equal(cleanupTerminal(), false, "повторный вызов ничего не делает");
	assert.equal(terminalCleanupDone(), true);

	assert.equal(writes.length, 1, "escape-последовательности пишутся ровно один раз");
	const payload = writes[0]!;
	assert.equal(payload, TERMINAL_RESET_ALL);
	for (const sequence of [
		TERMINAL_RESET_SEQUENCES.mouseOff,
		TERMINAL_RESET_SEQUENCES.kittyKeyboardOff,
		TERMINAL_RESET_SEQUENCES.bracketedPasteOff,
		TERMINAL_RESET_SEQUENCES.alternateScreenOff,
		TERMINAL_RESET_SEQUENCES.cursorShow,
		"\x1b[?1006l",
		"\x1b[<u",
		"\x1b[?1049l",
		"\x1b[?25h",
	]) {
		assert.ok(payload.includes(sequence), `нет последовательности ${JSON.stringify(sequence)}`);
	}

	assert.deepEqual(rawModes, [false]);
	assert.equal(stops, 1);
	assert.equal(destroys, 1);
	resetTerminalCleanupForTests();
});

test("cleanupTerminal: переживает исключения в stdin/stop/destroy", () => {
	resetTerminalCleanupForTests();
	let writes = 0;
	configureTerminalCleanup({
		writeSync: () => {
			writes += 1;
			throw new Error("stdout closed");
		},
		stdin: {
			setRawMode: () => {
				throw new Error("not a tty");
			},
		},
		stop: () => {
			throw new Error("backend");
		},
		destroy: () => {
			throw new Error("renderer");
		},
	});
	assert.doesNotThrow(() => cleanupTerminal());
	assert.equal(writes, 1);
	assert.equal(terminalCleanupDone(), true);
	resetTerminalCleanupForTests();
});
