/** Output sheet for `/skills` CLI commands: scrollable text without RPC log chrome. */
import type { CliRenderer, KeyEvent } from "@opentui/core";
import type { ThemeTokens } from "../types.ts";
import { ModalFrame, type RowView } from "./frame.ts";
import type { Part } from "./styled.ts";
import { wrapLines } from "./text-wrap.ts";
import { pageScrollStep } from "../../../format/keyboard.ts";

export type SkillsOutputOptions = {
	title: string;
	subtitle?: string;
	lines?: readonly string[];
	footerRight?: string;
	onClose?: () => void;
};

export class SkillsOutputModal extends ModalFrame {
	private linesValue: string[];
	private scrollValue = 0;
	private closed = false;
	private readonly outputOptions: SkillsOutputOptions;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: SkillsOutputOptions) {
		super(renderer, theme, {
			title: options.title,
			subtitle: options.subtitle,
			footer: "↑/↓ · PgUp/PgDn · Esc — close",
			footerRight: options.footerRight ?? "/skills",
			height: 20,
			onClose: () => options.onClose?.(),
		});
		this.outputOptions = options;
		this.linesValue = options.lines ? [...options.lines] : ["Running…"];
		this.render();
	}

	get isClosed(): boolean {
		return this.closed;
	}

	setLines(lines: readonly string[], subtitle?: string): void {
		if (this.closed) return;
		this.linesValue = lines.length > 0 ? [...lines] : ["(no output)"];
		this.scrollValue = 0;
		if (subtitle !== undefined) this.setTitle(this.outputOptions.title, subtitle);
		this.render();
	}

	/** Update title/status while the CLI command is still running. */
	setBusy(text: string): void {
		if (this.closed) return;
		this.setTitle(this.outputOptions.title, text);
		this.render();
	}

	private wrapped(): string[] {
		return wrapLines(this.linesValue, Math.max(1, this.innerWidth), { hangingLabels: true });
	}

	private maxScroll(lines: readonly string[]): number {
		return Math.max(0, lines.length - Math.max(1, this.innerHeight));
	}

	handleKey(key: KeyEvent): boolean {
		if (this.closed) return false;
		if (key.name === "escape") {
			this.requestClose();
			return true;
		}
		const lines = this.wrapped();
		const maxScroll = this.maxScroll(lines);
		const page = pageScrollStep(Math.max(1, this.innerHeight - 1), Boolean(key.shift));
		if (key.name === "up") {
			this.scrollValue = Math.max(0, this.scrollValue - 1);
			this.render();
			return true;
		}
		if (key.name === "down") {
			this.scrollValue = Math.min(maxScroll, this.scrollValue + 1);
			this.render();
			return true;
		}
		if (key.name === "pageup") {
			this.scrollValue = Math.max(0, this.scrollValue - page);
			this.render();
			return true;
		}
		if (key.name === "pagedown") {
			this.scrollValue = Math.min(maxScroll, this.scrollValue + page);
			this.render();
			return true;
		}
		if (key.name === "home") {
			this.scrollValue = 0;
			this.render();
			return true;
		}
		if (key.name === "end") {
			this.scrollValue = maxScroll;
			this.render();
			return true;
		}
		return false;
	}

	protected onLayout(): void {
		if (this.linesValue) this.render();
	}

	dismiss(): void {
		if (this.closed) return;
		this.closed = true;
		this.destroy();
	}

	protected requestClose(): void {
		if (this.closed) return;
		this.closed = true;
		this.outputOptions.onClose?.();
		this.destroy();
	}

	protected render(): void {
		if (this.closed) return;
		const lines = this.wrapped();
		const height = Math.max(1, this.innerHeight);
		const maxScroll = Math.max(0, lines.length - height);
		this.scrollValue = Math.max(0, Math.min(this.scrollValue, maxScroll));
		const start = this.scrollValue;
		const rows: RowView[] = [];
		for (let index = start; index < Math.min(lines.length, start + height); index += 1) {
			const line = lines[index]!;
			const parts: Part[] = [{ text: line, fg: this.theme.fg }];
			rows.push({ parts });
		}
		this.setRows(rows);
	}
}
