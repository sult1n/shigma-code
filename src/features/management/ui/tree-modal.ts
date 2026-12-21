/**
 * `/tree`: дерево веток текущей сессии, прыжок по узлу, суммаризация
 * брошенной ветки, метки и возврат текста пользователя в композер.
 */
import type { CliRenderer, KeyEvent } from "@opentui/core";
import type { PickerItem, SessionEntry, ThemeTokens } from "../types.ts";
import type { RpcActions } from "../services/rpc-actions.ts";
import { TreeController, entryPreview, formatTreeRow, treePrefix, type EntryKind, type TreeRow } from "../services/tree.ts";
import { InputModal } from "./input-modal.ts";
import { ModalPicker } from "./modal-picker.ts";
import type { Part } from "./styled.ts";

export type TreeModalActions = Pick<
	RpcActions,
	"getTree" | "getEntries" | "navigateTree" | "abortBranchSummary" | "setLabel"
>;

export type TreeModalOptions = {
	actions: TreeModalActions;
	/** Вернуть текст выбранного user-сообщения в инпут. */
	onEditorText?: (text: string) => void;
	onNotice?: (message: string) => void;
	onClose?: () => void;
};

const KIND_COLOR: Record<EntryKind, keyof ThemeTokens> = {
	user: "fg",
	assistant: "muted",
	tool: "success",
	system: "dim",
	summary: "codeBlock",
	model: "dim",
	thinking: "thinking",
	label: "accent",
	custom: "inlineCode",
	entry: "muted",
};

export class TreeModal extends ModalPicker {
	readonly ready: Promise<void>;
	private readonly controller: TreeController;
	private readonly modalOptions: TreeModalOptions;
	private rows: TreeRow[] = [];
	private leafId: string | null = null;
	private source: "get_tree" | "get_entries" = "get_tree";
	private summarizing = false;
	private input?: InputModal;
	private busy = false;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: TreeModalOptions) {
		super(renderer, theme, {
			title: "Session tree",
			items: [],
			height: 28,
			footer: "↑/↓ select · Enter jump · s summary · S custom summary · l label · a abort summary · Esc",
			emptyText: "No messages in this session",
			onActivate: (item) => void this.jump(item),
			onCancel: () => options.onClose?.(),
			onKey: (key) => this.customKey(key),
		});
		this.controller = new TreeController(options.actions);
		this.modalOptions = options;
		this.ready = this.load();
	}

	async load(keepId?: string): Promise<void> {
		try {
			const loaded = await this.controller.load();
			this.rows = loaded.rows;
			this.leafId = loaded.leafId;
			this.source = loaded.source;
			this.setItems(this.toItems(), { keepSelection: Boolean(keepId) });
			if (keepId) {
				const index = this.itemsValue.findIndex((item) => item.id === keepId);
				if (index >= 0) this.selectIndex(index);
			}
			this.setTitle("Session tree", `${this.rows.length} entries · ${this.source}`);
			this.setFooter("↑/↓ select · Enter jump · s summary · S custom summary · l label · a abort summary · Esc");
		} catch (error) {
			this.setFooter(`Failed to load tree: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private rowPreview(row: TreeRow): string {
		return entryPreview(row.entry, Number.POSITIVE_INFINITY);
	}

	private toItems(): PickerItem[] {
		return this.rows.map((row) => ({
			id: row.entry.id,
			title: this.rowPreview(row),
			description: row.kind === "entry" ? row.entry.type : row.kind,
			badge: row.label,
			current: row.entry.id === this.leafId,
			payload: row,
		}));
	}

	protected rowParts(item: PickerItem, _selected: boolean): Part[] {
		const row = item.payload as TreeRow;
		const t = this.theme;
		const parts: Part[] = [
			{ text: treePrefix(row), fg: t.dim },
			{ text: row.active ? "• " : "  ", fg: t.accent, bold: row.active },
		];
		if (row.label) parts.push({ text: `[${row.label}] `, fg: t.accent, bold: true });
		parts.push({ text: `${row.kind}: `, fg: t[KIND_COLOR[row.kind]] });
		parts.push({ text: this.rowPreview(row) || "(empty)", fg: row.active ? t.fg : t.muted });
		return parts;
	}

	private customKey(key: KeyEvent): boolean {
		if (this.input) {
			return this.input.handleKey(key);
		}
		if (this.busy) {
			if (key.name === "escape" || key.name === "a") {
				this.abortSummary();
				return true;
			}
			return true;
		}
		if (this.summarizing) {
			if (key.name === "escape" || key.name === "a") {
				this.abortSummary();
				return true;
			}
			return true;
		}
		if (key.ctrl || key.meta || key.option) return false;
		if (key.name === "s") {
			void this.jump(this.selectedItem, { summarize: true });
			return true;
		}
		if (key.name === "S" || (key.shift && key.name === "s")) {
			this.openInstructions();
			return true;
		}
		if (key.name === "l") {
			this.openLabel();
			return true;
		}
		if (key.name === "a") {
			this.abortSummary();
			return true;
		}
		if (key.name === "r") {
			void this.load(this.selectedItem?.id);
			return true;
		}
		return false;
	}

	private openLabel(): void {
		const row = this.selectedItem?.payload as TreeRow | undefined;
		if (!row) return;
		this.input = new InputModal(this.renderer, this.theme, {
			title: "Label",
			subtitle: row.entry.id,
			initial: row.label ?? "",
			placeholder: "empty — clear label",
			onSubmit: (value) => {
				this.input = undefined;
				void this.applyLabel(row.entry.id, value.trim() || undefined);
			},
			onCancel: () => {
				this.input = undefined;
			},
		});
	}

	private async applyLabel(entryId: string, label?: string): Promise<void> {
		try {
			await this.controller.setLabel(entryId, label);
			await this.load(entryId);
			this.modalOptions.onNotice?.(label ? `Label: ${label}` : "Label cleared");
		} catch (error) {
			this.setFooter(`Failed to set label: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private openInstructions(): void {
		this.input = new InputModal(this.renderer, this.theme, {
			title: "Abandoned branch summary",
			subtitle: "custom prompt for summarization",
			placeholder: "e.g. keep only decisions and open questions",
			multiline: true,
			onSubmit: (value) => {
				this.input = undefined;
				void this.jump(this.selectedItem, { summarize: true, customInstructions: value.trim() || undefined });
			},
			onCancel: () => {
				this.input = undefined;
			},
		});
	}

	private abortSummary(): void {
		if (!this.busy && !this.summarizing) {
			this.setFooter("Summarization was not started");
			return;
		}
		try {
			this.controller.abortSummary();
			this.setFooter("Summarization aborted");
		} catch (error) {
			this.setFooter(`Failed to abort: ${error instanceof Error ? error.message : String(error)}`);
		}
		this.summarizing = false;
		this.busy = false;
	}

	private async jump(
		item: PickerItem | undefined,
		options: { summarize?: boolean; customInstructions?: string } = {},
	): Promise<void> {
		const row = item?.payload as TreeRow | undefined;
		if (!row || this.busy) return;
		this.busy = true;
		this.summarizing = options.summarize === true;
		this.setFooter(
			this.summarizing ? "summarizing abandoned branch… Esc to abort" : `jumping to ${row.entry.id}…`,
		);
		const outcome = await this.controller.jump(row.entry.id, options);
		this.busy = false;
		this.summarizing = false;
		switch (outcome.status) {
			case "moved":
				if (outcome.editorText) this.modalOptions.onEditorText?.(outcome.editorText);
				this.modalOptions.onNotice?.(
					outcome.editorText ? "Branch switched, text restored to input" : "Branch switched",
				);
				this.dismiss();
				this.modalOptions.onClose?.();
				return;
			case "cancelled":
				this.setFooter(outcome.aborted ? "summary aborted, leaf not moved" : "jump cancelled");
				return;
			case "busy":
				this.setFooter("Session busy: wait for completion or abort generation");
				return;
			case "unsupported":
				this.setFooter("This ask result cannot be reopened over RPC");
				return;
			case "failed":
				this.setFooter(`Error: ${outcome.error}`);
		}
	}

	/** Текущая строка (для тестов). */
	get selectedRow(): TreeRow | undefined {
		return this.selectedItem?.payload as TreeRow | undefined;
	}

	/** Отладочная строка выбранного узла. */
	get selectedLine(): string {
		const row = this.selectedRow;
		return row ? formatTreeRow(row) : "";
	}

	/** Экспорт записи по id (для тестов). */
	entryById(id: string): SessionEntry | undefined {
		return this.rows.find((row) => row.entry.id === id)?.entry;
	}
}
