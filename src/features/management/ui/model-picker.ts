/**
 * `/model` и `Alt+P`: поиск по каталогу omp, `@`-роли, `←`/`→` — thinking,
 * индикатор текущей модели.
 */
import type { CliRenderer, KeyEvent } from "@opentui/core";
import type {
	ConfiguredThinkingLevel,
	ModelPickerResult,
	ModelPickerRow,
	PickerItem,
	ThemeTokens,
} from "../types.ts";
import type { RpcActions } from "../services/rpc-actions.ts";
import { ModalPicker } from "./modal-picker.ts";
import type { Part } from "./styled.ts";

export type ModelPickerActions = Pick<
	RpcActions,
	"getModelPicker" | "setModel" | "setThinkingLevel" | "getState" | "getAvailableThinkingLevels"
>;

export type ModelPickerModalOptions = {
	actions: ModelPickerActions;
	/** Вызывается после успешного `set_model`. */
	onChanged?: (row: ModelPickerRow, thinkingLevel?: ConfiguredThinkingLevel) => void;
	onClose?: () => void;
	onError?: (message: string) => void;
	initialQuery?: string;
};

export class ModelPickerModal extends ModalPicker {
	readonly ready: Promise<void>;
	private readonly actions: ModelPickerActions;
	private readonly modalOptions: ModelPickerModalOptions;
	private result: ModelPickerResult = { rows: [], recent: 0, total: 0 };
	private currentModel: string | undefined;
	private pendingThinking = new Map<string, ConfiguredThinkingLevel>();
	private loadToken = 0;
	private busy = false;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: ModelPickerModalOptions) {
		super(renderer, theme, {
			title: "Модель",
			subtitle: "Alt+P",
			items: [],
			height: 24,
			footer: "↑/↓ — выбор · Enter — применить · ←/→ — thinking · @role — роли · Esc — закрыть",
			emptyText: "Каталог моделей пуст",
			onActivate: (item, activation) => void this.choose(item, activation),
			onCancel: () => options.onClose?.(),
			onKey: (key, picker) => this.customKey(key, picker),
			onQueryChange: (query) => void this.load(query),
		});
		this.actions = options.actions;
		this.modalOptions = options;
		if (options.initialQuery) this.setQuery(options.initialQuery);
		this.ready = this.bootstrap();
	}

	private async bootstrap(): Promise<void> {
		try {
			const state = await this.actions.getState();
			const model = state.model;
			if (model && typeof model === "object") {
				this.currentModel = model.id ? `${model.provider ?? ""}/${model.id}` : undefined;
			}
		} catch {
			// состояние недоступно — просто без индикатора
		}
		await this.load(this.query);
	}

	/** Перезагрузить строки (серверный fuzzy/`@`-режим). */
	async load(query: string): Promise<void> {
		const token = ++this.loadToken;
		try {
			const result = await this.actions.getModelPicker(query || undefined, 100);
			if (token !== this.loadToken) return;
			this.result = result;
			this.setItems(this.toItems(result), { keepSelection: false });
			this.setFooter("↑/↓ — выбор · Enter — применить · ←/→ — thinking · @role — роли · Esc — закрыть");
		} catch (error) {
			if (token !== this.loadToken) return;
			this.fail(error);
		}
	}

	private toItems(result: ModelPickerResult): PickerItem[] {
		return result.rows.map((row, index) => {
			const key = modelKey(row);
			const thinking = this.pendingThinking.get(key) ?? row.thinkingLevel;
			return {
				id: row.role ? `role:${row.role}` : key,
				title: row.role ? `@${row.role}` : `${row.provider}/${row.id}`,
				description: row.name && row.name !== row.id ? row.name : undefined,
				badge: row.roles?.map((role) => `@${role.label}`).join(" ") || undefined,
				section: index < result.recent ? "Recent" : undefined,
				current: row.current === true,
				role: row.role,
				thinking: row.thinking,
				thinkingLevel: thinking,
				overContext: row.overContext,
				payload: row,
			};
		});
	}

	private customKey(key: KeyEvent, picker: ModalPicker): boolean {
		if (this.busy) return true;
		if (key.name !== "left" && key.name !== "right") return false;
		const item = picker.selectedItem;
		if (!item) return true;
		const row = item.payload as ModelPickerRow | undefined;
		if (!row) return true;
		const steps = item.thinking ?? row.thinking;
		if (!steps || steps.length === 0) {
			this.setFooter("У этой модели нет уровней thinking");
			return true;
		}
		const current = this.pendingThinking.get(modelKey(row)) ?? item.thinkingLevel ?? steps[0]!;
		const index = Math.max(0, steps.indexOf(current));
		const next = steps[(index + (key.name === "right" ? 1 : -1) + steps.length) % steps.length]!;
		this.pendingThinking.set(modelKey(row), next);
		item.thinkingLevel = next;
		this.setItems(this.itemsValue, { keepSelection: true });
		this.setFooter(`thinking → ${next}${item.current ? " (применяю…)" : " (применится с моделью)"}`);
		if (item.current) {
			void this.actions
				.setThinkingLevel(next)
				.then(() => this.modalOptions.onChanged?.(row, next))
				.catch((error: unknown) => this.fail(error));
		}
		return true;
	}

	private async choose(item: PickerItem, activation: "keyboard" | "mouse"): Promise<void> {
		if (this.busy) return;
		const row = item.payload as ModelPickerRow | undefined;
		if (!row) return;
		this.busy = true;
		this.setFooter(`применяю ${row.role ? `@${row.role}` : `${row.provider}/${row.id}`}…`);
		try {
			const thinking = this.pendingThinking.get(modelKey(row)) ?? item.thinkingLevel ?? row.thinkingLevel;
			await this.actions.setModel(row.provider, row.id, thinking, row.role);
			this.modalOptions.onChanged?.(row, thinking);
			this.dismiss();
			this.modalOptions.onClose?.();
		} catch (error) {
			this.busy = false;
			this.fail(error);
			if (activation === "mouse") this.setFooter("не удалось применить модель");
		}
	}

	private fail(error: unknown): void {
		const message = error instanceof Error ? error.message : String(error);
		this.setFooter(`Ошибка: ${message}`);
		this.modalOptions.onError?.(message);
	}

	/** Для тестов/интеграции: текущая выбранная строка. */
	get currentRow(): ModelPickerRow | undefined {
		return this.selectedItem?.payload as ModelPickerRow | undefined;
	}

	protected rowParts(item: PickerItem, selected: boolean): Part[] {
		const parts = super.rowParts(item, selected);
		if (item.current) parts.push({ text: "  текущая", fg: this.theme.success });
		return parts;
	}
}

function modelKey(row: ModelPickerRow): string {
	return `${row.provider}/${row.id}`;
}
