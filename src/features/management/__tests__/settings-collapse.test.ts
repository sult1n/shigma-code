import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SETTINGS, SETTING_ROWS, SettingsStore } from "../services/settings-store.ts";
import { nextToolDisplayVariant, toolDisplayVariantLabel } from "../../../format/tool-display.ts";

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

test("settings: Terminal title preset по умолчанию 2 (Claude Sparkle), скорость 0.60", () => {
	assert.equal(DEFAULT_SETTINGS.terminalTitlePreset, "sparkle");
	assert.equal(DEFAULT_SETTINGS.terminalTitleSpeed, 0.6);
	const rows = SETTING_ROWS.map((row) => row.key);
	assert.ok(rows.includes("terminalTitlePreset"));
	assert.ok(rows.includes("terminalTitleSpeed"));
});

test("settings: Tool display по умолчанию 2, настраивается и сохраняется", () => {
	assert.equal(DEFAULT_SETTINGS.toolDisplayVariant, 2);
	const row = SETTING_ROWS.find((entry) => entry.key === "toolDisplayVariant");
	assert.equal(row?.kind, "toolDisplay");
	assert.equal(nextToolDisplayVariant(2, 1), 3);
	assert.match(toolDisplayVariantLabel(2), /Auto-tail/);
	let saved: number | undefined;
	const store = new SettingsStore({}, {
		load: () => ({ toolDisplayVariant: 4 }),
		save: (value) => {
			saved = value.toolDisplayVariant;
		},
	});
	assert.equal(store.current.toolDisplayVariant, 4);
	store.set({ toolDisplayVariant: nextToolDisplayVariant(4, 1) });
	assert.equal(store.current.toolDisplayVariant, 1);
	assert.equal(saved, 1);
});
