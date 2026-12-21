import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KeyEvent } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { DEFAULT_THEME_TOKENS } from "../types.ts";
import { encodeSessionCwd, type OpenSessionOutcome, type SessionSummary } from "../services/session-store.ts";
import { SessionPickerModal, type SessionPickerActions } from "../ui/session-picker.ts";
import { setSheetHost } from "../ui/sheet.ts";

const CWD = process.cwd();

function key(name: string): KeyEvent {
	return {
		name,
		sequence: name === "enter" ? "\r" : name,
		ctrl: false,
		meta: false,
		option: false,
		shift: false,
	} as KeyEvent;
}

function writeSession(root: string, id: string, cwd: string, title: string): string {
	const dir = join(root, "sessions", encodeSessionCwd(cwd));
	mkdirSync(dir, { recursive: true });
	const path = join(dir, `${id}.jsonl`);
	const t = "2026-12-02T12:00:00.000Z";
	writeFileSync(
		path,
		`${[
			JSON.stringify({ type: "session", version: 3, id, timestamp: t, cwd, title }),
			JSON.stringify({ type: "message", id: "u1", timestamp: t, message: { role: "user", content: [{ type: "text", text: title }] } }),
		].join("\n")}\n`,
	);
	return path;
}

function makeActions(onSwitch: (path: string) => Promise<{ cancelled?: boolean }>) {
	const calls: string[] = [];
	const actions = {
		newSession: async () => ({}),
		fork: async () => ({}),
		getModelPicker: async () => ({ rows: [], recent: 0, total: 0 }),
		getState: async () => ({}),
		openSession: async () => ({}),
		waitForReady: async () => ({ type: "ready" }),
		switchSession: async (path: string) => {
			calls.push(path);
			return onSwitch(path);
		},
	} as unknown as SessionPickerActions;
	return { actions, calls };
}

async function nextTurn(): Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>();
	setImmediate(resolve);
	await promise;
}

test("session-picker: cross-cwd uses callback and never shows false cancelled", async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-picker-cross-"));
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 120, height: 40 });
	setSheetHost(undefined);
	try {
		const target = writeSession(root, "cross", "/other/project", "Cross cwd session");
		const { actions, calls } = makeActions(async () => ({ cancelled: true }));
		let callbackSummary: SessionSummary | undefined;
		let changed: SessionSummary | undefined;
		const modal = new SessionPickerModal(renderer, DEFAULT_THEME_TOKENS, {
			actions,
			cwd: CWD,
			sessionsRoot: join(root, "sessions"),
			keepOpen: true,
			onSessionChanged: (session) => {
				changed = session;
			},
			onSwitchAcrossCwd: async (summary) => {
				callbackSummary = summary;
				return { status: "opened", sessionDir: join(root, "sessions"), sessionFile: summary.path };
			},
		});
		await modal.ready;
		modal.handleKey(key("enter"));
		await nextTurn();
		await renderOnce();
		const frame = captureCharFrame();
		assert.equal(callbackSummary?.path, target);
		assert.deepEqual(calls, [], "old backend must not receive switch_session for cross-cwd");
		assert.equal(changed?.path, target);
		assert.ok(frame.includes("Opened: Cross cwd session"), frame);
		assert.ok(!frame.includes("cancelled"), frame);
		modal.dismiss();
	} finally {
		setSheetHost(undefined);
		await dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("session-picker: same-cwd still goes through openSessionSafely", async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-picker-same-"));
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 120, height: 40 });
	setSheetHost(undefined);
	try {
		const target = writeSession(root, "same", CWD, "Same cwd session");
		const { actions, calls } = makeActions(async () => ({}));
		let callbackCalled = false;
		let changed: SessionSummary | undefined;
		const { promise: switched, resolve: markSwitched } = Promise.withResolvers<void>();
		actions.switchSession = (async (path: string) => {
			calls.push(path);
			markSwitched();
			return {};
		}) as never;
		const modal = new SessionPickerModal(renderer, DEFAULT_THEME_TOKENS, {
			actions,
			cwd: CWD,
			sessionsRoot: join(root, "sessions"),
			keepOpen: true,
			onSessionChanged: (session) => {
				changed = session;
			},
			onSwitchAcrossCwd: async () => {
				callbackCalled = true;
				return { status: "opened", sessionDir: root, sessionFile: target };
			},
		});
		await modal.ready;
		modal.handleKey(key("enter"));
		await switched;
		await nextTurn();
		await renderOnce();
		const frame = captureCharFrame();
		assert.equal(callbackCalled, false);
		assert.deepEqual(calls, [target]);
		assert.equal(changed?.path, target);
		assert.ok(frame.includes("Opened: Same cwd session"), frame);
		modal.dismiss();
	} finally {
		setSheetHost(undefined);
		await dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("session-picker: cross-cwd failure shows Error, cancelled footer is not blamed on extension", async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-picker-fail-"));
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 120, height: 40 });
	setSheetHost(undefined);
	try {
		writeSession(root, "cross", "/other/project", "Cross cwd session");
		const { actions } = makeActions(async () => ({}));
		const failed = new SessionPickerModal(renderer, DEFAULT_THEME_TOKENS, {
			actions,
			cwd: CWD,
			sessionsRoot: join(root, "sessions"),
			keepOpen: true,
			onSwitchAcrossCwd: async () =>
				({
					status: "failed",
					sessionDir: join(root, "sessions"),
					error: "switch_session timeout",
				}) satisfies OpenSessionOutcome,
		});
		await failed.ready;
		failed.handleKey(key("enter"));
		await nextTurn();
		await renderOnce();
		assert.ok(captureCharFrame().includes("Error: switch_session timeout"), captureCharFrame());
		failed.dismiss();

		const cancelled = new SessionPickerModal(renderer, DEFAULT_THEME_TOKENS, {
			actions,
			cwd: CWD,
			sessionsRoot: join(root, "sessions"),
			keepOpen: true,
			onSwitchAcrossCwd: async () => ({ status: "cancelled", sessionDir: join(root, "sessions") }),
		});
		await cancelled.ready;
		cancelled.handleKey(key("enter"));
		await nextTurn();
		await renderOnce();
		const frame = captureCharFrame();
		assert.ok(frame.includes("switch cancelled"), frame);
		assert.ok(!frame.includes("extension"), frame);
		cancelled.dismiss();
	} finally {
		setSheetHost(undefined);
		await dispose();
		rmSync(root, { recursive: true, force: true });
	}
});
