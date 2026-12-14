import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SETTINGS, SettingsStore } from "../services/settings-store.ts";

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
