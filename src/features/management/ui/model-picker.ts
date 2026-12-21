/**
 * `/model` и `Alt+P`: поиск по каталогу omp, `@`-роли, `←`/`→` — thinking,
 * индикатор текущей модели.
 */
import { join } from "node:path";
import type { CliRenderer, KeyEvent, PasteEvent } from "@opentui/core";
import type {
	ConfiguredThinkingLevel,
	ModelPickerResult,
	ModelPickerRow,
	PickerItem,
	ThemeTokens,
} from "../types.ts";
import type { RpcActions } from "../services/rpc-actions.ts";
import { ModelConfigStore } from "../services/model-config.ts";
import { ModalPicker, type PreviewData } from "./modal-picker.ts";
import type { RowView } from "./frame.ts";
import type { Part } from "./styled.ts";
import { wrapText } from "./text-wrap.ts";
import { formatTokens } from "../../../state/metrics.ts";
import { pasteText } from "../../../format/paste.ts";

export type ModelPickerActions = Pick<
	RpcActions,
	"getModelPicker" | "setModel" | "setThinkingLevel" | "getState" | "getAvailableThinkingLevels" | "getAvailableModels"
>;

export type ModelPickerModalOptions = {
	actions: ModelPickerActions;
	/** Вызывается после успешного `set_model`. */
	onChanged?: (row: ModelPickerRow, thinkingLevel?: ConfiguredThinkingLevel) => void;
	onClose?: () => void;
	onError?: (message: string) => void;
	initialQuery?: string;
	/** Не закрывать пикер после применения модели. */
	keepOpen?: boolean;
	/** Перезапустить RPC после записи models.yml. */
	onModelsChanged?: () => Promise<void> | void;
};

export class ModelPickerModal extends ModalPicker {
	readonly ready: Promise<void>;
	private readonly actions: ModelPickerActions;
	private readonly modalOptions: ModelPickerModalOptions;
	private result: ModelPickerResult = { rows: [], recent: 0, total: 0 };
	private pendingThinking = new Map<string, ConfiguredThinkingLevel>();
	private available = new Map<string, { endpoint?: string; contextWindow?: number }>();
	private loadToken = 0;
	private busy = false;
	private mode: "list" | "add" = "list";
	private addField = 0;
	private addError = "";
	private form = {
		provider: "local",
		id: "qwen3-next-80b",
		url: "http://127.0.0.1:8080/v1",
		apiKey: "",
		context: "128k",
	};

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: ModelPickerModalOptions) {
		super(renderer, theme, {
			title: "Models",
			items: [],
			height: 24,
			footer: "↑/↓ select · Enter use · ←/→ thinking · @role roles · a add · Esc",
			emptyText: "Model catalog is empty",
			split: true,
			preview: previewModel,
			onActivate: (item, activation) => void this.choose(item, activation),
			onCancel: () => options.onClose?.(),
			onKey: (key, picker) => this.customKey(key, picker),
			onQueryChange: (query) => void this.load(query),
		});
		this.actions = options.actions;
		this.modalOptions = options;
		if (options.initialQuery) this.setQuery(options.initialQuery);
		this.ready = this.bootstrap().catch((error: unknown) => this.fail(error));
	}

	private async bootstrap(): Promise<void> {
		try {
			await this.actions.getState();
		} catch {
			// состояние недоступно — просто без индикатора
		}
		try {
			const models = await this.actions.getAvailableModels();
			for (const entry of models.models ?? []) {
				const provider = typeof entry.provider === "string" ? entry.provider : "";
				const id = typeof entry.id === "string" ? entry.id : "";
				if (!provider || !id) continue;
				this.available.set(`${provider}/${id}`, {
					...(typeof entry.baseUrl === "string" && entry.baseUrl ? { endpoint: entry.baseUrl } : {}),
					...(typeof entry.contextWindow === "number" && entry.contextWindow > 0 ? { contextWindow: entry.contextWindow } : {}),
				});
			}
		} catch {
			// каталог недоступен — оставляем то, что дал picker
		}
		if (this.isClosed) return;
		await this.load(this.query);
	}

	/** Перезагрузить строки (серверный fuzzy/`@`-режим). */
	async load(query: string): Promise<void> {
		const token = ++this.loadToken;
		try {
			const result = await this.actions.getModelPicker(query || undefined, 100);
			// Пикер могли закрыть, пока летел запрос: setItems на разрушенном
			// дереве ронял процесс OpenTUI.
			if (token !== this.loadToken || this.isClosed) return;
			this.result = result;
			this.setItems(this.toItems(result), { keepSelection: false });
			this.setFooter("↑/↓ select · Enter use · ←/→ thinking · @role roles · a add · Esc");
		} catch (error) {
			if (token !== this.loadToken || this.isClosed) return;
			this.fail(error);
		}
	}

	private toItems(result: ModelPickerResult): PickerItem[] {
		return result.rows.map((row, index) => {
			const key = modelKey(row);
			const thinking = this.pendingThinking.get(key) ?? row.thinkingLevel;
			const meta = this.available.get(key);
			const payload = meta
				? { ...row, endpoint: row.endpoint ?? meta.endpoint, contextWindow: row.contextWindow ?? meta.contextWindow }
				: row;
			return {
				id: row.role ? `role:${row.role}` : key,
				title: row.role ? `@${row.role}` : modelLabel(row),
				description: row.name && row.name !== row.id ? row.name : undefined,
				badge: row.roles?.map((role) => `@${role.label}`).join(" ") || undefined,
				section: index < result.recent ? "Recent" : undefined,
				current: row.current === true,
				role: row.role,
				thinking: row.thinking,
				thinkingLevel: thinking,
				overContext: row.overContext,
				payload,
			};
		});
	}

	private customKey(key: KeyEvent, picker: ModalPicker): boolean {
		if (this.mode === "add") return this.handleAddKey(key);
		if (this.busy) return true;
		if (key.name === "a" && !key.ctrl && !key.meta && !key.option) {
			this.mode = "add";
			this.addField = 0;
			this.addError = "";
			this.render();
			return true;
		}
		if (key.name !== "left" && key.name !== "right") return false;
		const item = picker.selectedItem;
		if (!item) return true;
		const row = item.payload as ModelPickerRow | undefined;
		if (!row) return true;
		const steps = item.thinking ?? row.thinking;
		if (!steps || steps.length === 0) {
			this.setFooter("This model has no thinking levels");
			return true;
		}
		const current = this.pendingThinking.get(modelKey(row)) ?? item.thinkingLevel ?? steps[0]!;
		const index = Math.max(0, steps.indexOf(current));
		const next = steps[(index + (key.name === "right" ? 1 : -1) + steps.length) % steps.length]!;
		this.pendingThinking.set(modelKey(row), next);
		item.thinkingLevel = next;
		this.setItems(this.itemsValue, { keepSelection: true });
		this.setFooter(`thinking → ${next}${item.current ? " (applying…)" : " (applies with model)"}`);
		if (item.current) {
			void this.actions
				.setThinkingLevel(next)
				.then(() => {
					if (!this.isClosed) this.modalOptions.onChanged?.(row, next);
				})
				.catch((error: unknown) => this.fail(error));
		}
		return true;
	}

	protected render(): void {
		if (this.isClosed) return;
		if (this.mode === "add") {
			this.renderAdd();
			return;
		}
		super.render();
	}

	private addPath(): string {
		const agent = process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME ?? ".", ".omp", "agent");
		return join(agent, "models.yml");
	}

	private contextWindow(): number {
		const raw = this.form.context.trim().toLowerCase();
		const match = /^(\d+(?:\.\d+)?)([km])?$/.exec(raw);
		if (!match) return 128_000;
		const value = Number(match[1]);
		const unit = match[2];
		if (!Number.isFinite(value) || value <= 0) return 128_000;
		if (unit === "k") return Math.round(value * 1000);
		if (unit === "m") return Math.round(value * 1_000_000);
		return Math.round(value);
	}

	private yamlPreview(): string {
		return [
			"providers:",
			`  ${this.form.provider || "custom"}:`,
			`    baseUrl: ${this.form.url || "http://127.0.0.1:8080/v1"}`,
			"    models:",
			`      - id: ${this.form.id || "custom-model"}`,
			`        contextWindow: ${this.form.context || "128k"}`,
		].join("\n");
	}

	private renderAdd(): void {
		const labels = ["Provider", "Model ID", "Base URL", "API key / env", "Context"];
		const values = [this.form.provider, this.form.id, this.form.url, this.form.apiKey, this.form.context];
		const width = Math.max(8, this.innerWidth);
		const rows: RowView[] = [];
		// Одна строка на поле: 5 полей + Save должны помещаться в body даже
		// на 80x24 (шторка не выше 48% экрана).
		labels.forEach((label, index) => {
			const active = index === this.addField;
			rows.push({
				parts: [
					{ text: active ? "▸ " : "  ", fg: this.theme.accent, bold: active },
					{ text: label.padEnd(14), fg: active ? this.theme.fg : this.theme.muted, bold: active },
					{ text: values[index] ?? "", fg: this.theme.fg, bold: active },
					...(active ? [{ text: "▏", fg: this.theme.accent }] : []),
				],
				flat: true,
			});
		});
		rows.push({ parts: [{ text: "─".repeat(width), fg: this.theme.rule }], flat: true });
		rows.push({
			parts: [
				{ text: "Save Model", fg: this.theme.accent, bold: true },
				{ text: "   Enter on last field", fg: this.theme.dim },
			],
			flat: true,
		});
		this.setTitle("Add Model (models.yml)", "save & restart RPC");
		this.setFooter(this.addError ? `Error: ${this.addError}` : "Enter next/save · Esc back");
		this.setFooterRight(this.addPath());
		this.setRows(rows);
		this.setSplit(true);
		const totalWidth = typeof this.root.width === "number" ? this.root.width : this.renderer.width;
		const previewWidth = Math.max(12, Math.floor(totalWidth * 0.44) - 5);
		const preview: RowView[] = [{ parts: [{ text: "models.yml", fg: this.theme.accent, bold: true }], flat: true }];
		for (const raw of this.yamlPreview().split("\n")) {
			for (const line of wrapText(raw, previewWidth)) {
				preview.push({ parts: [{ text: line, fg: this.theme.muted }], flat: true });
			}
		}
		this.setPreviewRows(preview);
		this.setBodyHeight(Math.max(1, Math.min(this.maxBodyHeight, Math.max(rows.length, preview.length))));
	}

	/** В режиме добавления вставка идёт в активное поле формы, не в фильтр. */
	handlePaste(event: PasteEvent): boolean {
		if (this.isClosed) return false;
		if (this.mode !== "add") return super.handlePaste(event);
		const text = pasteText(event.bytes);
		if (!text) return true;
		const keys = ["provider", "id", "url", "apiKey", "context"] as const;
		this.form[keys[this.addField]!] += text;
		this.render();
		return true;
	}

	private handleAddKey(key: KeyEvent): boolean {
		if (key.name === "escape") {
			this.mode = "list";
			this.setFooter("↑/↓ select · Enter use · ←/→ thinking · @role roles · a add · Esc");
			this.render();
			return true;
		}
		const keys = ["provider", "id", "url", "apiKey", "context"] as const;
		const field = keys[this.addField]!;
		if (key.name === "up") {
			this.addField = Math.max(0, this.addField - 1);
			this.render();
			return true;
		}
		if (key.name === "down" || key.name === "tab") {
			this.addField = Math.min(keys.length - 1, this.addField + 1);
			this.render();
			return true;
		}
		if (key.name === "backspace") {
			this.form[field] = this.form[field].slice(0, -1);
			this.render();
			return true;
		}
		if (key.name === "return" || key.name === "enter") {
			if (this.addField < keys.length - 1) {
				this.addField += 1;
				this.render();
			} else {
				this.saveModel();
			}
			return true;
		}
		if (key.ctrl || key.meta || key.option) return true;
		if (typeof key.sequence === "string" && key.sequence.length === 1 && key.sequence >= " ") {
			this.form[field] += key.sequence;
			this.render();
			return true;
		}
		return true;
	}

	private saveModel(): void {
		const provider = this.form.provider.trim();
		const id = this.form.id.trim();
		const url = this.form.url.trim();
		const apiKey = this.form.apiKey.trim();
		const contextRaw = this.form.context.trim();
		const context = contextRaw ? this.contextWindow() : undefined;
		const path = this.addPath();
		try {
			// Единая запись models.yml: merge в providers:, api/apiKey для нового
			// провайдера, без второго корневого providers: (см. ModelConfigStore).
			new ModelConfigStore(path).add({
				provider,
				id,
				...(url ? { baseUrl: url } : {}),
				...(apiKey ? { apiKey } : {}),
				...(context !== undefined ? { contextWindow: context } : {}),
			});
			const row: ModelPickerRow = {
				provider,
				id,
				name: id,
				thinking: ["off", "low", "medium", "high"],
				...(context !== undefined ? { contextWindow: context } : {}),
				source: path,
				...(url ? { endpoint: url } : {}),
			};
			this.result = { ...this.result, rows: [...this.result.rows, row], total: this.result.total + 1 };
			this.setItems(this.toItems(this.result), { keepSelection: false });
			this.mode = "list";
			this.addError = "";
			this.setTitle("Models", "omp catalog");
			this.setFooterRight("Alt+P");
			this.setFooter(`Added ${provider}/${id} to models.yml`);
			this.render();
			void Promise.resolve(this.modalOptions.onModelsChanged?.())
				.then(() => {
					if (!this.isClosed) this.setFooter(`Added ${provider}/${id} · RPC restarted`);
				})
				.catch((error: unknown) => {
					if (!this.isClosed) this.setFooter(`Added ${provider}/${id} · restart failed: ${error instanceof Error ? error.message : String(error)}`);
				});
		} catch (error) {
			this.addError = error instanceof Error ? error.message : String(error);
			this.render();
		}
	}

	private async choose(item: PickerItem, activation: "keyboard" | "mouse"): Promise<void> {
		if (this.busy) return;
		const row = item.payload as ModelPickerRow | undefined;
		if (!row) return;
		this.busy = true;
		this.setFooter(`applying ${row.role ? `@${row.role}` : `${row.provider}/${row.id}`}…`);
		try {
			const thinking = this.pendingThinking.get(modelKey(row)) ?? item.thinkingLevel ?? row.thinkingLevel;
			await this.actions.setModel(row.provider, row.id, thinking, row.role);
			if (this.isClosed) return;
			this.markCurrent(row, thinking);
			this.modalOptions.onChanged?.(row, thinking);
			if (this.modalOptions.keepOpen) {
				this.busy = false;
				this.setFooter(`Applied ${row.provider}/${row.id}`);
				return;
			}
			this.dismiss();
			this.modalOptions.onClose?.();
		} catch (error) {
			this.busy = false;
			this.fail(error);
			if (activation === "mouse") this.setFooter("failed to apply model");
		}
	}

	private markCurrent(row: ModelPickerRow, thinking: ConfiguredThinkingLevel | undefined): void {
		this.result = {
			...this.result,
			rows: this.result.rows.map((entry) => {
				const same =
					entry.provider === row.provider && entry.id === row.id && (entry.role ?? "") === (row.role ?? "");
				return { ...entry, current: same, ...(same && thinking ? { thinkingLevel: thinking } : {}) };
			}),
		};
		this.setItems(this.toItems(this.result), { keepSelection: true });
	}

	private fail(error: unknown): void {
		if (this.isClosed) return;
		const message = error instanceof Error ? error.message : String(error);
		this.setFooter(`Error: ${message}`);
		this.modalOptions.onError?.(message);
	}

	/** Для тестов/интеграции: текущая выбранная строка. */
	get currentRow(): ModelPickerRow | undefined {
		return this.selectedItem?.payload as ModelPickerRow | undefined;
	}

	protected rowParts(item: PickerItem, selected: boolean): Part[] {
		const parts = super.rowParts(item, selected);
		if (item.current) parts.push({ text: "  current", fg: this.theme.success });
		return parts;
	}
}

function modelLabel(row: ModelPickerRow): string {
	return row.id.includes("/") ? row.id : `${row.provider}/${row.id}`;
}

function previewModel(item: PickerItem): PreviewData | undefined {
	const row = item.payload as ModelPickerRow | undefined;
	if (!row) return undefined;
	const thinking = row.thinking ?? item.thinking ?? [];
	return {
		title: row.role ? `@${row.role}` : modelLabel(row),
		lines: [
			{ key: "Source", value: row.source ?? "—" },
			{ key: "Endpoint", value: row.endpoint ?? row.provider },
			{ key: "Context", value: row.contextWindow && row.contextWindow > 0 ? formatTokens(row.contextWindow) : "—" },
			{ key: "Thinking", value: thinking.length > 0 ? thinking.join(", ") : "—" },
		],
	};
}

function modelKey(row: ModelPickerRow): string {
	return `${row.provider}/${row.id}`;
}
