/**
 * `extension_ui_request`: select, confirm, input, editor, ask, form, presentation.
 * Все диалоги живут в общей нижней шторке; `ask`/`form` — в AskSheet.
 */
import type { CliRenderer, KeyEvent, PasteEvent } from "@opentui/core";
import type { ExtensionUiRequest, ExtensionUiResponse, PickerItem, ThemeTokens } from "../types.ts";
import { buildUiResponse, presentationText, type UiDialogResult } from "../services/extension-ui.ts";
import { AskSheet } from "./ask-sheet.ts";
import { InputModal } from "./input-modal.ts";
import { ModalPicker } from "./modal-picker.ts";
import { shortcutKeyName } from "../../../format/keyboard.ts";


export type ExtensionDialogOptions = {
	request: ExtensionUiRequest;
	onRespond: (response: ExtensionUiResponse) => void;
	onClose?: () => void;
	onNotice?: (message: string) => void;
	/** `set_editor_text` и прочие presentation-запросы. */
	onEditorText?: (text: string) => void;
	/** Заметки `n` из `ask` — для ленты (в RPC-ответе их нет). */
	onNotes?: (notes: Record<string, string>) => void;
};

export class ExtensionDialogModal {
	readonly request: ExtensionUiRequest;
	private readonly options: ExtensionDialogOptions;
	private picker?: ModalPicker;
	private input?: InputModal;
	private askSheet?: AskSheet;
	private responded = false;
	private closed = false;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: ExtensionDialogOptions) {
		this.request = options.request;
		this.options = options;
		const request = options.request;

		if (request.method === "ask" || request.method === "form") {
			this.askSheet = new AskSheet(renderer, theme, {
				request,
				mode: request.method === "ask" ? "ask" : "form",
				onAnswers: (answers) => this.respond({ kind: "answers", answers }),
				onData: (data) => this.respond({ kind: "data", data }),
				onCancel: () => this.respond({ kind: "cancelled" }),
				onNotes: (notes) => this.options.onNotes?.(notes),
			});
			return;
		}

		if (!["select", "confirm", "input", "editor"].includes(request.method)) {
			// presentation: notify/setStatus/... ответа не требуют.
			this.options.onNotice?.(presentationText(request));
			if (request.method === "set_editor_text" && typeof request.text === "string") {
				this.options.onEditorText?.(request.text);
			}
			this.closed = true;
			return;
		}

		if (request.method === "input" || request.method === "editor") {
			this.input = new InputModal(renderer, theme, {
				title: request.title,
				subtitle: request.method === "editor" ? "editor" : "input",
				initial: typeof request.value === "string" ? request.value : "",
				placeholder: typeof request.placeholder === "string" ? request.placeholder : undefined,
				secret: request.secret === true,
				multiline: request.method === "editor",
				onSubmit: (value) => this.respond({ kind: "value", value }),
				onCancel: () => this.respond({ kind: "cancelled" }),
			});
			return;
		}

		if (request.method === "confirm") {
			const items: PickerItem[] = [
				{ id: "yes", title: "Yes", description: "confirm" },
				{ id: "no", title: "No", description: "cancel" },
			];
			this.picker = new ModalPicker(renderer, theme, {
				title: request.title || "Confirm",
				subtitle: "extension · confirm",
				banner: request.message || request.title,
				items,
				height: 10,
				initialIndex: 1,
				footer: "↑/↓ select · Enter confirm · y/n · Esc cancel",
				onActivate: (item) => this.respond({ kind: "confirmed", confirmed: item.id === "yes" }),
				onCancel: () => this.respond({ kind: "cancelled" }),
				onKey: (key) => {
					const name = shortcutKeyName(key.name);
					const sequence = (key.sequence ?? "").toLowerCase();
					if (name === "y" || sequence === "y") {
						this.respond({ kind: "confirmed", confirmed: true });
						return true;
					}
					if (name === "n" || sequence === "n") {
						this.respond({ kind: "confirmed", confirmed: false });
						return true;
					}
					return false;
				},
			});
			return;
		}

		// select (в том числе checkbox-список и plan approval)
		const optionsList = request.options ?? [];
		const checked = new Set(request.checkedIndices ?? []);
		const isCheckbox = request.selectionMarker === "checkbox";
		const isApproval = request.approval === true;
		const markable = request.markableCount ?? optionsList.length;
		const rowItems: PickerItem[] = optionsList.map((option, index) => ({
			id: `option:${index}`,
			title: option,
			description: request.optionDetails?.[index]?.description,
			current: isCheckbox ? checked.has(index) : undefined,
			payload: index,
		}));
		// В approval-select omp кладёт многострочный preview плана в title;
		// заголовок ModalPicker однострочный, поэтому preview уходит в split-панель.
		const rawTitle = request.message || request.title;
		const titleLines = rawTitle.split(/\r?\n/);
		const approvalHeadline = isApproval ? (titleLines[0] ?? rawTitle).trim() : rawTitle;
		const approvalPreview = isApproval
			? titleLines
					.slice(1)
					.map((line) => line.trimEnd())
					.join("\n")
					.trim()
			: "";
		this.picker = new ModalPicker(renderer, theme, {
			title: approvalHeadline,
			subtitle: isApproval
				? "extension · plan approval"
				: `extension · select${isCheckbox ? " (checkbox)" : ""}`,
			items: rowItems,
			height: Math.min(26, Math.max(10, optionsList.length + 6)),
			initialIndex: request.initialIndex ?? 0,
			...(isApproval && approvalPreview
				? {
						split: true,
						preview: () => ({
							title: request.planFilePath ? `Plan · ${request.planFilePath}` : "Plan preview",
							lines: approvalPreview.split("\n").map((line) => ({ value: line || " " })),
						}),
					}
				: {}),
			footer: isCheckbox
				? "↑/↓ select · Space toggle · Enter submit · Esc cancel"
				: isApproval
					? "↑/↓ select · Enter confirm/refine · Esc cancel"
					: "↑/↓ select · Enter choose · Esc cancel",
			onActivate: (item) => this.selectOption(item, isCheckbox, checked, markable),
			onCancel: () => this.respond({ kind: "cancelled" }),
			onKey: (key, picker) => {
				if (key.name === "space" || key.sequence === " ") {
					if (isCheckbox && picker.query === "") {
						const index = picker.selectedIndex;
						if (index < markable) {
							if (checked.has(index)) checked.delete(index);
							else checked.add(index);
							picker.setItems(this.checkboxItems(optionsList, checked, request), { keepSelection: true });
						}
						return true;
					}
				}
				return false;
			},
		});
		if (isCheckbox) this.picker.setItems(this.checkboxItems(optionsList, checked, request), { keepSelection: false });
	}

	get isOpen(): boolean {
		return !this.closed && !this.responded && (this.askSheet ? this.askSheet.isOpen : true);
	}

	setTheme(theme: ThemeTokens): void {
		this.picker?.setTheme(theme);
		this.input?.setTheme(theme);
		this.askSheet?.setTheme(theme);
	}

	handleKey(key: KeyEvent): boolean {
		if (this.closed) return false;
		if (this.askSheet) return this.askSheet.handleKey(key);
		if (this.input) return this.input.handleKey(key);
		if (this.picker) return this.picker.handleKey(key);
		return false;
	}

	handlePaste(event: PasteEvent): boolean {
		if (this.closed) return false;
		if (this.askSheet) return this.askSheet.handlePaste(event);
		if (this.input) return this.input.handlePaste(event);
		if (this.picker) return this.picker.handlePaste(event);
		return false;
	}

	destroy(): void {
		this.closed = true;
		this.askSheet?.destroy();
		this.picker?.dismiss();
		this.input?.cancel();
	}

	private checkboxItems(
		optionsList: readonly string[],
		checked: ReadonlySet<number>,
		request: ExtensionUiRequest,
	): PickerItem[] {
		const markable = request.markableCount ?? optionsList.length;
		return optionsList.map((option, index) => ({
			id: `option:${index}`,
			title: `${index < markable ? (checked.has(index) ? "[x] " : "[ ] ") : "    "}${option}`,
			description: request.optionDetails?.[index]?.description,
			current: checked.has(index),
			payload: index,
		}));
	}

	private selectOption(item: PickerItem, isCheckbox: boolean, checked: Set<number>, markable: number): void {
		const index = item.payload as number;
		if (isCheckbox && index < markable) {
			if (!checked.has(index)) checked.add(index);
			// Повторный Enter по отмеченному пункту отправляет набор.
		}
		const selection = isCheckbox ? [...checked].sort((a, b) => a - b) : [index];
		// Select-ответ — одна строка; для checkbox отправляем выбранные labels через запятую.
		const labels = selection
			.map((selectedIndex) => this.request.options?.[selectedIndex])
			.filter((value): value is string => typeof value === "string");
		this.respond({ kind: "value", value: labels.length > 0 ? labels.join(", ") : item.title });
	}

	private respond(result: UiDialogResult): void {
		if (this.responded || this.closed) return;
		this.responded = true;
		this.closed = true;
		this.picker?.dismiss();
		if (this.input) {
			// InputModal сам себя закрывает перед onSubmit; destroy не нужен.
			this.input = undefined;
		}
		const response = buildUiResponse(this.request, result);
		if (response) this.options.onRespond(response);
		this.options.onClose?.();
	}
}
