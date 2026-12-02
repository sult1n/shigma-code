/** Компактный `/theme`: список тем без split-preview, со свотчем в строке. */
import type { CliRenderer } from "@opentui/core";
import type { PickerItem, ThemeTokens } from "../types.ts";
import { ModalPicker } from "./modal-picker.ts";
import type { Part } from "./styled.ts";

export type ThemeChoice = {
	id: string;
	name: string;
	accent: string;
	success?: string;
	inlineCode?: string;
};

export type ThemePickerOptions = {
	themes: readonly ThemeChoice[];
	current?: string;
	onSelect(theme: ThemeChoice): void;
	onClose?(): void;
};

export class ThemePickerModal extends ModalPicker {
	private readonly themeOptions: ThemePickerOptions;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: ThemePickerOptions) {
		super(renderer, theme, {
			title: "Themes",
			subtitle: `${options.themes.length}`,
			items: options.themes.map((choice) => ({
				id: choice.id,
				title: choice.name,
				description: choice.id,
				current: choice.id === options.current,
				badge: choice.id === options.current ? "current" : undefined,
				payload: choice,
			})),
			height: 18,
			maxVisible: 10,
			footer: "↑/↓ select · Enter apply · Esc close",
			footerRight: "/theme",
			emptyText: "No themes available",
			onActivate: (item) => {
				const choice = item.payload as ThemeChoice | undefined;
				if (!choice) return;
				this.themeOptions.onSelect(choice);
				this.dismiss();
				this.themeOptions.onClose?.();
			},
			onCancel: () => options.onClose?.(),
		});
		this.themeOptions = options;
	}

	protected rowParts(item: PickerItem, selected: boolean): Part[] {
		const choice = item.payload as ThemeChoice | undefined;
		const t = this.theme;
		const parts: Part[] = [
			{ text: selected ? "▸ " : "  ", fg: t.accent, bold: selected },
			{ text: "● ", fg: choice?.accent ?? t.accent },
			{ text: item.title, fg: t.fg, bold: selected || item.current },
			{ text: `  ${item.description ?? ""}`, fg: t.muted },
		];
		if (item.current) parts.push({ text: "  current", fg: t.success });
		return parts;
	}
}
