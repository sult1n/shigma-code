/**
 * `/logs` и `L` при падении RPC: кольцевой лог stderr/ошибок в стиле проекта.
 */
import {
	BoxRenderable,
	TextRenderable,
	type CliRenderer,
	type KeyEvent,
	type MouseEvent,
} from "@opentui/core";
import type { LogEntry, ThemeTokens } from "../types.ts";
import { styled, truncate, type Part } from "./styled.ts";

export type LogsModalOptions = {
	title?: string;
	entries: readonly LogEntry[];
	onClose?: () => void;
	/** `c` — скопировать весь лог через колбэк (например, OSC 52). */
	onCopy?: (text: string) => void;
	maxVisible?: number;
};

function clock(at: number): string {
	const date = new Date(at);
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatEntry(entry: LogEntry): string {
	return `${clock(entry.at)} [${entry.level}] ${entry.text}`;
}

export class LogsModal {
	readonly renderer: CliRenderer;
	readonly theme: ThemeTokens;
	readonly root: BoxRenderable;
	private readonly options: LogsModalOptions;
	private readonly header: TextRenderable;
	private readonly footer: TextRenderable;
	private readonly body: BoxRenderable;
	private entries: LogEntry[];
	private scroll = 0;
	private maxVisible: number;
	private closed = false;
	private readonly onResize: () => void;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: LogsModalOptions) {
		this.renderer = renderer;
		this.theme = theme;
		this.options = options;
		this.entries = [...options.entries];
		this.maxVisible = Math.max(5, options.maxVisible ?? 18);
		this.root = new BoxRenderable(renderer, {
			position: "absolute",
			zIndex: 210,
			flexDirection: "column",
			width: 90,
			height: Math.min(26, renderer.height - 2),
			paddingX: 1,
			border: true,
			borderStyle: "single",
			borderColor: theme.rule,
			backgroundColor: theme.bg,
		});
		this.header = new TextRenderable(renderer, { content: "", fg: theme.fg, wrapMode: "none", truncate: true });
		this.footer = new TextRenderable(renderer, {
			content: styled([{ text: "↑/↓ · PgUp/PgDn — скролл · c — копировать · Esc — закрыть", fg: theme.dim }]),
			wrapMode: "none",
			truncate: true,
		});
		this.body = new BoxRenderable(renderer, {
			flexGrow: 1,
			flexDirection: "column",
			width: "100%",
			overflow: "hidden",
			backgroundColor: theme.bg,
		});
		this.root.add(this.header);
		this.root.add(this.body);
		this.root.add(this.footer);
		renderer.root.add(this.root);
		this.onResize = () => this.layout();
		renderer.on("resize", this.onResize);
		this.layout();
		this.render();
	}

	get isOpen(): boolean {
		return !this.closed;
	}

	get text(): string {
		return this.entries.map(formatEntry).join("\n");
	}

	setEntries(entries: readonly LogEntry[]): void {
		this.entries = [...entries];
		this.render();
	}

	handleKey(key: KeyEvent): boolean {
		if (this.closed) return false;
		const page = this.maxVisible;
		if (key.name === "escape" || (key.ctrl && key.name === "c")) {
			this.close();
			return true;
		}
		if (key.name === "up") {
			this.scroll = Math.max(0, this.scroll - 1);
			this.render();
			return true;
		}
		if (key.name === "down") {
			this.scroll = Math.min(Math.max(0, this.entries.length - this.maxVisible), this.scroll + 1);
			this.render();
			return true;
		}
		if (key.name === "pageup") {
			this.scroll = Math.max(0, this.scroll - page);
			this.render();
			return true;
		}
		if (key.name === "pagedown") {
			this.scroll = Math.min(Math.max(0, this.entries.length - this.maxVisible), this.scroll + page);
			this.render();
			return true;
		}
		if (key.name === "home") {
			this.scroll = 0;
			this.render();
			return true;
		}
		if (key.name === "end") {
			this.scroll = Math.max(0, this.entries.length - this.maxVisible);
			this.render();
			return true;
		}
		if (key.name === "c" && !key.ctrl && !key.meta) {
			this.options.onCopy?.(this.text);
			return true;
		}
		return true;
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.renderer.off("resize", this.onResize);
		try {
			this.root.destroyRecursively();
		} catch {
			// renderer уже закрыт
		}
		this.renderer.requestRender?.();
		this.options.onClose?.();
	}

	private layout(): void {
		const width = Math.min(90, Math.max(34, this.renderer.width - 4));
		const height = Math.min(26, Math.max(7, this.renderer.height - 2));
		this.root.width = width;
		this.root.height = height;
		this.root.left = Math.max(1, Math.floor((this.renderer.width - width) / 2));
		this.root.top = Math.max(1, Math.floor((this.renderer.height - height) / 2));
		this.maxVisible = Math.max(5, height - 4);
		this.clampScroll();
		this.renderer.requestRender?.();
	}

	private clampScroll(): void {
		this.scroll = Math.max(0, Math.min(this.scroll, Math.max(0, this.entries.length - this.maxVisible)));
	}

	private render(): void {
		if (this.closed) return;
		this.clampScroll();
		const errorCount = this.entries.filter((entry) => entry.level === "error").length;
		this.header.content = styled([
			{ text: this.options.title ?? "RPC logs", fg: this.theme.fg, bold: true },
			{ text: `  ${this.entries.length} строк · ${errorCount} ошибок`, fg: this.theme.muted },
		]);
		for (const child of this.body.getChildren()) child.destroy();
		const start = this.scroll;
		const end = Math.min(this.entries.length, start + this.maxVisible);
		if (this.entries.length === 0) {
			this.body.add(new TextRenderable(this.renderer, { content: styled([{ text: "Логов пока нет", fg: this.theme.muted }]) }));
		}
		for (let index = start; index < end; index += 1) {
			const entry = this.entries[index]!;
			const color =
				entry.level === "error" ? this.theme.warn : entry.level === "warn" ? this.theme.accent : entry.level === "info" ? this.theme.success : this.theme.muted;
			const line: Part[] = [
				{ text: `${clock(entry.at)} `, fg: this.theme.dim },
				{ text: `[${entry.level}] `, fg: color, bold: entry.level === "error" },
				{ text: truncate(entry.text, Math.max(10, this.root.width - 18)), fg: color },
			];
			const row = new BoxRenderable(this.renderer, {
				width: "100%",
				height: 1,
				backgroundColor: this.theme.bg,
			});
			row.add(new TextRenderable(this.renderer, { content: styled(line), wrapMode: "none", truncate: true }));
			row.onMouseScroll = (event: MouseEvent) => {
				const direction = event.scroll?.direction === "up" ? -1 : event.scroll?.direction === "down" ? 1 : 0;
				if (direction !== 0) {
					this.scroll = Math.max(0, Math.min(Math.max(0, this.entries.length - this.maxVisible), this.scroll + direction * 3));
					this.render();
				}
			};
			this.body.add(row);
		}
		this.renderer.requestRender?.();
	}
}

export { formatEntry };
