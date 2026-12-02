import assert from "node:assert/strict";
import test from "node:test";
import { BoxRenderable, type KeyEvent } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { setSheetHost } from "../../management/ui/sheet.ts";
import { DEFAULT_THEME, type LogEntry } from "../types.ts";
import { LogsModal, formatEntry } from "../ui/logs-modal.ts";

const ENTRIES: LogEntry[] = [
	{ at: 0, level: "stderr", text: "rpc: spawned omp --mode rpc-ui" },
	{ at: 1000, level: "error", text: "connection reset" },
];

test("LogsModal: text getter, copy shortcut and Esc close", async () => {
	const { renderer, dispose } = await createTestRenderer({ width: 120, height: 40 });
	setSheetHost(undefined);
	try {
		let copied = "";
		let closed = 0;
		const modal = new LogsModal(renderer, DEFAULT_THEME, {
			entries: ENTRIES,
			onCopy: (text) => {
				copied = text;
			},
			onClose: () => {
				closed += 1;
			},
		});

		assert.equal(modal.text, ENTRIES.map(formatEntry).join("\n"));
		modal.handleKey({ name: "c" } as KeyEvent);
		assert.equal(copied, modal.text);

		modal.setEntries([ENTRIES[0]!]);
		assert.equal(modal.text, formatEntry(ENTRIES[0]!));

		modal.handleKey({ name: "escape" } as KeyEvent);
		assert.equal(modal.isOpen, false);
		assert.equal(closed, 1);
	} finally {
		setSheetHost(undefined);
		await dispose();
	}
});

test("LogsModal: mounts root into the shared sheet host", async () => {
	const { renderer, dispose } = await createTestRenderer({ width: 120, height: 40 });
	try {
		const host = new BoxRenderable(renderer, { flexDirection: "column", width: "100%" });
		renderer.root.add(host);
		setSheetHost(host);

		const modal = new LogsModal(renderer, DEFAULT_THEME, { entries: ENTRIES });
		assert.equal(modal.root.parent, host);
		modal.close();
	} finally {
		setSheetHost(undefined);
		await dispose();
	}
});
