/**
 * `/settings`: тема, auto-compaction/auto-retry, thinking, шапка и тулзы.
 */
import type { CliRenderer, KeyEvent } from "@opentui/core";
import type { PickerItem, ThemeTokens } from "../types.ts";
import type { RpcActions } from "../services/rpc-actions.ts";
import {
	SETTING_ROWS,
	SettingsStore,
	cycleTheme,
	type ManagementSettings,
	type SettingsChange,
} from "../services/settings-store.ts";
import { formatAnimationSpeed, nextAnimationSpeed } from "../../../ui/animation.ts";
import {
	cycleTerminalTitlePreset,
	formatTerminalTitleSpeed,
	nextTerminalTitleSpeed,
	terminalTitlePresetLabel,
} from "../../../terminal/title.ts";
import {
	nextToolDisplayVariant,
	toolDisplayVariantLabel,
} from "../../../format/tool-display.ts";
import { ModalPicker } from "./modal-picker.ts";
import type { Part } from "./styled.ts";

export type SettingsModalActions = Pick<RpcActions, "setAutoCompaction" | "setAutoRetry">;

export type SettingsModalOptions = {
	store: SettingsStore;
	themes: readonly string[];
	actions?: SettingsModalActions;
	onTheme?: (theme: string) => void;
	onSettings?: (settings: ManagementSettings, changed: SettingsChange) => void;
	onNotice?: (message: string) => void;
	onClose?: () => void;
};

export class SettingsModal extends ModalPicker {
	private readonly modalOptions: SettingsModalOptions;
	private readonly store: SettingsStore;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: SettingsModalOptions) {
		super(renderer, theme, {
			title: "Settings",
			items: [],
			height: 16,
			footer: "↑/↓ select · Enter/Space toggle · ←/→ change · Esc close",
			onActivate: (item) => void this.apply(item, 1),
			onCancel: () => options.onClose?.(),
			onKey: (key, picker) => this.customKey(key, picker),
		});
		this.modalOptions = options;
		this.store = options.store;
		this.setItems(itemsFor(this.store.current), { keepSelection: false });
	}

	private customKey(key: KeyEvent, picker: ModalPicker): boolean {
		if (key.ctrl || key.meta || key.option) return false;
		if (key.name === "left" || key.name === "right") {
			const item = picker.selectedItem;
			const row = SETTING_ROWS.find((setting) => setting.key === item?.id);
			if (
				row?.kind === "theme" ||
				row?.kind === "speed" ||
				row?.kind === "titlePreset" ||
				row?.kind === "titleSpeed" ||
				row?.kind === "toolDisplay"
			) {
				void this.apply(item, key.name === "right" ? 1 : -1);
			}
			return true;
		}
		if ((key.name === "space" || key.sequence === " ") && picker.query === "") {
			void this.apply(picker.selectedItem, 1);
			return true;
		}
		return false;
	}

	private async apply(item: PickerItem | undefined, direction: number): Promise<void> {
		if (!item) return;
		const row = SETTING_ROWS.find((setting) => setting.key === item.id);
		if (!row) return;
		const current = this.store.current;
		if (row.kind === "theme") {
			const next = cycleTheme(current, this.modalOptions.themes, direction);
			this.update({ theme: next });
			this.modalOptions.onTheme?.(next);
			this.modalOptions.onNotice?.(`Theme: ${next}`);
			return;
		}
		if (row.kind === "speed") {
			const next = nextAnimationSpeed(current.animationSpeed, direction);
			this.update({ animationSpeed: next });
			this.modalOptions.onNotice?.(`Animation speed: ${formatAnimationSpeed(next)}`);
			return;
		}
		if (row.kind === "titlePreset") {
			const next = cycleTerminalTitlePreset(current.terminalTitlePreset, direction);
			this.update({ terminalTitlePreset: next });
			this.modalOptions.onNotice?.(`Title preset: ${terminalTitlePresetLabel(next)}`);
			return;
		}
		if (row.kind === "titleSpeed") {
			const next = nextTerminalTitleSpeed(current.terminalTitleSpeed, direction);
			this.update({ terminalTitleSpeed: next });
			this.modalOptions.onNotice?.(`Title speed: ${formatTerminalTitleSpeed(next)}`);
			return;
		}
		if (row.kind === "toolDisplay") {
			const next = nextToolDisplayVariant(current.toolDisplayVariant, direction);
			this.update({ toolDisplayVariant: next });
			this.modalOptions.onNotice?.(`Tool display: ${toolDisplayVariantLabel(next)}`);
			return;
		}
		const key = row.key as keyof ManagementSettings;
		const next = !Boolean(current[key]);
		this.update({ [key]: next } as SettingsChange);
		try {
			if (key === "autoCompaction") await this.modalOptions.actions?.setAutoCompaction(next);
			if (key === "autoRetry") await this.modalOptions.actions?.setAutoRetry(next);
		} catch (error) {
			this.setFooter(`RPC did not apply ${row.label}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private update(changed: SettingsChange): void {
		const settings = this.store.set(changed);
		this.setItems(itemsFor(settings), { keepSelection: true });
		this.modalOptions.onSettings?.(settings, changed);
	}

	protected rowParts(item: PickerItem, selected: boolean): Part[] {
		const t = this.theme;
		const parts: Part[] = [
			{ text: selected ? "▸ " : "  ", fg: t.accent, bold: selected },
			{ text: item.title, fg: t.fg, bold: selected },
		];
		const width = this.innerWidth;
		const used = parts.reduce((sum, part) => sum + part.text.length, 0);
		const value = item.badge ?? "";
		const hint = item.description ?? "";
		const dots = Math.max(2, width - used - value.length - hint.length - 3);
		parts.push({ text: " ".repeat(dots), fg: t.dim });
		parts.push({ text: value, fg: item.current ? t.success : t.muted, bold: true });
		if (hint) parts.push({ text: `  ${hint}`, fg: t.dim });
		return parts;
	}
}

function itemsFor(settings: ManagementSettings): PickerItem[] {
	return SETTING_ROWS.map((row) => {
		const value = settings[row.key];
		const isBoolean = typeof value === "boolean";
		const badge =
			row.kind === "speed"
				? formatAnimationSpeed(Number(value))
				: row.kind === "titlePreset"
					? terminalTitlePresetLabel(value)
					: row.kind === "titleSpeed"
						? formatTerminalTitleSpeed(Number(value))
						: row.kind === "toolDisplay"
							? toolDisplayVariantLabel(settings.toolDisplayVariant)
							: isBoolean
								? value ? "on" : "off"
								: String(value);
		return {
			id: row.key,
			title: row.label,
			description: row.hint,
			badge,
			current: isBoolean ? Boolean(value) : false,
		};
	});
}
