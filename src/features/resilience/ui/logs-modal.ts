/**
 * `/logs` и `L` при падении RPC: кольцевой лог stderr/ошибок в стиле
 * Adaptive Bottom Sheet — без внешней рамки, accent-линия сверху, split-preview
 * справа на широком экране.
 */
import {
	BoxRenderable,
	TextRenderable,
	type CliRenderer,
	type KeyEvent,
	type MouseEvent,
} from "@opentui/core";
import type { LogEntry, ThemeTokens } from "../types.ts";
import { getSheetHost } from "../../management/ui/sheet.ts";
import { wrapLabeledText } from "../../management/ui/text-wrap.ts";
import { opaqueParts, styled, type Part } from "./styled.ts";
import { pageScrollStep } from "../../../format/keyboard.ts";

/** Необязательные данные о состоянии RPC-воркера для правой панели. */
export type RpcStatus = {
	command?: string;
	protocol?: string;
	state?: string;
	pid?: number;
	stderrLines?: number;
};

export type LogsModalOptions = {
	title?: string;
	entries: readonly LogEntry[];
	onClose?: () => void;
	/** `c` — скопировать весь лог через колбэк (например, OSC 52). */
	onCopy?: (text: string) => void;
	maxVisible?: number;
	/** Сводка RPC для split-preview; при отсутствии часть полей выводится из лога. */
	rpcStatus?: RpcStatus;
	/** Необязательная accent-строка статуса над горизонтальной линией. */
	status?: string;
};

const MIN_HEIGHT = 7;
const MIN_VISIBLE = 3;
const MAX_SHEET_RATIO = 0.48;
const DEFAULT_COMMAND = "omp --mode rpc-ui";
const DEFAULT_PROTOCOL = "v2";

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
	theme: ThemeTokens;
	readonly root: BoxRenderable;
	private readonly options: LogsModalOptions;
	private readonly host?: BoxRenderable;
	private readonly sheetMode: boolean;
	private readonly headerRow: BoxRenderable;
	private readonly titleWrap: BoxRenderable;
	private readonly header: TextRenderable;
	private readonly subtitleText: TextRenderable;
	private readonly closeText: TextRenderable;
	private readonly bodyOuter: BoxRenderable;
	private readonly body: BoxRenderable;
	private readonly previewRule: BoxRenderable;
	private readonly previewBox: BoxRenderable;
	private readonly statusText: TextRenderable;
	private readonly footerRule: TextRenderable;
	private readonly footerRow: BoxRenderable;
	private readonly footerText: TextRenderable;
	private readonly footerRightText: TextRenderable;
	private entries: LogEntry[];
	private scroll = 0;
	private maxVisible: number;
	private split = false;
	private closed = false;
	private readonly onResize: () => void;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: LogsModalOptions) {
		this.renderer = renderer;
		this.theme = theme;
		this.options = options;
		this.entries = [...options.entries];
		this.maxVisible = Math.max(MIN_VISIBLE, options.maxVisible ?? 18);
		this.host = getSheetHost();
		this.sheetMode = Boolean(this.host);

		const maxSheetHeight = this.maxSheetHeight();
		this.root = new BoxRenderable(renderer, {
			position: this.sheetMode ? undefined : "absolute",
			zIndex: this.sheetMode ? 0 : 210,
			flexDirection: "column",
			width: "100%",
			height: this.sheetMode ? "auto" : Math.max(MIN_HEIGHT, maxSheetHeight),
			maxHeight: maxSheetHeight,
			left: this.sheetMode ? undefined : 0,
			top: this.sheetMode ? undefined : Math.max(0, renderer.height - Math.max(MIN_HEIGHT, maxSheetHeight)),
			border: ["top"],
			borderColor: theme.accent,
			backgroundColor: theme.bg,
		});

		this.headerRow = new BoxRenderable(renderer, {
			flexDirection: "row",
			width: "100%",
			height: 1,
			flexShrink: 0,
			paddingX: 1,
			backgroundColor: theme.bg,
		});
		this.titleWrap = new BoxRenderable(renderer, {
			flexDirection: "row",
			flexGrow: 1,
			height: 1,
			minWidth: 0,
			backgroundColor: theme.bg,
		});
		this.header = new TextRenderable(renderer, {
			content: "",
			fg: theme.fg,
			wrapMode: "none",
			truncate: true,
			flexShrink: 1,
			selectable: false,
		});
		this.subtitleText = new TextRenderable(renderer, {
			content: "",
			fg: theme.muted,
			wrapMode: "none",
			truncate: true,
			flexShrink: 1,
			selectable: false,
		});
		this.closeText = new TextRenderable(renderer, {
			content: styled(opaqueParts([{ text: "[Esc]", fg: theme.dim }], theme.bg)),
			wrapMode: "none",
			flexShrink: 0,
			selectable: false,
		});
		this.closeText.onMouseDown = () => this.close();
		this.titleWrap.add(this.header);
		this.titleWrap.add(this.subtitleText);
		this.headerRow.add(this.titleWrap);
		this.headerRow.add(this.closeText);

		this.bodyOuter = new BoxRenderable(renderer, {
			flexDirection: "column",
			width: "100%",
			minHeight: 0,
			backgroundColor: theme.bg,
		});
		this.body = new BoxRenderable(renderer, {
			flexDirection: "column",
			flexGrow: 1,
			flexShrink: 1,
			minHeight: 0,
			minWidth: 0,
			overflow: "hidden",
			backgroundColor: theme.bg,
		});
		this.previewRule = new BoxRenderable(renderer, {
			flexDirection: "column",
			width: 1,
			flexShrink: 0,
			backgroundColor: theme.rule,
			visible: false,
		});
		this.previewBox = new BoxRenderable(renderer, {
			flexDirection: "column",
			width: "44%",
			flexShrink: 0,
			paddingLeft: 1,
			overflow: "hidden",
			backgroundColor: theme.bg,
			visible: false,
		});
		this.bodyOuter.add(this.body);
		this.bodyOuter.add(this.previewRule);
		this.bodyOuter.add(this.previewBox);

		this.statusText = new TextRenderable(renderer, {
			content: "",
			fg: theme.accent,
			wrapMode: "none",
			truncate: true,
			flexShrink: 0,
			paddingX: 1,
			selectable: false,
		});
		this.statusText.visible = false;
		this.footerRule = new TextRenderable(renderer, {
			content: styled([{ text: "", fg: theme.rule }]),
			wrapMode: "none",
			flexShrink: 0,
			selectable: false,
		});
		this.footerRow = new BoxRenderable(renderer, {
			flexDirection: "row",
			width: "100%",
			height: 1,
			flexShrink: 0,
			paddingX: 1,
			backgroundColor: theme.bg,
		});
		this.footerText = new TextRenderable(renderer, {
			content: styled(opaqueParts([{ text: "↑/↓ · PgUp/PgDn scroll · c copy", fg: theme.dim }], theme.bg)),
			wrapMode: "none",
			truncate: true,
			flexGrow: 1,
			selectable: false,
		});
		this.footerRightText = new TextRenderable(renderer, {
			content: styled(opaqueParts([{ text: "/logs", fg: theme.muted }], theme.bg)),
			wrapMode: "none",
			flexShrink: 0,
			selectable: false,
		});
		this.footerRow.add(this.footerText);
		this.footerRow.add(this.footerRightText);

		this.root.add(this.headerRow);
		this.root.add(this.bodyOuter);
		this.root.add(this.statusText);
		this.root.add(this.footerRule);
		this.root.add(this.footerRow);

		if (this.host) this.host.add(this.root);
		else renderer.root.add(this.root);

		this.onResize = () => {
			this.layout();
			this.render();
			setTimeout(() => {
				if (!this.closed) {
					this.layout();
					this.render();
				}
			}, 0).unref?.();
		};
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

	setTheme(theme: ThemeTokens): void {
		this.theme = theme;
		this.root.backgroundColor = theme.bg;
		this.root.borderColor = theme.accent;
		this.headerRow.backgroundColor = theme.bg;
		this.titleWrap.backgroundColor = theme.bg;
		this.bodyOuter.backgroundColor = theme.bg;
		this.body.backgroundColor = theme.bg;
		this.previewRule.backgroundColor = theme.rule;
		this.previewBox.backgroundColor = theme.bg;
		this.statusText.fg = theme.accent;
		this.header.fg = theme.fg;
		this.subtitleText.fg = theme.muted;
		this.footerText.fg = theme.dim;
		this.footerRightText.fg = theme.muted;
		this.updateFooterRule();
		this.render();
		this.renderer.requestRender?.();
	}

	setEntries(entries: readonly LogEntry[]): void {
		this.entries = [...entries];
		this.layout();
		this.render();
	}

	private totalVisualRows(): number {
		return this.wrappedEntryRows().length;
	}

	handleKey(key: KeyEvent): boolean {
		if (this.closed) return false;
		const page = pageScrollStep(this.maxVisible, Boolean(key.shift));
		if (key.name === "escape" || (key.ctrl && key.name === "c")) {
			this.close();
			return true;
		}
		const maxScroll = Math.max(0, this.totalVisualRows() - this.maxVisible);
		if (key.name === "up") {
			this.scroll = Math.max(0, this.scroll - 1);
			this.render();
			return true;
		}
		if (key.name === "down") {
			this.scroll = Math.min(maxScroll, this.scroll + 1);
			this.render();
			return true;
		}
		if (key.name === "pageup") {
			this.scroll = Math.max(0, this.scroll - page);
			this.render();
			return true;
		}
		if (key.name === "pagedown") {
			this.scroll = Math.min(maxScroll, this.scroll + page);
			this.render();
			return true;
		}
		if (key.name === "home") {
			this.scroll = 0;
			this.render();
			return true;
		}
		if (key.name === "end") {
			this.scroll = maxScroll;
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
			this.host?.remove(this.root);
		} catch {
			// уже вынут/хоста нет
		}
		try {
			this.root.destroyRecursively();
		} catch {
			// renderer уже закрыт
		}
		this.renderer.requestRender?.();
		this.options.onClose?.();
	}

	private maxSheetHeight(): number {
		return Math.max(MIN_HEIGHT, Math.floor(this.renderer.height * MAX_SHEET_RATIO));
	}

	private hasStatus(): boolean {
		return Boolean(this.options.status?.trim());
	}

	private innerWidth(): number {
		const raw = this.root.width;
		const width = typeof raw === "number" ? raw : this.renderer.width;
		return Math.max(1, Math.floor(width) - 2);
	}

	private layout(): void {
		if (this.closed) return;
		this.updateFooterRule();
		const chrome = 4 + (this.hasStatus() ? 1 : 0);
		const maxSheetHeight = this.maxSheetHeight();
		const bodyRows = Math.max(MIN_VISIBLE, maxSheetHeight - chrome);
		const cap = this.options.maxVisible ?? bodyRows;
		this.maxVisible = Math.max(MIN_VISIBLE, Math.min(bodyRows, cap));
		this.applySplit();

		if (this.sheetMode) {
			this.root.width = "100%";
			this.root.height = "auto";
			this.root.maxHeight = maxSheetHeight;
			this.clampScroll();
			this.updateFooterRule();
			this.renderer.requestRender?.();
			return;
		}

		const width = Math.max(1, this.renderer.width);
		const totalRows = this.totalVisualRows();
		const visibleRows = Math.min(Math.max(totalRows, 1), this.maxVisible);
		const height = Math.max(MIN_HEIGHT, Math.min(maxSheetHeight, chrome + visibleRows));
		this.root.width = width;
		this.root.height = height;
		this.root.maxHeight = maxSheetHeight;
		this.root.left = 0;
		this.root.top = Math.max(0, this.renderer.height - height);
		this.clampScroll();
		this.updateFooterRule();
		this.renderer.requestRender?.();
	}

	private applySplit(): void {
		const next = this.renderer.width >= 100;
		this.split = next;
		this.bodyOuter.flexDirection = next ? "row" : "column";
		this.previewRule.visible = next;
		this.previewBox.visible = next;
	}

	private clampScroll(): void {
		this.scroll = Math.max(0, Math.min(this.scroll, Math.max(0, this.totalVisualRows() - this.maxVisible)));
	}

	private wrappedEntryRows(): Part[][] {
		const textWidth = Math.max(10, this.innerWidth());
		const rows: Part[][] = [];
		for (const entry of this.entries) {
			const color =
				entry.level === "error"
					? this.theme.warn
					: entry.level === "warn"
						? this.theme.accent
						: entry.level === "info"
							? this.theme.success
							: this.theme.muted;
			const stamp = `${clock(entry.at)} `;
			const tag = `[${entry.level}] `;
			const prefix = `${stamp}${tag}`;
			const prefixText = prefix.replace(/[ ]+$/, "");
			const lines = wrapLabeledText(prefix, entry.text, textWidth, prefix.length);
			lines.forEach((line, index) => {
				if (index === 0) {
					const contentOffset = prefix.length;
					rows.push([
						{ text: stamp, fg: this.theme.dim, bg: this.theme.bg },
						{ text: tag, fg: color, bold: entry.level === "error", bg: this.theme.bg },
						{ text: line.slice(contentOffset), fg: color, bg: this.theme.bg },
					]);
				} else {
					const indent = line.slice(0, prefixText.length + 1);
					rows.push([
						{ text: indent, fg: this.theme.bg, bg: this.theme.bg },
						{ text: line.slice(indent.length), fg: color, bg: this.theme.bg },
					]);
				}
			});
		}
		return rows;
	}

	private render(): void {
		if (this.closed) return;
		this.clampScroll();
		const errorCount = this.entries.filter((entry) => entry.level === "error").length;
		this.header.content = styled(opaqueParts([{ text: this.options.title ?? "RPC logs", fg: this.theme.fg, bold: true }], this.theme.bg));
		this.subtitleText.content = styled(
			opaqueParts(
				[{ text: `  ${this.entries.length} lines · ${errorCount} errors`, fg: this.theme.muted }],
				this.theme.bg,
			),
		);

		const status = this.options.status?.trim() ?? "";
		this.statusText.content = status ? styled(opaqueParts([{ text: status, fg: this.theme.accent }], this.theme.bg)) : "";
		this.statusText.visible = Boolean(status);

		for (const child of this.body.getChildren()) child.destroy();
		if (this.entries.length === 0) {
			this.body.add(
				new TextRenderable(this.renderer, {
					content: styled(opaqueParts([{ text: "No logs yet", fg: this.theme.muted }], this.theme.bg)),
					paddingX: 1,
					wrapMode: "none",
					truncate: true,
					selectable: false,
				}),
			);
		}
		const allRows = this.wrappedEntryRows();
		const start = this.scroll;
		const end = Math.min(allRows.length, start + this.maxVisible);
		for (let index = start; index < end; index += 1) {
			const line = allRows[index]!;
			const row = new BoxRenderable(this.renderer, {
				width: "100%",
				height: 1,
				flexShrink: 0,
				paddingX: 1,
				backgroundColor: this.theme.bg,
			});
			row.add(
				new TextRenderable(this.renderer, {
					content: styled(opaqueParts(line, this.theme.bg)),
					bg: this.theme.bg,
					wrapMode: "none",
					truncate: true,
					selectable: false,
				}),
			);
			row.onMouseScroll = (event: MouseEvent) => {
				const direction = event.scroll?.direction === "up" ? -1 : event.scroll?.direction === "down" ? 1 : 0;
				if (direction !== 0) {
					const maxScroll = Math.max(0, this.totalVisualRows() - this.maxVisible);
					this.scroll = Math.max(0, Math.min(maxScroll, this.scroll + direction * 3));
					this.render();
				}
			};
			this.body.add(row);
		}

		this.renderPreview();
		this.updateFooterRule();
		this.renderer.requestRender?.();
	}

	private renderPreview(): void {
		for (const child of this.previewBox.getChildren()) child.destroy();
		if (!this.split) return;

		this.previewBox.add(
			new TextRenderable(this.renderer, {
				content: styled(opaqueParts([{ text: "RPC summary", fg: this.theme.accent, bold: true }], this.theme.bg)),
				bg: this.theme.bg,
				wrapMode: "none",
				truncate: true,
				selectable: false,
			}),
		);

		const rpc = this.options.rpcStatus ?? {};
		const state = rpc.state ?? this.deriveState();
		const stderrLines = rpc.stderrLines ?? this.entries.filter((entry) => entry.level === "stderr").length;
		const stateColor =
			state === "connected" || state === "ready"
				? this.theme.success
				: state === "idle" || state === "unknown"
					? this.theme.muted
					: this.theme.warn;

		this.addPreviewRow("Command", rpc.command ?? DEFAULT_COMMAND);
		this.addPreviewRow("Protocol", rpc.protocol ?? DEFAULT_PROTOCOL);
		this.addPreviewRow("State", state, stateColor);
		this.addPreviewRow("PID", rpc.pid === undefined ? "—" : String(rpc.pid));
		this.addPreviewRow("Stderr lines", String(stderrLines));
	}

	private addPreviewRow(key: string, value: string, valueColor?: string): void {
		const raw = this.root.width;
		const width = typeof raw === "number" ? raw : this.renderer.width;
		const rowWidth = Math.max(16, Math.floor(width * 0.44) - 3);
		const keyLabel = key.padEnd(13);
		const lines = wrapLabeledText(keyLabel, value, rowWidth, 13);
		for (const line of lines) {
			const row = new BoxRenderable(this.renderer, {
				flexDirection: "row",
				width: "100%",
				height: 1,
				flexShrink: 0,
				paddingX: 1,
				backgroundColor: this.theme.bg,
			});
			row.add(
				new TextRenderable(this.renderer, {
					content: styled(
						opaqueParts(
							[
								{ text: line.slice(0, 13), fg: this.theme.muted },
								{ text: line.slice(13), fg: valueColor ?? this.theme.fg },
							],
							this.theme.bg,
						),
					),
					bg: this.theme.bg,
					wrapMode: "none",
					truncate: true,
					selectable: false,
				}),
			);
			this.previewBox.add(row);
		}
	}

	private deriveState(): string {
		if (this.entries.some((entry) => entry.level === "error")) return "degraded";
		if (this.entries.length === 0) return "idle";
		return "connected";
	}

	private updateFooterRule(): void {
		const width = Math.max(1, this.sheetMode ? this.renderer.width : this.root.width);
		this.footerRule.content = styled([{ text: "─".repeat(width), fg: this.theme.rule }]);
	}
}

export { formatEntry };
