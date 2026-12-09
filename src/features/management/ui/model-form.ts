/**
 * Compact add-model form over `/models`: provider, id, base URL, key/env,
 * context window and reasoning. Writes through ModelConfigStore.
 */
import type { CliRenderer, KeyEvent, PasteEvent } from "@opentui/core";
import type { AddModelInput } from "../services/model-config.ts";
import type { ThemeTokens } from "../types.ts";
import { ModalFrame, type RowView } from "./frame.ts";
import { pasteText } from "../../../format/paste.ts";

export type ModelFormOptions = {
	initialProvider?: string;
	onSave: (input: AddModelInput) => Promise<string>;
	onDone: (status: string) => void;
	onCancel: () => void;
};

type Field = "provider" | "id" | "baseUrl" | "apiKey" | "contextWindow" | "reasoning";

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
	private readonly values: Record<Field, string> = {
		provider: "",
		id: "",
		baseUrl: "",
		apiKey: "",
		contextWindow: "128000",
		reasoning: "true",
	};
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
		this.values.provider = options.initialProvider ?? "";
		this.render();
	}

	get isClosed(): boolean {
		return this.closed;
	}

	handleKey(key: KeyEvent): boolean {
		if (this.closed) return false;
		if (this.busy) return true;
		if (key.name === "escape") {
			this.cancel();
			return true;
		}
		if (key.name === "return" || key.name === "enter") {
			void this.submit();
			return true;
		}
		if (key.name === "tab") {
			this.active = (this.active + (key.shift ? FIELDS.length - 1 : 1)) % FIELDS.length;
			this.render();
			return true;
		}
		if (key.name === "up" || key.name === "down") {
			this.active = (this.active + (key.name === "down" ? 1 : FIELDS.length - 1)) % FIELDS.length;
			this.render();
			return true;
		}
		const field = FIELDS[this.active]!.key;
		if (field === "reasoning" && (key.name === "space" || key.sequence === " ")) {
			this.values.reasoning = this.values.reasoning === "true" ? "false" : "true";
			this.render();
			return true;
		}
		if (key.name === "backspace") {
			this.values[field] = this.values[field].slice(0, -1);
			this.render();
			return true;
		}
		if (key.ctrl || key.meta || key.option) return false;
		if (typeof key.sequence === "string" && key.sequence.length === 1 && key.sequence >= " ") {
			this.values[field] += key.sequence;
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
		this.values[field] += text;
		this.render();
		return true;
	}

	private input(): AddModelInput {
		const contextWindow = this.values.contextWindow.trim();
		return {
			provider: this.values.provider.trim(),
			id: this.values.id.trim(),
			baseUrl: this.values.baseUrl.trim() || undefined,
			apiKey: this.values.apiKey.trim() || undefined,
			contextWindow: contextWindow ? Number(contextWindow) : undefined,
			reasoning: this.values.reasoning === "true",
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
			const value = this.values[field.key];
			rows.push({
				parts: [
					{ text: selected ? "▸ " : "  ", fg: this.theme.accent, bold: selected },
					{ text: field.label.padEnd(15), fg: selected ? this.theme.fg : this.theme.muted, bold: selected },
					{ text: value, fg: this.theme.fg },
					...(selected ? [{ text: "▏", fg: this.theme.accent }] : []),
					{ text: `  ${field.hint}`, fg: this.theme.dim },
				],
				selected,
			});
		});
		rows.push({ parts: [{ text: " ", fg: this.theme.dim }], flat: true });
		rows.push({
			parts: [{ text: "New provider needs URL + key; existing reuses settings.", fg: this.theme.dim }],
			flat: true,
		});
		this.setRows(rows);
	}
}
