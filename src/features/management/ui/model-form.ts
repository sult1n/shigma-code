/**
 * Compact add-model form over `/models`: provider, id, base URL, key/env,
 * context window and reasoning. Writes through ModelConfigStore.
 */
import type { CliRenderer, KeyEvent, PasteEvent } from "@opentui/core";
import type { AddModelInput } from "../services/model-config.ts";
import type { ThemeTokens } from "../types.ts";
import { ModalFrame, type RowView } from "./frame.ts";
import { pasteText } from "../../../format/paste.ts";
import { LineInput } from "../../../format/line-input.ts";
import { shortcutKeyName } from "../../../format/keyboard.ts";

export type ModelFormOptions = {
	initialProvider?: string;
	onSave: (input: AddModelInput) => Promise<string>;
	onDone: (status: string) => void;
	onCancel: () => void;
};

type TextField = "provider" | "id" | "baseUrl" | "apiKey" | "contextWindow";
type Field = TextField | "reasoning";

const FIELDS: ReadonlyArray<{ key: Field; label: string; hint: string }> = [
	{ key: "provider", label: "Provider", hint: "existing or new" },
	{ key: "id", label: "Model ID", hint: "sent to the API" },
	{ key: "baseUrl", label: "Base URL", hint: "new provider only" },
	{ key: "apiKey", label: "API key / env", hint: "literal, NAME, or !command" },
	{ key: "contextWindow", label: "Context window", hint: "tokens" },
	{ key: "reasoning", label: "Reasoning", hint: "space toggles" },
];

export class ModelFormModal extends ModalFrame {
	private readonly formOptions: ModelFormOptions;
	private readonly inputs: Record<TextField, LineInput> = {
		provider: new LineInput(),
		id: new LineInput(),
		baseUrl: new LineInput(),
		apiKey: new LineInput(),
		contextWindow: new LineInput("128000"),
	};
	private reasoning = true;
	private active = 0;
	private busy = false;
	private closed = false;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: ModelFormOptions) {
		super(renderer, theme, {
			title: "Add model",
			subtitle: "models.yml",
			width: 72,
			height: 14,
			footer: "Tab/↑↓ field · Space toggle · Enter save · Esc cancel",
		});
		this.formOptions = options;
		this.inputs.provider.setValue(options.initialProvider ?? "", "end");
		this.render();
	}

	get isClosed(): boolean {
		return this.closed;
	}

	handleKey(key: KeyEvent): boolean {
		if (this.closed) return false;
		if (this.busy) return true;
		const name = shortcutKeyName(key.name);
		if (name === "escape") {
			this.cancel();
			return true;
		}
		if (name === "return" || name === "enter") {
			void this.submit();
			return true;
		}
		if (name === "tab") {
			this.active = (this.active + (key.shift ? FIELDS.length - 1 : 1)) % FIELDS.length;
			this.render();
			return true;
		}
		if (name === "up" || name === "down") {
			this.active = (this.active + (name === "down" ? 1 : FIELDS.length - 1)) % FIELDS.length;
			this.render();
			return true;
		}
		const field = FIELDS[this.active]!.key;
		if (field === "reasoning") {
			if (name === "space" || key.sequence === " ") {
				this.reasoning = !this.reasoning;
				this.render();
				return true;
			}
			if (key.ctrl || key.meta || key.option) return false;
			if (name === "backspace" || name === "delete" || name === "left" || name === "right" || name === "home" || name === "end") {
				return true;
			}
			if (typeof key.sequence === "string" && key.sequence >= " ") return true;
			return false;
		}
		if (this.inputs[field].handleKey(key)) {
			this.render();
			return true;
		}
		return false;
	}

	handlePaste(event: PasteEvent): boolean {
		if (this.closed) return false;
		if (this.busy) return true;
		const field = FIELDS[this.active]!.key;
		if (field === "reasoning") return true;
		const text = pasteText(event.bytes);
		if (!text) return true;
		this.inputs[field].insert(text);
		this.render();
		return true;
	}

	private input(): AddModelInput {
		const contextWindow = this.inputs.contextWindow.value.trim();
		return {
			provider: this.inputs.provider.value.trim(),
			id: this.inputs.id.value.trim(),
			baseUrl: this.inputs.baseUrl.value.trim() || undefined,
			apiKey: this.inputs.apiKey.value.trim() || undefined,
			contextWindow: contextWindow ? Number(contextWindow) : undefined,
			reasoning: this.reasoning,
		};
	}

	private async submit(): Promise<void> {
		this.busy = true;
		this.setFooter("Saving…");
		try {
			const status = await this.formOptions.onSave(this.input());
			this.closed = true;
			this.destroy();
			this.formOptions.onDone(status);
		} catch (error) {
			this.busy = false;
			this.setFooter(`Error: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private cancel(): void {
		if (this.closed) return;
		this.closed = true;
		this.destroy();
		this.formOptions.onCancel();
	}

	protected requestClose(): void {
		this.cancel();
	}

	protected render(): void {
		const rows: RowView[] = [];
		FIELDS.forEach((field, index) => {
			const selected = index === this.active;
			const textInput = field.key === "reasoning" ? undefined : this.inputs[field.key];
			const value = textInput ? textInput.value : this.reasoning ? "true" : "false";
			const parts: RowView["parts"] = [
				{ text: selected ? "▸ " : "  ", fg: this.theme.accent, bold: selected },
				{ text: field.label.padEnd(15), fg: selected ? this.theme.fg : this.theme.muted, bold: selected },
			];
			if (selected && textInput) {
				const { before, after } = textInput.split();
				parts.push(
					{ text: before, fg: this.theme.fg },
					{ text: "▏", fg: this.theme.accent },
					{ text: after, fg: this.theme.fg },
				);
			} else {
				parts.push({ text: value, fg: this.theme.fg });
				if (selected) parts.push({ text: "▏", fg: this.theme.accent });
			}
			parts.push({ text: `  ${field.hint}`, fg: this.theme.dim });
			rows.push({ parts, selected });
		});
		rows.push({ parts: [{ text: " ", fg: this.theme.dim }], flat: true });
		rows.push({
			parts: [{ text: "New provider needs URL + key; existing reuses settings.", fg: this.theme.dim }],
			flat: true,
		});
		this.setRows(rows);
	}
}
