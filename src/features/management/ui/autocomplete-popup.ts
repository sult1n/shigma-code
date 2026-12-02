/**
 * Выпадающий список автокомплита `/` и `@` над композером.
 * Не модалка: не перехватывает клавиши, только показывает состояние.
 *
 * Визуально — нижняя шторка без рамки: только тонкая акцентная полоса слева,
 * разделитель сверху, строки и подпись с количеством/подсказками снизу.
 */
import { BoxRenderable, TextRenderable, type CliRenderer, type MouseEvent } from "@opentui/core";
import type { PickerItem, ThemeTokens } from "../types.ts";
import { autocompleteWindow, type AutocompleteState } from "../services/autocomplete.ts";
import { rule, styled, truncate, type Part } from "./styled.ts";

export type AutocompletePopupOptions = {
	width?: number;
	maxVisible?: number;
	/** Сколько строк занимает композер (для позиционирования). */
	composerRows?: number;
	onPick?: (item: PickerItem, index: number) => void;
	onWheel?: (delta: number) => void;
};

/** `surface` может ещё не быть в старом наборе токенов. */
function surfaceColor(theme: ThemeTokens): string {
	return (theme as { surface?: string }).surface ?? theme.bg;
}

export class AutocompletePopup {
	readonly renderer: CliRenderer;
	readonly theme: ThemeTokens;
	readonly root: BoxRenderable;
	private readonly options: AutocompletePopupOptions;
	private readonly resizeHandler: () => void;
	private state: AutocompleteState | null = null;
	private destroyed = false;
	private composerRowsValue?: number;
	private separator?: TextRenderable;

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
			// Не рамка: только тонкая акцентная полоса слева.
			border: ["left"],
			borderColor: theme.accent,
			backgroundColor: surfaceColor(theme),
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
		this.separator = undefined;
		for (const child of this.root.getChildren()) child.destroy();
		const maxVisible = Math.max(3, this.options.maxVisible ?? 8);
		const visible = autocompleteWindow(this.state.items.length, this.state.selectedIndex, maxVisible);
		const items = this.state.items.slice(visible.start, visible.end);
		// Сначала геометрия (ширина/высота), иначе innerWidth == 1 и описания обрежутся.
		// separator + rows + footer; у коробки нет верхней/нижней рамки.
		this.root.height = items.length + 2;
		this.layout(items.length + 2);
		const surface = surfaceColor(this.theme);

		const separator = new TextRenderable(this.renderer, {
			content: rule(this.innerWidth),
			fg: this.theme.rule,
			height: 1,
			width: "100%",
			wrapMode: "none",
			selectable: false,
		});
		this.separator = separator;
		this.root.add(separator);

		items.forEach((item, index) => {
			const absoluteIndex = visible.start + index;
			const isSelected = absoluteIndex === visible.selected;
			const row = new BoxRenderable(this.renderer, {
				width: "100%",
				height: 1,
				flexDirection: "row",
				paddingX: 1,
				backgroundColor: isSelected ? this.theme.userBg : surface,
			});
			const parts: Part[] = [
				{ text: isSelected ? "▸ " : "  ", fg: this.theme.accent, bold: isSelected },
				{ text: item.title, fg: this.theme.fg, bold: true },
			];
			if (item.description) {
				const room = Math.max(0, this.innerWidth - 2 - 2 - item.title.length - 2);
				parts.push({ text: `  ${truncate(item.description, room)}`, fg: this.theme.muted });
			}
			row.add(new TextRenderable(this.renderer, { content: styled(parts), wrapMode: "none", truncate: true }));
			row.onMouseDown = () => this.options.onPick?.(item, absoluteIndex);
			row.onMouseScroll = (event: MouseEvent) => {
				const direction = event.scroll?.direction === "up" ? -1 : event.scroll?.direction === "down" ? 1 : 0;
				if (direction !== 0) this.options.onWheel?.(direction * 3);
			};
			this.root.add(row);
		});

		const footer = new BoxRenderable(this.renderer, {
			width: "100%",
			height: 1,
			flexDirection: "row",
			justifyContent: "space-between",
			paddingX: 1,
			backgroundColor: surface,
		});
		footer.add(
			new TextRenderable(this.renderer, {
				content: styled([{ text: `${visible.selected + 1}/${this.state.items.length}`, fg: this.theme.dim }]),
				wrapMode: "none",
			}),
		);
		footer.add(
			new TextRenderable(this.renderer, {
				content: styled([
					{ text: "↑ ↓ · ", fg: this.theme.dim },
					{ text: "Tab", fg: this.theme.muted },
				]),
				wrapMode: "none",
			}),
		);
		this.root.add(footer);

		this.root.visible = true;
		this.layout(items.length + 2);
	}

	private get innerWidth(): number {
		// Только левая граница (1 колонка), без горизонтальных отступов у коробки.
		return Math.max(1, this.root.width - 1);
	}

	private layout(explicitHeight?: number): void {
		if (this.destroyed) return;
		const height = Math.max(3, explicitHeight ?? this.root.height);
		const composerRows = this.composerRowsValue ?? this.options.composerRows ?? 3;
		const maxWidth = Math.max(20, this.renderer.width - 4);
		this.root.width = Math.min(this.options.width ?? 62, maxWidth);
		this.root.left = 2;
		// Разделитель всегда во всю внутреннюю ширину, в том числе после resize.
		if (this.separator) this.separator.content = rule(this.innerWidth);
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
