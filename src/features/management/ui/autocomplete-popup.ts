/**
 * Выпадающий список автокомплита `/` и `@` над композером.
 * Не модалка: не перехватывает клавиши, только показывает состояние.
 */
import { BoxRenderable, TextRenderable, type CliRenderer, type MouseEvent } from "@opentui/core";
import type { PickerItem, ThemeTokens } from "../types.ts";
import type { AutocompleteState } from "../services/autocomplete.ts";
import { styled, truncate, type Part } from "./styled.ts";

export type AutocompletePopupOptions = {
	width?: number;
	maxVisible?: number;
	/** Сколько строк занимает композер (для позиционирования). */
	composerRows?: number;
	onPick?: (item: PickerItem, index: number) => void;
	onWheel?: (delta: number) => void;
};

export class AutocompletePopup {
	readonly renderer: CliRenderer;
	readonly theme: ThemeTokens;
	readonly root: BoxRenderable;
	private readonly options: AutocompletePopupOptions;
	private readonly resizeHandler: () => void;
	private state: AutocompleteState | null = null;
	private destroyed = false;
	private composerRowsValue?: number;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: AutocompletePopupOptions = {}) {
		this.renderer = renderer;
		this.theme = theme;
		this.options = options;
		this.root = new BoxRenderable(renderer, {
			position: "absolute",
			zIndex: 150,
			flexDirection: "column",
			width: Math.min(options.width ?? 62, Math.max(20, renderer.width - 4)),
			height: 3,
			paddingX: 1,
			border: true,
			borderStyle: "single",
			borderColor: theme.rule,
			backgroundColor: theme.bg,
			visible: false,
		});
		renderer.root.add(this.root);
		this.resizeHandler = () => this.layout();
		renderer.on("resize", this.resizeHandler);
	}

	get isOpen(): boolean {
		return this.state !== null && this.state.items.length > 0 && !this.destroyed;
	}

	get stateValue(): AutocompleteState | null {
		return this.state;
	}

	update(state: AutocompleteState | null): void {
		if (this.destroyed) return;
		this.state = state;
		this.render();
	}

	hide(): void {
		this.state = null;
		this.root.visible = false;
		this.renderer.requestRender();
	}

	handleMouseWheel(direction: number, onMove: (delta: number) => void): void {
		if (!this.isOpen) return;
		onMove(direction * 3);
	}

	private render(): void {
		if (!this.state || this.state.items.length === 0) {
			this.root.visible = false;
			this.renderer.requestRender();
			return;
		}
		for (const child of this.root.getChildren()) child.destroy();
		const maxVisible = Math.max(3, this.options.maxVisible ?? 8);
		const items = this.state.items.slice(0, maxVisible);
		// Сначала геометрия (ширина/высота), иначе innerWidth == 1 и описания обрежутся.
		this.root.height = items.length + 2;
		this.layout(items.length + 2);
		const selected = Math.min(this.state.selectedIndex, items.length - 1);
		items.forEach((item, index) => {
			const isSelected = index === selected;
			const bg = isSelected ? this.theme.userBg : this.theme.bg;
			const row = new BoxRenderable(this.renderer, {
				width: "100%",
				height: 1,
				flexDirection: "row",
				backgroundColor: bg,
			});
			const parts: Part[] = [
				{ text: isSelected ? "▸ " : "  ", fg: this.theme.accent, bold: isSelected },
				{ text: item.title, fg: isSelected ? this.theme.fg : this.theme.muted, bold: isSelected },
			];
			if (item.description) {
				const popupWidth = Math.min(this.options.width ?? 62, Math.max(20, this.renderer.width - 4));
				const room = Math.max(0, popupWidth - 4 - item.title.length - 4);
				parts.push({ text: `  ${truncate(item.description, room)}`, fg: this.theme.dim });
			}
			row.add(new TextRenderable(this.renderer, { content: styled(parts), wrapMode: "none", truncate: true }));
			row.onMouseDown = () => this.options.onPick?.(item, index);
			row.onMouseScroll = (event: MouseEvent) => {
				const direction = event.scroll?.direction === "up" ? -1 : event.scroll?.direction === "down" ? 1 : 0;
				if (direction !== 0) this.options.onWheel?.(direction * 3);
			};
			this.root.add(row);
		});
		this.root.visible = true;
		this.layout(items.length + 2);
	}

	private get innerWidth(): number {
		return Math.max(1, this.root.width - 4);
	}

	private layout(explicitHeight?: number): void {
		if (this.destroyed) return;
		const height = Math.max(3, explicitHeight ?? this.root.height);
		const composerRows = this.composerRowsValue ?? this.options.composerRows ?? 3;
		const maxWidth = Math.max(20, this.renderer.width - 4);
		this.root.width = Math.min(this.options.width ?? 62, maxWidth);
		this.root.left = 2;
		// Нижняя строка попапа — непосредственно над верхней линией композера.
		this.root.top = Math.max(1, this.renderer.height - composerRows - height);
		this.renderer.requestRender();
	}

	/** Сколько строк занимает низ экрана (композер + инфобар + dock). */
	setComposerRows(rows: number): void {
		this.composerRowsValue = Math.max(1, rows);
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.renderer.off("resize", this.resizeHandler);
		try {
			this.root.destroyRecursively();
		} catch {
			// renderer уже закрыт
		}
	}
}
