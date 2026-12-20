import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SETTINGS, SETTING_ROWS, SettingsStore } from "../services/settings-store.ts";

test("settings: Collapse long turns по умолчанию on и сохраняется", () => {
	assert.equal(DEFAULT_SETTINGS.collapseLongTurns, true);
	let saved: boolean | undefined;
	const store = new SettingsStore({}, {
		load: () => ({ collapseLongTurns: false }),
		save: (value) => {
			saved = value.collapseLongTurns;
		},
	});
	assert.equal(store.current.collapseLongTurns, false);
	store.toggle("collapseLongTurns");
	assert.equal(store.current.collapseLongTurns, true);
	assert.equal(saved, true);
});

test("settings: Cancel generation with Esc по умолчанию off, настраивается и сохраняется", () => {
	assert.equal(DEFAULT_SETTINGS.cancelWithEsc, false);
	assert.ok(SETTING_ROWS.some((row) => row.key === "cancelWithEsc" && row.kind === "boolean"));
	let saved: boolean | undefined;
	const store = new SettingsStore({}, {
		load: () => ({ cancelWithEsc: true }),
		save: (value) => {
			saved = value.cancelWithEsc;
		},
	});
	assert.equal(store.current.cancelWithEsc, true);
	store.toggle("cancelWithEsc");
	assert.equal(store.current.cancelWithEsc, false);
	assert.equal(saved, false);
});
