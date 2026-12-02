/**
 * `extension_ui_request`: select, confirm, input, editor, notify.
 * `ask`/`form` по контракту RPC отменяются (нет HTML-рендера), иначе omp виснет.
 */
import type { CliRenderer, KeyEvent } from "@opentui/core";
import type { ExtensionUiRequest, ExtensionUiResponse, PickerItem, ThemeTokens } from "../types.ts";
import { buildUiResponse, mustCancelUnsupported, presentationText, type UiDialogResult } from "../services/extension-ui.ts";
import { InputModal } from "./input-modal.ts";
import { ModalPicker } from "./modal-picker.ts";
import type { Part } from "./styled.ts";

export type ExtensionDialogOptions = {
	request: ExtensionUiRequest;
	onRespond: (response: ExtensionUiResponse) => void;
	onClose?: () => void;
	onNotice?: (message: string) => void;
	/** `set_editor_text` и прочие presentation-запросы. */
	onEditorText?: (text: string) => void;
};

export class ExtensionDialogModal {
	readonly request: ExtensionUiRequest;
	private readonly options: ExtensionDialogOptions;
	private picker?: ModalPicker;
	private input?: InputModal;
	private responded = false;
	private closed = false;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: ExtensionDialogOptions) {
		this.request = options.request;
		this.options = options;
		const request = options.request;

		if (mustCancelUnsupported(request)) {
			// Нет renderer'а HTML-форм — отменяем сразу.
			this.respond({ kind: "cancelled" });
			return;
		}

		if (!["select", "confirm", "input", "editor", "notify"].includes(request.method)) {
			// presentation: notify/setStatus/... ответа не требуют.
			this.options.onNotice?.(presentationText(request));
			if (request.method === "set_editor_text" && typeof request.text === "string") {
				this.options.onEditorText?.(request.text);
			}
			this.closed = true;
			this.options.onClose?.();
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
				{ id: "yes", title: "Да", description: "подтвердить" },
				{ id: "no", title: "Нет", description: "отменить" },
			];
			this.picker = new ModalPicker(renderer, theme, {
				title: request.message || request.title,
				subtitle: "extension · confirm",
				items,
				height: 10,
				initialIndex: 1,
				footer: "↑/↓ — выбор · Enter — подтвердить · y/n · Esc — отмена",
				onActivate: (item) => this.respond({ kind: "confirmed", confirmed: item.id === "yes" }),
				onCancel: () => this.respond({ kind: "cancelled" }),
				onKey: (key) => {
					if (key.name === "y") {
						this.respond({ kind: "confirmed", confirmed: true });
						return true;
					}
					if (key.name === "n") {
						this.respond({ kind: "confirmed", confirmed: false });
						return true;
					}
					return false;
				},
			});
			return;
		}

		// select (в том числе checkbox-список)
		const optionsList = request.options ?? [];
		const checked = new Set(request.checkedIndices ?? []);
		const isCheckbox = request.selectionMarker === "checkbox";
		const markable = request.markableCount ?? optionsList.length;
		const rowItems: PickerItem[] = optionsList.map((option, index) => ({
			id: `option:${index}`,
			title: option,
			description: request.optionDetails?.[index]?.description,
			current: isCheckbox ? checked.has(index) : undefined,
			payload: index,
		}));
		this.picker = new ModalPicker(renderer, theme, {
			title: request.message || request.title,
			subtitle: `extension · select${isCheckbox ? " (checkbox)" : ""}`,
			items: rowItems,
			height: Math.min(26, Math.max(10, optionsList.length + 6)),
			initialIndex: request.initialIndex ?? 0,
			footer: isCheckbox
				? "↑/↓ — выбор · Space — отметить · Enter — отправить · Esc — отмена"
				: "↑/↓ — выбор · Enter — выбрать · Esc — отмена",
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
		return !this.closed && !this.responded;
	}

	handleKey(key: KeyEvent): boolean {
		if (this.closed) return false;
		if (this.input) return this.input.handleKey(key);
		if (this.picker) return this.picker.handleKey(key);
		return false;
	}

	destroy(): void {
		this.closed = true;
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
		// Для checkbox отдаём первый выбранный label; extension UI select — одиночное значение.
		const label = this.request.options?.[selection[0] ?? index] ?? item.title;
		this.respond({ kind: "value", value: label });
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
