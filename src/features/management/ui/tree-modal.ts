/**
 * `/tree`: дерево веток текущей сессии, прыжок по узлу, суммаризация
 * брошенной ветки, метки и возврат текста пользователя в композер.
 */
import type { CliRenderer, KeyEvent } from "@opentui/core";
import type { PickerItem, SessionEntry, ThemeTokens } from "../types.ts";
import type { RpcActions } from "../services/rpc-actions.ts";
import { TreeController, formatTreeRow, treePrefix, type EntryKind, type TreeRow } from "../services/tree.ts";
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
	private readonly actions: TreeModalActions;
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
			title: "Дерево диалога",
			items: [],
			height: 28,
			footer: "↑/↓ — выбор · Enter — перейти · s — с summary · S — свой промпт · l — метка · a — прервать summary · Esc",
			emptyText: "В сессии пока нет сообщений",
			onActivate: (item) => void this.jump(item),
			onCancel: () => options.onClose?.(),
			onKey: (key) => this.customKey(key),
		});
		this.actions = options.actions;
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
			this.setTitle("Дерево диалога", `${this.rows.length} записей · ${this.source}`);
			this.setFooter("↑/↓ — выбор · Enter — перейти · s — с summary · S — свой промпт · l — метка · a — прервать summary · Esc");
		} catch (error) {
			this.setFooter(`Не удалось загрузить дерево: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private toItems(): PickerItem[] {
		return this.rows.map((row) => ({
			id: row.entry.id,
			title: row.preview,
			description: row.kind === "entry" ? row.entry.type : row.kind,
			badge: row.label,
			current: row.entry.id === this.leafId,
			payload: row,
		}));
	}

	protected rowParts(item: PickerItem, selected: boolean): Part[] {
		const row = item.payload as TreeRow;
		const t = this.theme;
		const parts: Part[] = [
			{ text: treePrefix(row), fg: t.dim },
			{ text: row.active ? "• " : "  ", fg: t.accent, bold: row.active },
		];
		if (row.label) parts.push({ text: `[${row.label}] `, fg: t.accent, bold: true });
		parts.push({ text: `${row.kind}: `, fg: t[KIND_COLOR[row.kind]] });
		parts.push({ text: row.preview || "(пусто)", fg: row.active ? t.fg : t.muted });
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
			title: "Метка",
			subtitle: row.entry.id,
			initial: row.label ?? "",
			placeholder: "пусто — снять метку",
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
			this.modalOptions.onNotice?.(label ? `Метка: ${label}` : "Метка снята");
		} catch (error) {
			this.setFooter(`Не удалось поставить метку: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private openInstructions(): void {
		this.input = new InputModal(this.renderer, this.theme, {
			title: "Summary брошенной ветки",
			subtitle: "свой промпт для суммаризации",
			placeholder: "например: оставь только решения и открытые вопросы",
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
			this.setFooter("Суммаризация не запущена");
			return;
		}
		try {
			this.controller.abortSummary();
			this.setFooter("Суммаризация прервана");
		} catch (error) {
			this.setFooter(`Не удалось прервать: ${error instanceof Error ? error.message : String(error)}`);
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
			this.summarizing ? "суммаризирую брошенную ветку… Esc — прервать" : `перехожу к ${row.entry.id}…`,
		);
		const outcome = await this.controller.jump(row.entry.id, options);
		this.busy = false;
		this.summarizing = false;
		switch (outcome.status) {
			case "moved":
				if (outcome.editorText) this.modalOptions.onEditorText?.(outcome.editorText);
				this.modalOptions.onNotice?.(
					outcome.editorText ? "Ветка переключена, текст вернулся в инпут" : "Ветка переключена",
				);
				this.dismiss();
				this.modalOptions.onClose?.();
				return;
			case "cancelled":
				this.setFooter(outcome.aborted ? "summary прерван, лист не сдвинут" : "переход отменён");
				return;
			case "busy":
				this.setFooter("Сессия занята: дождитесь ответа или прервите генерацию");
				return;
			case "unsupported":
				this.setFooter("Этот ask-результат нельзя переоткрыть через RPC");
				return;
			case "failed":
				this.setFooter(`Ошибка: ${outcome.error}`);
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
