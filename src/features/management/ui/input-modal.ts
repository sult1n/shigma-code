/**
 * Однострочный/многострочный ввод для меток дерева, custom instructions и
 * `extension_ui_request` методов `input`/`editor`.
 */
import type { CliRenderer, KeyEvent, PasteEvent } from "@opentui/core";
import type { ThemeTokens } from "../types.ts";
import { ModalFrame, type RowView } from "./frame.ts";
import { pasteText } from "../../../format/paste.ts";

export type InputModalOptions = {
	title: string;
	subtitle?: string;
	initial?: string;
	placeholder?: string;
	/** Скрывать набранное (extension input с secret: true). */
	secret?: boolean;
	/** Многострочный редактор: Enter — перенос, Ctrl+Enter — отправить. */
	multiline?: boolean;
	footer?: string;
	onSubmit: (value: string) => void;
	onCancel: () => void;
};

export class InputModal extends ModalFrame {
	private value: string;
	private readonly inputOptions: InputModalOptions;
	private closed = false;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: InputModalOptions) {
		super(renderer, theme, {
			title: options.title,
			subtitle: options.subtitle,
			width: 70,
			height: options.multiline ? 14 : 9,
			footer:
				options.footer ??
				(options.multiline ? "Enter newline · Ctrl+Enter submit · Esc cancel" : "Enter apply · Esc cancel"),
		});
		this.inputOptions = options;
		this.value = options.initial ?? "";
		this.render();
	}

	get isClosed(): boolean {
		return this.closed;
	}

	get text(): string {
		return this.value;
	}

	handleKey(key: KeyEvent): boolean {
		if (this.closed) return false;
		if (key.name === "escape") {
			this.cancel();
			return true;
		}
		if (key.name === "return" || key.name === "enter") {
			if (this.inputOptions.multiline && !key.ctrl) {
				this.value += "\n";
				this.render();
				return true;
			}
			this.submit();
			return true;
		}
		if (key.name === "backspace") {
			this.value = this.value.slice(0, -1);
			this.render();
			return true;
		}
		if (key.ctrl || key.meta || key.option) return false;
		if (typeof key.sequence === "string" && key.sequence.length === 1 && key.sequence >= " ") {
			this.value += key.sequence;
			this.render();
			return true;
		}
		return false;
	}

	handlePaste(event: PasteEvent): boolean {
		if (this.closed) return false;
		const text = pasteText(event.bytes, { multiline: this.inputOptions.multiline });
		if (!text) return true;
		this.value += text;
		this.render();
		return true;
	}

	dismiss(): void {
		if (this.closed) return;
		this.closed = true;
		this.destroy();
	}

	submit(): void {
		if (this.closed) return;
		const value = this.value;
		this.closed = true;
		this.destroy();
		this.inputOptions.onSubmit(value);
	}

	cancel(): void {
		if (this.closed) return;
		this.closed = true;
		this.destroy();
		this.inputOptions.onCancel();
	}

	protected requestClose(): void {
		this.cancel();
	}

	protected render(): void {
		const shown = this.inputOptions.secret ? this.value.replace(/./g, "•") : this.value;
		const rows: RowView[] = [];
		const rule = "─".repeat(Math.max(8, this.innerWidth));
		if (this.inputOptions.multiline) {
			const lines = shown.split("\n");
			const visible = lines.slice(-Math.max(1, this.innerHeight - 3));
			for (const line of visible) {
				rows.push({ parts: [{ text: "  ", fg: this.theme.dim }, { text: line || " ", fg: this.theme.fg }] });
			}
			rows.push({ parts: [{ text: rule, fg: this.theme.rule }] });
			rows.push({
				parts: [{ text: "> ", fg: this.theme.accent, bold: true }, { text: "Ctrl+Enter submit", fg: this.theme.dim }],
			});
		} else {
			rows.push({
				parts: [
					{ text: "> ", fg: this.theme.accent, bold: true },
					{ text: shown, fg: this.theme.fg },
					{ text: "▏", fg: this.theme.accent },
				],
			});
			rows.push({ parts: [{ text: rule, fg: this.theme.accent }] });
			if (this.value.length === 0 && this.inputOptions.placeholder) {
				rows.push({ parts: [{ text: `  ${this.inputOptions.placeholder}`, fg: this.theme.dim }] });
			}
		}
		this.setRows(rows);
	}
}
