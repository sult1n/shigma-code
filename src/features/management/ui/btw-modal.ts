/**
 * `/btw` side-answer sheet: question turns, streaming answer, scrollable body
 * and inline follow-up input.
 */
import type { CliRenderer, KeyEvent, PasteEvent } from "@opentui/core";
import type { BtwHistoryRecord, BtwHistoryTurn, ThemeTokens } from "../types.ts";
import { ModalFrame, type RowView } from "./frame.ts";
import type { Part } from "./styled.ts";
import { pasteText } from "../../../format/paste.ts";
import { shortcutKeyName } from "../../../format/keyboard.ts";
import {
	applyBtwDelta,
	btwStatusLabel,
	getBtwAnswer,
	latestBtwTurn,
} from "../services/btw.ts";

export type BtwModalOptions = {
	record: BtwHistoryRecord;
	onCancel: (recordId: string) => void;
	onClose: () => void;
	onCopy: (text: string) => void;
	onFollowUp: (question: string, recordId: string) => void;
	onRestart?: () => void;
};

function wrapPlain(text: string, width: number): string[] {
	const limit = Math.max(1, width);
	const out: string[] = [];
	for (const logical of text.replace(/\t/g, "  ").split(/\r?\n/)) {
		if (logical.length <= limit) {
			out.push(logical);
			continue;
		}
		let rest = logical;
		while (rest.length > limit) {
			let cut = rest.lastIndexOf(" ", limit);
			if (cut <= 0) cut = limit;
			out.push(rest.slice(0, cut));
			rest = rest.slice(cut).replace(/^ /, "");
		}
		out.push(rest);
	}
	return out.length > 0 ? out : [""];
}

function pushPrefixed(rows: RowView[], prefix: string, text: string, fg: string, prefixFg: string, width: number): void {
	const pad = " ".repeat(prefix.length);
	const lines = wrapPlain(text, Math.max(1, width - prefix.length));
	lines.forEach((line, index) => {
		const parts: Part[] =
			index === 0
				? [
						{ text: prefix, fg: prefixFg, bold: true },
						{ text: line, fg },
					]
				: [
						{ text: pad, fg: prefixFg },
						{ text: line, fg },
					];
		rows.push({ parts, flat: true });
	});
}

export class BtwModal extends ModalFrame {
	private readonly btwOptions: BtwModalOptions;
	private recordValue: BtwHistoryRecord;
	private closed = false;
	private followUpMode = false;
	private followUpBuffer = "";
	private scrollValue = 0;
	private followBottom = true;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: BtwModalOptions) {
		super(renderer, theme, {
			title: "BTW",
			subtitle: btwStatusLabel(options.record),
			footer: "",
			footerRight: "/btw",
			width: 88,
			height: 16,
			onClose: () => options.onClose(),
		});
		this.btwOptions = options;
		this.recordValue = options.record;
		this.setSplit(false);
		this.render();
	}

	get isClosed(): boolean {
		return this.closed;
	}

	get record(): BtwHistoryRecord {
		return this.recordValue;
	}

	setRecord(record: BtwHistoryRecord): void {
		if (this.closed) return;
		if (record.id !== this.recordValue.id) {
			this.scrollValue = 0;
			this.followBottom = true;
			this.followUpMode = false;
			this.followUpBuffer = "";
		}
		this.recordValue = record;
		this.render();
	}

	applyDelta(delta: string): void {
		if (this.closed) return;
		this.recordValue = applyBtwDelta(this.recordValue, delta);
		this.render();
	}

	dismiss(): void {
		if (this.closed) return;
		this.closed = true;
		this.destroy();
	}

	handleKey(key: KeyEvent): boolean {
		if (this.closed) return false;
		const name = shortcutKeyName(key.name);
		if (this.followUpMode) return this.handleInputKey(key);

		const latest = latestBtwTurn(this.recordValue);
		const running = latest.status === "running";

		if (name === "escape") {
			if (running) {
				this.btwOptions.onCancel(this.recordValue.id);
				return true;
			}
			this.close();
			return true;
		}

		if (name === "up") {
			this.scrollValue = Math.max(0, this.scrollValue - 1);
			this.followBottom = false;
			this.render();
			return true;
		}
		if (name === "down") {
			this.scrollValue += 1;
			this.followBottom = true;
			this.render();
			return true;
		}
		const page = Math.max(1, this.innerHeight - 1);
		if (name === "pageup") {
			this.scrollValue = Math.max(0, this.scrollValue - page);
			this.followBottom = false;
			this.render();
			return true;
		}
		if (name === "pagedown") {
			this.scrollValue += page;
			this.followBottom = true;
			this.render();
			return true;
		}
		if (name === "home") {
			this.scrollValue = 0;
			this.followBottom = false;
			this.render();
			return true;
		}
		if (name === "end") {
			this.followBottom = true;
			this.render();
			return true;
		}

		if (name === "c") {
			const text = getBtwAnswer(this.recordValue);
			if (text && text.trim()) this.btwOptions.onCopy(text);
			return true;
		}
		if (name === "f" && !running) {
			this.followUpMode = true;
			this.followUpBuffer = "";
			this.followBottom = true;
			this.render();
			return true;
		}
		if (name === "r" && !running && this.btwOptions.onRestart) {
			this.btwOptions.onRestart();
			return true;
		}
		return false;
	}

	handlePaste(event: PasteEvent): boolean {
		if (this.closed) return false;
		if (!this.followUpMode) return false;
		const text = pasteText(event.bytes);
		if (!text) return true;
		this.followUpBuffer += text;
		this.render();
		return true;
	}

	protected onLayout(): void {
		// ModalFrame.layout() вызывается из его конструктора, до присваивания
		// полей подкласса: recordValue тогда ещё undefined.
		if (this.closed || !this.recordValue) return;
		this.render();
	}

	protected requestClose(): void {
		if (this.closed) return;
		const running = latestBtwTurn(this.recordValue).status === "running";
		if (running) this.btwOptions.onCancel(this.recordValue.id);
		else this.close();
	}

	private close(): void {
		if (this.closed) return;
		this.closed = true;
		this.btwOptions.onClose();
		this.destroy();
	}

	private handleInputKey(key: KeyEvent): boolean {
		const name = shortcutKeyName(key.name);
		if (name === "escape") {
			this.followUpMode = false;
			this.followUpBuffer = "";
			this.render();
			return true;
		}
		if (name === "return" || name === "enter") {
			const question = this.followUpBuffer.trim();
			this.followUpMode = false;
			this.followUpBuffer = "";
			this.render();
			if (question) this.btwOptions.onFollowUp(question, this.recordValue.id);
			return true;
		}
		if (name === "backspace") {
			this.followUpBuffer = this.followUpBuffer.slice(0, -1);
			this.render();
			return true;
		}
		if (key.ctrl || key.meta || key.option) return true;
		if (name === "space" || key.sequence === " ") {
			this.followUpBuffer += " ";
			this.render();
			return true;
		}
		if (typeof key.sequence === "string" && key.sequence.length === 1 && key.sequence >= " ") {
			this.followUpBuffer += key.sequence;
			this.render();
			return true;
		}
		return true;
	}

	private footerHints(): string {
		if (this.followUpMode) return "Enter send · Esc cancel";
		const status = latestBtwTurn(this.recordValue).status;
		if (status === "running") return "Esc cancel · c copy";
		if (status === "complete") return "f follow up · c copy · Esc close";
		return "Esc close";
	}

	private buildRows(): RowView[] {
		const rows: RowView[] = [];
		const width = Math.max(8, this.innerWidth);
		const turns: BtwHistoryTurn[] = [this.recordValue, ...(this.recordValue.followUps ?? [])];

		turns.forEach((turn, index) => {
			if (index > 0) rows.push({ parts: [{ text: " ", fg: this.theme.muted }], flat: true });
			const question = turn.question.trim() || (index === 0 ? (this.recordValue.title ?? "") : "");
			pushPrefixed(rows, "Q ", question, this.theme.fg, this.theme.accent, width);

			const answer = turn.answer ?? "";
			const running = turn.status === "running";
			if (answer.trim()) {
				pushPrefixed(rows, "A ", answer.replace(/\s+$/, ""), this.theme.fg, this.theme.accent, width);
				if (turn.status === "error" && turn.error) {
					pushPrefixed(rows, "! ", turn.error, this.theme.warn, this.theme.warn, width);
				}
			} else if (running) {
				rows.push({
					parts: [
						{ text: "A ", fg: this.theme.accent, bold: true },
						{ text: "Waiting for response…", fg: this.theme.muted },
					],
					flat: true,
				});
			} else if (turn.status === "error" && turn.error) {
				pushPrefixed(rows, "! ", turn.error, this.theme.warn, this.theme.warn, width);
			} else {
				rows.push({
					parts: [
						{ text: "A ", fg: this.theme.accent, bold: true },
						{ text: "No text returned.", fg: this.theme.muted },
					],
					flat: true,
				});
			}
		});

		if (this.followUpMode) {
			if (rows.length > 0) rows.push({ parts: [{ text: " ", fg: this.theme.muted }], flat: true });
			const value = this.followUpBuffer;
			rows.push({
				parts: [
					{ text: "> ", fg: this.theme.accent, bold: true },
					...(value ? [{ text: value, fg: this.theme.fg }] : [{ text: "Ask a follow-up…", fg: this.theme.dim }]),
					{ text: "▏", fg: this.theme.accent },
				],
				flat: true,
			});
		}
		return rows;
	}

	protected render(): void {
		if (this.closed || !this.recordValue) return;
		const status = latestBtwTurn(this.recordValue).status;
		this.setTitle("BTW", btwStatusLabel(this.recordValue));
		this.setFooter(this.footerHints());

		const rows = this.buildRows();
		const height = Math.max(1, this.innerHeight);
		const maxScroll = Math.max(0, rows.length - height);
		if (this.followBottom || status === "running") {
			this.scrollValue = maxScroll;
		} else {
			this.scrollValue = Math.max(0, Math.min(this.scrollValue, maxScroll));
		}
		const start = Math.max(0, Math.min(this.scrollValue, maxScroll));
		const visible = rows.slice(start, start + height);
		this.setRows(visible);
	}
}
