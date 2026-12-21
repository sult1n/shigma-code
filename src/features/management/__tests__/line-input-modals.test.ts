import assert from "node:assert/strict";
import test from "node:test";
import type { KeyEvent, PasteEvent } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { DEFAULT_THEME_TOKENS, type AskAnswer, type BtwHistoryRecord, type ExtensionUiRequest } from "../types.ts";
import { InputModal } from "../ui/input-modal.ts";
import { AskSheet } from "../ui/ask-sheet.ts";
import { BtwModal } from "../ui/btw-modal.ts";
import { ModelFormModal } from "../ui/model-form.ts";
import { setSheetHost } from "../ui/sheet.ts";

type KeyOptions = {
	sequence?: string;
	ctrl?: boolean;
	meta?: boolean;
	option?: boolean;
	shift?: boolean;
};

function key(name: string, options: KeyOptions = {}): KeyEvent {
	return {
		name,
		sequence: options.sequence ?? "",
		ctrl: options.ctrl ?? false,
		meta: options.meta ?? false,
		option: options.option ?? false,
		shift: options.shift ?? false,
	} as KeyEvent;
}

function typeText(modal: { handleKey(key: KeyEvent): boolean }, text: string): void {
	for (const char of text) {
		modal.handleKey(key(char === " " ? "space" : char, { sequence: char }));
	}
}

function paste(bytesText: string): PasteEvent {
	return { bytes: new TextEncoder().encode(bytesText) } as PasteEvent;
}

test("InputModal: line editing, paste at cursor, secret display and submit", async () => {
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 100, height: 30 });
	setSheetHost(undefined);
	try {
		let submitted: string | undefined;
		let cancelled = 0;
		const modal = new InputModal(renderer, DEFAULT_THEME_TOKENS, {
			title: "Name",
			initial: "world",
			onSubmit: (value) => {
				submitted = value;
			},
			onCancel: () => {
				cancelled += 1;
			},
		});
		// Ctrl+ф = Ctrl+A (русская раскладка), paste в начало.
		modal.handleKey(key("ф", { ctrl: true }));
		modal.handlePaste(paste("hello "));
		// Ctrl+у = Ctrl+E -> конец, Ctrl+ц = Ctrl+W удаляет "world".
		modal.handleKey(key("у", { ctrl: true }));
		modal.handleKey(key("ц", { ctrl: true }));
		typeText(modal, "!");
		await renderOnce();
		const frame = captureCharFrame();
		assert.ok(frame.includes("hello !▏"), frame);
		modal.handleKey(key("enter"));
		assert.equal(submitted, "hello !");
		assert.equal(modal.isClosed, true);
		assert.equal(cancelled, 0);

		const secret = new InputModal(renderer, DEFAULT_THEME_TOKENS, {
			title: "Secret",
			initial: "abc",
			secret: true,
			onSubmit() {},
			onCancel() {},
		});
		secret.handleKey(key("left"));
		await renderOnce();
		const secretFrame = captureCharFrame();
		assert.ok(secretFrame.includes("••▏•"), secretFrame);
		secret.dismiss();
	} finally {
		setSheetHost(undefined);
		await dispose();
	}
});

test("InputModal: multiline Enter inserts at cursor, Home/End per line, Ctrl+Enter submits", async () => {
	const { renderer, dispose } = await createTestRenderer({ width: 100, height: 30 });
	setSheetHost(undefined);
	try {
		let submitted: string | undefined;
		const modal = new InputModal(renderer, DEFAULT_THEME_TOKENS, {
			title: "Editor",
			initial: "ab\ncd",
			multiline: true,
			onSubmit: (value) => {
				submitted = value;
			},
			onCancel() {},
		});
		modal.handleKey(key("home"));
		typeText(modal, "X");
		modal.handleKey(key("end"));
		modal.handleKey(key("enter"));
		typeText(modal, "Z");
		modal.handleKey(key("return", { ctrl: true }));
		assert.equal(submitted, "ab\nXcd\nZ");
		assert.equal(modal.isClosed, true);
	} finally {
		setSheetHost(undefined);
		await dispose();
	}
});

test("AskSheet: custom input, note mode and free-text use line editor with cursor", async () => {
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 120, height: 36 });
	setSheetHost(undefined);
	try {
		const request: ExtensionUiRequest = {
			id: "ask-1",
			method: "ask",
			title: "Ask",
			questions: [
				{
					id: "q",
					question: "Pick",
					options: [{ label: "A" }, { label: "B" }],
				},
			],
		};
		let answers: AskAnswer[] | undefined;
		const modal = new AskSheet(renderer, DEFAULT_THEME_TOKENS, {
			request,
			mode: "ask",
			onAnswers: (value) => {
				answers = value;
			},
			onData() {},
			onCancel() {},
		});
		// Other -> custom input.
		modal.handleKey(key("down"));
		modal.handleKey(key("down"));
		modal.handleKey(key("enter"));
		typeText(modal, "foo bar");
		modal.handleKey(key("w", { ctrl: true }));
		typeText(modal, "baz");
		modal.handleKey(key("ф", { ctrl: true }));
		typeText(modal, ">");
		await renderOnce();
		const frame = captureCharFrame();
		assert.ok(frame.includes("> >▏foo baz"), frame);
		modal.handleKey(key("enter"));
		assert.deepEqual(answers, [{ id: "q", selectedOptions: [], customInput: ">foo baz" }]);

		let notes: Record<string, string> | undefined;
		let noteAnswers: AskAnswer[] | undefined;
		const notesModal = new AskSheet(renderer, DEFAULT_THEME_TOKENS, {
			request,
			mode: "ask",
			onAnswers: (value) => {
				noteAnswers = value;
			},
			onData() {},
			onCancel() {},
			onNotes: (value) => {
				notes = value;
			},
		});
		notesModal.handleKey(key("n"));
		typeText(notesModal, "note text");
		notesModal.handleKey(key("left"));
		notesModal.handleKey(key("left"));
		typeText(notesModal, "!");
		notesModal.handleKey(key("enter"));
		notesModal.handleKey(key("1", { sequence: "1" }));
		assert.deepEqual(notes, { q: "note te!xt" });
		assert.deepEqual(noteAnswers, [{ id: "q", selectedOptions: ["A"] }]);

		const freeRequest: ExtensionUiRequest = {
			id: "ask-2",
			method: "ask",
			title: "Ask",
			questions: [{ id: "free", question: "Free?", options: [] }],
		};
		let freeAnswers: AskAnswer[] | undefined;
		const free = new AskSheet(renderer, DEFAULT_THEME_TOKENS, {
			request: freeRequest,
			mode: "ask",
			onAnswers: (value) => {
				freeAnswers = value;
			},
			onData() {},
			onCancel() {},
		});
		typeText(free, "abc");
		free.handleKey(key("left"));
		free.handlePaste(paste("XY"));
		free.handleKey(key("home"));
		typeText(free, "!");
		free.handleKey(key("enter"));
		assert.deepEqual(freeAnswers, [{ id: "free", selectedOptions: [], customInput: "!abXYc" }]);
	} finally {
		setSheetHost(undefined);
		await dispose();
	}
});

test("BtwModal: follow-up input inserts at cursor and submits", async () => {
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 100, height: 30 });
	setSheetHost(undefined);
	try {
		const record: BtwHistoryRecord = {
			id: "r1",
			question: "Q?",
			answer: "A.",
			status: "complete",
			createdAt: 1,
			updatedAt: 1,
			leafId: null,
		};
		let asked: string | undefined;
		const modal = new BtwModal(renderer, DEFAULT_THEME_TOKENS, {
			record,
			onCancel() {},
			onClose() {},
			onCopy() {},
			onFollowUp: (question) => {
				asked = question;
			},
		});
		modal.handleKey(key("f"));
		typeText(modal, "ab cd");
		modal.handleKey(key("w", { ctrl: true }));
		modal.handleKey(key("home"));
		typeText(modal, "X");
		await renderOnce();
		const frame = captureCharFrame();
		assert.ok(frame.includes("X▏ab"), frame);
		modal.handleKey(key("enter"));
		assert.equal(asked, "Xab");
		modal.dismiss();
	} finally {
		setSheetHost(undefined);
		await dispose();
	}
});

test("ModelFormModal: per-field cursors, Tab navigation, paste and reasoning toggle", async () => {
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 100, height: 30 });
	setSheetHost(undefined);
	try {
		let saved: Record<string, unknown> | undefined;
		const done = Promise.withResolvers<void>();
		const modal = new ModelFormModal(renderer, DEFAULT_THEME_TOKENS, {
			initialProvider: "prov",
			onSave: async (input) => {
				saved = input as unknown as Record<string, unknown>;
				return "ok";
			},
			onDone: () => done.resolve(),
			onCancel() {},
		});
		modal.handleKey(key("home"));
		typeText(modal, "my-");
		await renderOnce();
		assert.ok(captureCharFrame().includes("my-▏prov"), captureCharFrame());
		modal.handleKey(key("tab"));
		typeText(modal, "model");
		modal.handleKey(key("left"));
		typeText(modal, "-");
		modal.handleKey(key("tab"));
		modal.handlePaste(paste("https://x"));
		modal.handleKey(key("tab"));
		typeText(modal, "KEY");
		modal.handleKey(key("tab")); // contextWindow
		modal.handleKey(key("tab")); // reasoning
		modal.handleKey(key("space"));
		modal.handleKey(key("enter"));
		await done.promise;
		assert.deepEqual(saved, {
			provider: "my-prov",
			id: "mode-l",
			baseUrl: "https://x",
			apiKey: "KEY",
			contextWindow: 128000,
			reasoning: false,
		});
	} finally {
		setSheetHost(undefined);
		await dispose();
	}
});
