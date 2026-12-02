import assert from "node:assert/strict";
import test from "node:test";
import type { KeyEvent } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { DEFAULT_THEME_TOKENS, type ConfiguredThinkingLevel, type ModelPickerResult, type OmpSessionState } from "../types.ts";
import {
	THINKING_FALLBACK_LEVELS,
	ThinkingPickerModal,
	currentThinkingLevel,
	loadThinkingLevels,
	thinkingPickerItems,
	validateThinkingLevel,
} from "../ui/thinking-picker.ts";

type Actions = Parameters<typeof loadThinkingLevels>[0];

function actions(state: OmpSessionState | Error, picker: ModelPickerResult | Error): Actions {
	return {
		async getState() {
			if (state instanceof Error) throw state;
			return state;
		},
		async getModelPicker() {
			if (picker instanceof Error) throw picker;
			return picker;
		},
	};
}

function picker(rows: ModelPickerResult["rows"]): ModelPickerResult {
	return { rows, recent: 0, total: rows.length };
}

test("loadThinkingLevels: falls back to the static list on errors", async () => {
	const levels = await loadThinkingLevels(actions(new Error("state down"), new Error("picker down")));
	assert.deepEqual(levels, THINKING_FALLBACK_LEVELS);
});

test("loadThinkingLevels: falls back when no usable list exists", async () => {
	const levels = await loadThinkingLevels(actions({}, picker([])));
	assert.deepEqual(levels, THINKING_FALLBACK_LEVELS);
});

test("loadThinkingLevels: state levels win without querying the picker", async () => {
	let pickerCalls = 0;
	const levels = await loadThinkingLevels({
		async getState() {
			return { thinkingLevels: ["low", "low", "high"] };
		},
		async getModelPicker() {
			pickerCalls += 1;
			return picker([{ provider: "p", id: "m", name: "M", current: true, thinking: ["off"] }]);
		},
	});
	assert.deepEqual(levels, ["low", "high"]);
	assert.equal(pickerCalls, 0);
});

test("loadThinkingLevels: current row thinking wins over the model row", async () => {
	const levels = await loadThinkingLevels(
		actions(
			{ model: { provider: "p", id: "m1" } },
			picker([
				{ provider: "p", id: "m1", name: "M1", thinking: ["off", "low"] },
				{ provider: "x", id: "y", name: "Other", current: true, thinking: ["medium", "high"] },
			]),
		),
	);
	assert.deepEqual(levels, ["medium", "high"]);
});

test("loadThinkingLevels: model row matched by provider/id is used when no current row", async () => {
	const levels = await loadThinkingLevels(
		actions(
			{ model: { provider: "p", id: "m1" } },
			picker([{ provider: "p", id: "m1", name: "M1", thinking: ["off", "max"] }, { provider: "x", id: "y", name: "Other", thinking: ["low"] }]),
		),
	);
	assert.deepEqual(levels, ["off", "max"]);
});

test("loadThinkingLevels: model row fills in when the current row has no thinking levels", async () => {
	const levels = await loadThinkingLevels(
		actions(
			{ model: { provider: "p", id: "m1" } },
			picker([
				{ provider: "x", id: "y", name: "Other", current: true, thinking: [] },
				{ provider: "p", id: "m1", name: "M1", thinking: ["medium"] },
			]),
		),
	);
	assert.deepEqual(levels, ["medium"]);
});

test("validateThinkingLevel: invalid value names the allowed levels", () => {
	const result = validateThinkingLevel("hui", THINKING_FALLBACK_LEVELS);
	assert.deepEqual(result, {
		ok: false,
		message: 'Invalid thinking level "hui". Allowed: off, minimal, low, medium, high, xhigh, max, auto',
	});
});

test("validateThinkingLevel: valid value is case-insensitive and normalized", () => {
	assert.deepEqual(validateThinkingLevel("  MAX ", THINKING_FALLBACK_LEVELS), { ok: true, level: "max" });
	assert.deepEqual(validateThinkingLevel("High", ["off", "high"]), { ok: true, level: "high" });
});

test("currentThinkingLevel: configured level wins and missing values are undefined", () => {
	assert.equal(currentThinkingLevel({ configuredThinkingLevel: "auto", thinkingLevel: "high" }), "auto");
	assert.equal(currentThinkingLevel({ thinkingLevel: "low" }), "low");
	assert.equal(currentThinkingLevel({}), undefined);
});

test("thinkingPickerItems: ids, titles, current flag and badge", () => {
	const levels: ConfiguredThinkingLevel[] = ["off", "low", "high"];
	const items = thinkingPickerItems(levels, "low");
	assert.deepEqual(
		items.map((item) => ({ id: item.id, title: item.title, current: item.current, badge: item.badge })),
		[
			{ id: "thinking:off", title: "off", current: false, badge: undefined },
			{ id: "thinking:low", title: "low", current: true, badge: "current" },
			{ id: "thinking:high", title: "high", current: false, badge: undefined },
		],
	);
});

test("ThinkingPickerModal: selecting the current row calls onSelect then onClose", async () => {
	const { renderer, dispose } = await createTestRenderer({ width: 100, height: 30 });
	try {
		const selected: ConfiguredThinkingLevel[] = [];
		let closed = 0;
		const modal = new ThinkingPickerModal(renderer, DEFAULT_THEME_TOKENS, {
			levels: ["off", "low", "high"],
			current: "low",
			onSelect: (level) => selected.push(level),
			onClose: () => {
				closed += 1;
			},
		});
		assert.deepEqual(modal.levels, ["off", "low", "high"]);
		assert.equal(modal.selectedItem?.id, "thinking:low");
		assert.equal(modal.selectedItem?.current, true);

		modal.activate();
		assert.deepEqual(selected, ["low"]);
		assert.equal(modal.isClosed, true);
		assert.equal(closed, 1);
	} finally {
		await dispose();
	}
});

test("ThinkingPickerModal: Esc calls onClose", async () => {
	const { renderer, dispose } = await createTestRenderer({ width: 100, height: 30 });
	try {
		let closed = 0;
		const modal = new ThinkingPickerModal(renderer, DEFAULT_THEME_TOKENS, {
			levels: ["off", "low"],
			onSelect() {},
			onClose: () => {
				closed += 1;
			},
		});
		modal.handleKey({ name: "escape" } as KeyEvent);
		assert.equal(modal.isClosed, true);
		assert.equal(closed, 1);
	} finally {
		await dispose();
	}
});
