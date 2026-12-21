import assert from "node:assert/strict";
import test from "node:test";
import type { KeyEvent } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { pageScrollStep } from "../../../format/keyboard.ts";
import { DEFAULT_THEME_TOKENS, type BtwHistoryRecord } from "../types.ts";
import { SkillsOutputModal } from "../ui/skills-output.ts";
import { ModalPicker } from "../ui/modal-picker.ts";
import { BtwModal } from "../ui/btw-modal.ts";
import { setSheetHost } from "../ui/sheet.ts";
import { LogsModal } from "../../resilience/ui/logs-modal.ts";
import { DEFAULT_THEME as RESILIENCE_THEME, type LogEntry } from "../../resilience/types.ts";

function key(name: string, mods: { shift?: boolean } = {}): KeyEvent {
	return { name, sequence: "", ctrl: false, meta: false, option: false, shift: false, ...mods } as KeyEvent;
}

test("pageScrollStep: plain — половина, Shift — полная страница, минимум 1", () => {
	assert.equal(pageScrollStep(30), 15);
	assert.equal(pageScrollStep(30, true), 30);
	assert.equal(pageScrollStep(29), 14);
	assert.equal(pageScrollStep(29, true), 29);
	assert.equal(pageScrollStep(3), 1);
	assert.equal(pageScrollStep(2), 1);
	assert.equal(pageScrollStep(1), 1);
	assert.equal(pageScrollStep(0), 1);
	assert.equal(pageScrollStep(0, true), 1);
});

test("SkillsOutputModal: plain PageUp/PageDown — половина страницы, Shift — полная, границы clamp", async () => {
	const { renderer, renderOnce, dispose } = await createTestRenderer({ width: 100, height: 20 });
	setSheetHost(undefined);
	try {
		const modal = new SkillsOutputModal(renderer, DEFAULT_THEME_TOKENS, {
			title: "Output",
			lines: Array.from({ length: 80 }, (_, index) => `row-${index}`),
		});
		await renderOnce();
		const internals = modal as unknown as { scrollValue: number; innerHeight: number };
		const full = Math.max(1, internals.innerHeight - 1);
		const half = Math.max(1, Math.floor(full / 2));
		assert.ok(full > 2, `full=${full}`);

		modal.handleKey(key("pagedown"));
		assert.equal(internals.scrollValue, half);
		modal.handleKey(key("pagedown"));
		assert.equal(internals.scrollValue, half * 2);
		modal.handleKey(key("pagedown", { shift: true }));
		assert.equal(internals.scrollValue, half * 2 + full);
		modal.handleKey(key("pageup"));
		assert.equal(internals.scrollValue, half + full);
		modal.handleKey(key("pageup", { shift: true }));
		assert.equal(internals.scrollValue, half);

		modal.handleKey(key("home"));
		modal.handleKey(key("pageup"));
		assert.equal(internals.scrollValue, 0);
		modal.handleKey(key("pageup", { shift: true }));
		assert.equal(internals.scrollValue, 0);

		modal.handleKey(key("end"));
		await renderOnce();
		const maxScroll = internals.scrollValue;
		assert.ok(maxScroll > half * 2 + full);
		modal.handleKey(key("pagedown"));
		assert.equal(internals.scrollValue, maxScroll);
		modal.handleKey(key("pagedown", { shift: true }));
		assert.equal(internals.scrollValue, maxScroll);

		modal.handleKey(key("home"));
		await renderOnce();
		modal.handleKey(key("pagedown"));
		await renderOnce();
		modal.dismiss();
	} finally {
		setSheetHost(undefined);
		await dispose();
	}
});

test("LogsModal: plain PageUp/PageDown — половина видимых строк, Shift — полная, границы clamp", async () => {
	const { renderer, renderOnce, dispose } = await createTestRenderer({ width: 120, height: 40 });
	setSheetHost(undefined);
	try {
		const entries: LogEntry[] = Array.from({ length: 40 }, (_, index) => ({
			at: index * 1000,
			level: "info",
			text: `log line ${index}`,
		}));
		const modal = new LogsModal(renderer, RESILIENCE_THEME, { entries, maxVisible: 8 });
		await renderOnce();
		const internals = modal as unknown as { scroll: number; maxVisible: number };
		const full = internals.maxVisible;
		const half = Math.max(1, Math.floor(full / 2));
		assert.equal(full, 8);

		modal.handleKey(key("pagedown"));
		assert.equal(internals.scroll, half);
		modal.handleKey(key("pagedown"));
		assert.equal(internals.scroll, half * 2);
		modal.handleKey(key("pagedown", { shift: true }));
		assert.equal(internals.scroll, half * 2 + full);
		modal.handleKey(key("pageup"));
		assert.equal(internals.scroll, half + full);
		modal.handleKey(key("pageup", { shift: true }));
		assert.equal(internals.scroll, half);

		modal.handleKey(key("home"));
		modal.handleKey(key("pageup"));
		assert.equal(internals.scroll, 0);
		modal.handleKey(key("pageup", { shift: true }));
		assert.equal(internals.scroll, 0);

		modal.handleKey(key("end"));
		const maxScroll = internals.scroll;
		assert.ok(maxScroll > half * 2 + full);
		modal.handleKey(key("pagedown"));
		assert.equal(internals.scroll, maxScroll);
		modal.handleKey(key("pagedown", { shift: true }));
		assert.equal(internals.scroll, maxScroll);
		modal.close();
	} finally {
		setSheetHost(undefined);
		await dispose();
	}
});

test("BtwModal: plain PageUp/PageDown — половина страницы, Shift — полная, границы clamp", async () => {
	const { renderer, renderOnce, dispose } = await createTestRenderer({ width: 100, height: 24 });
	setSheetHost(undefined);
	try {
		const record: BtwHistoryRecord = {
			id: "r1",
			question: "Scroll?",
			answer: Array.from({ length: 70 }, (_, index) => `btw-line-${index}`).join("\n"),
			status: "complete",
			createdAt: 1,
			updatedAt: 1,
			leafId: null,
		};
		const modal = new BtwModal(renderer, DEFAULT_THEME_TOKENS, {
			record,
			onCancel() {},
			onClose() {},
			onCopy() {},
			onFollowUp() {},
		});
		await renderOnce();
		const internals = modal as unknown as { scrollValue: number; innerHeight: number };
		const full = Math.max(1, internals.innerHeight - 1);
		const half = Math.max(1, Math.floor(full / 2));
		assert.ok(full > 2, `full=${full}`);
		const bottom = internals.scrollValue;
		assert.ok(bottom > full * 3, `bottom=${bottom}`);

		modal.handleKey(key("home"));
		await renderOnce();
		assert.equal(internals.scrollValue, 0);
		modal.handleKey(key("pagedown"));
		await renderOnce();
		assert.equal(internals.scrollValue, half);
		modal.handleKey(key("pagedown"));
		await renderOnce();
		assert.equal(internals.scrollValue, half * 2);
		modal.handleKey(key("pagedown", { shift: true }));
		await renderOnce();
		assert.equal(internals.scrollValue, half * 2 + full);
		modal.handleKey(key("pageup"));
		await renderOnce();
		assert.equal(internals.scrollValue, half + full);
		modal.handleKey(key("pageup", { shift: true }));
		await renderOnce();
		assert.equal(internals.scrollValue, half);

		modal.handleKey(key("home"));
		await renderOnce();
		modal.handleKey(key("pageup"));
		await renderOnce();
		assert.equal(internals.scrollValue, 0);
		modal.handleKey(key("pageup", { shift: true }));
		await renderOnce();
		assert.equal(internals.scrollValue, 0);

		modal.handleKey(key("end"));
		await renderOnce();
		assert.equal(internals.scrollValue, bottom);
		modal.handleKey(key("pagedown"));
		await renderOnce();
		assert.equal(internals.scrollValue, bottom);
		modal.handleKey(key("pagedown", { shift: true }));
		await renderOnce();
		assert.equal(internals.scrollValue, bottom);
		modal.dismiss();
	} finally {
		setSheetHost(undefined);
		await dispose();
	}
});

test("ModalPicker: plain PageUp/PageDown двигает на половину страницы, Shift — на полную", async () => {
	const { renderer, renderOnce, dispose } = await createTestRenderer({ width: 100, height: 24 });
	setSheetHost(undefined);
	try {
		const picker = new ModalPicker(renderer, DEFAULT_THEME_TOKENS, {
			title: "Pick",
			height: 16,
			items: Array.from({ length: 40 }, (_, index) => ({ id: `item-${index}`, title: `Item ${index}` })),
			onActivate() {},
			onCancel() {},
		});
		await renderOnce();
		const internals = picker as unknown as { pageSize: number };
		const full = internals.pageSize;
		const half = Math.max(1, Math.floor(full / 2));
		assert.ok(full > 2, `full=${full}`);
		assert.equal(picker.selectedIndex, 0);

		picker.handleKey(key("pagedown"));
		assert.equal(picker.selectedIndex, half);
		picker.handleKey(key("pagedown"));
		assert.equal(picker.selectedIndex, half * 2);
		picker.handleKey(key("pagedown", { shift: true }));
		assert.equal(picker.selectedIndex, half * 2 + full);
		picker.handleKey(key("pageup"));
		assert.equal(picker.selectedIndex, half + full);
		picker.handleKey(key("pageup", { shift: true }));
		assert.equal(picker.selectedIndex, half);
		picker.handleKey(key("pageup"));
		assert.equal(picker.selectedIndex, 0);
		picker.dismiss();
	} finally {
		setSheetHost(undefined);
		await dispose();
	}
});
