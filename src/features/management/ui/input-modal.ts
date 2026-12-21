/**
 * Однострочный/многострочный ввод для меток дерева, custom instructions и
 * `extension_ui_request` методов `input`/`editor`.
 */
import type { CliRenderer, KeyEvent, PasteEvent } from "@opentui/core";
import type { ThemeTokens } from "../types.ts";
import { ModalFrame, type RowView } from "./frame.ts";
import { pasteText } from "../../../format/paste.ts";
import { LineInput } from "../../../format/line-input.ts";
import { shortcutKeyName } from "../../../format/keyboard.ts";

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
	private readonly input: LineInput;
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
		this.input = new LineInput(options.initial ?? "", { multiline: options.multiline === true, cursor: "end" });
		this.render();
	}

	get isClosed(): boolean {
		return this.closed;
	}

	get text(): string {
		return this.input.value;
	}

	handleKey(key: KeyEvent): boolean {
		if (this.closed) return false;
		const name = shortcutKeyName(key.name);
		if (name === "escape") {
			this.cancel();
			return true;
		}
		if (name === "return" || name === "enter" || name === "linefeed") {
			if (this.inputOptions.multiline && !key.ctrl) {
				this.input.insert("\n");
				this.render();
				return true;
			}
			this.submit();
			return true;
		}
		if (this.input.handleKey(key)) {
			this.render();
			return true;
		}
		return false;
	}

	handlePaste(event: PasteEvent): boolean {
		if (this.closed) return false;
		const text = pasteText(event.bytes, { multiline: this.inputOptions.multiline });
		if (!text) return true;
		this.input.insert(text);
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
		const value = this.input.value;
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
		const rows: RowView[] = [];
		const rule = "─".repeat(Math.max(8, this.innerWidth));
		if (this.inputOptions.multiline) {
			const value = this.input.value;
			const lines = value.split("\n");
			const { line: cursorLine, column } = this.input.lineColumn();
			const visibleCount = Math.max(1, this.innerHeight - 3);
			let start = Math.max(0, lines.length - visibleCount);
			if (cursorLine < start) start = cursorLine;
			else if (cursorLine >= start + visibleCount) start = cursorLine - visibleCount + 1;
			start = Math.max(0, Math.min(start, Math.max(0, lines.length - visibleCount)));
			const secret = this.inputOptions.secret === true;
			for (let index = start; index < Math.min(lines.length, start + visibleCount); index += 1) {
				const rawLine = lines[index] ?? "";
				const line = secret ? "•".repeat(Array.from(rawLine).length) : rawLine;
				if (index === cursorLine) {
					const chars = Array.from(line);
					const at = Math.max(0, Math.min(column, chars.length));
					rows.push({
						parts: [
							{ text: "  ", fg: this.theme.dim },
							{ text: chars.slice(0, at).join(""), fg: this.theme.fg },
							{ text: "▏", fg: this.theme.accent },
							{ text: chars.slice(at).join(""), fg: this.theme.fg },
						],
					});
				} else {
					rows.push({ parts: [{ text: "  ", fg: this.theme.dim }, { text: line || " ", fg: this.theme.fg }] });
				}
			}
			rows.push({ parts: [{ text: rule, fg: this.theme.rule }] });
			rows.push({
				parts: [{ text: "> ", fg: this.theme.accent, bold: true }, { text: "Ctrl+Enter submit", fg: this.theme.dim }],
			});
		} else {
			const { before, after } = this.input.split(this.inputOptions.secret === true);
			rows.push({
				parts: [
					{ text: "> ", fg: this.theme.accent, bold: true },
					{ text: before, fg: this.theme.fg },
					{ text: "▏", fg: this.theme.accent },
					{ text: after, fg: this.theme.fg },
				],
			});
			rows.push({ parts: [{ text: rule, fg: this.theme.accent }] });
			if (this.input.value.length === 0 && this.inputOptions.placeholder) {
				rows.push({ parts: [{ text: `  ${this.inputOptions.placeholder}`, fg: this.theme.dim }] });
			}
		}
		this.setRows(rows);
	}
}
