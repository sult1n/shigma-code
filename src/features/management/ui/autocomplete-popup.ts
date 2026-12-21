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
import { opaqueParts, padEnd, rule, styled, type Part } from "./styled.ts";
import { wrapParts } from "./text-wrap.ts";

export const AUTOCOMPLETE_DEFAULT_WIDTH = 72;
export const AUTOCOMPLETE_TITLE_WIDTH = 15;
export const AUTOCOMPLETE_FOOTER_HINT = "Tab complete · Enter run · Esc hide";

/** Пробелы с явным bg: иначе diff-рендер оставляет старые глифы под меню. */
function opaqueText(text: string, fg: string, bg: string): Part[] {
	const parts: Part[] = [];
	for (const token of text.split(/(\s+)/)) {
		if (!token) continue;
		const space = /^\s+$/.test(token);
		parts.push({ text: token, fg: space ? bg : fg, bg });
	}
	return parts;
}

/** Ширина попапа: 72 колонки или на четыре меньше renderer'а, если он уже. */
export function autocompletePopupWidth(rendererWidth: number, preferred = AUTOCOMPLETE_DEFAULT_WIDTH): number {
	return Math.max(1, Math.min(preferred, Math.floor(rendererWidth) - 4));
}

export function autocompleteFooterCount(selected: number, total: number): string {
	return `${selected + 1}/${total} ↑ ↓`;
}

/** Команды выравниваем по 15ch, пути файлов не обрезаем без нужды. */
export function autocompleteTitleWidth(kind: "slash" | "mention", titles: readonly string[]): number {
	if (kind === "slash") return AUTOCOMPLETE_TITLE_WIDTH;
	const longest = titles.reduce((max, title) => Math.max(max, title.length), 0);
	return Math.min(40, Math.max(AUTOCOMPLETE_TITLE_WIDTH, longest));
}

/** Чистые части строки popup — для отрисовки и тестов. */
export function autocompleteRowParts(
	item: PickerItem,
	selected: boolean,
	_innerWidth: number,
	theme: ThemeTokens,
	titleWidth = AUTOCOMPLETE_TITLE_WIDTH,
): Part[] {
	const title = padEnd(item.title, titleWidth);
	const parts: Part[] = [
		{ text: selected ? "▸ " : "  ", fg: theme.accent, bold: selected },
		{ text: title, fg: theme.fg, bold: selected },
	];
	if (item.description) parts.push({ text: `  ${item.description}`, fg: theme.muted });
	return parts;
}

export type AutocompletePopupOptions = {
	/** Если задан — попап живёт в обычном flex-потоке перед композером. */
	host?: BoxRenderable;
	width?: number;
	maxVisible?: number;
	/** Сколько строк занимает композер (для позиционирования). */
	composerRows?: number;
	onPick?: (item: PickerItem, index: number) => void;
	onWheel?: (delta: number) => void;
};

export class AutocompletePopup {
	readonly renderer: CliRenderer;
	theme: ThemeTokens;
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
			position: options.host ? undefined : "absolute",
			zIndex: options.host ? 0 : 150,
			flexDirection: "column",
			width: options.host
				? Math.max(1, Math.floor(renderer.width))
				: autocompletePopupWidth(renderer.width, options.width),
			height: 0,
			backgroundColor: theme.bg,
			visible: false,
		});
		if (options.host) {
			options.host.add(this.root);
			options.host.height = 0;
		} else renderer.root.add(this.root);
		this.resizeHandler = () => this.layout();
		renderer.on("resize", this.resizeHandler);
	}

	get isOpen(): boolean {
		return this.state !== null && this.state.items.length > 0 && !this.destroyed;
	}

	setTheme(theme: ThemeTokens): void {
		this.theme = theme;
		this.root.backgroundColor = theme.bg;
		if (this.state) this.render();
		else this.renderer.requestRender?.();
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
		this.root.height = 0;
		if (this.options.host) this.options.host.height = 0;
		this.renderer.requestRender();
	}

	handleMouseWheel(direction: number, onMove: (delta: number) => void): void {
		if (!this.isOpen) return;
		onMove(direction * 3);
	}

	private render(): void {
		if (!this.state || this.state.items.length === 0) {
			this.root.visible = false;
			this.root.height = 0;
			if (this.options.host) this.options.host.height = 0;
			this.renderer.requestRender();
			return;
		}
		this.separator = undefined;
		for (const child of this.root.getChildren()) child.destroy();
		const maxVisible = Math.max(3, this.options.maxVisible ?? 8);
		const visible = autocompleteWindow(this.state.items.length, this.state.selectedIndex, maxVisible);
		const items = this.state.items.slice(visible.start, visible.end);
		const background = this.theme.bg;
		const titleWidth = autocompleteTitleWidth(this.state.trigger.kind, items.map((item) => item.title));
		const wrappedItems = items.map((item, index) => {
			const absoluteIndex = visible.start + index;
			const isSelected = absoluteIndex === visible.selected;
			const parts = autocompleteRowParts(item, isSelected, this.innerWidth, this.theme, titleWidth);
			return {
				item,
				absoluteIndex,
				isSelected,
				lines: wrapParts(parts, this.innerWidth, { continuationIndent: 2 }),
			};
		});
		const rowCount = wrappedItems.reduce((sum, entry) => sum + entry.lines.length, 0);
		// Сначала геометрия (ширина/высота), иначе innerWidth == 1 и описания обрежутся.
		// separator + rows + footer; у коробки нет верхней/нижней рамки.
		this.root.height = rowCount + 2;
		this.layout(rowCount + 2);

		const separator = new TextRenderable(this.renderer, {
			content: rule(this.popupWidth),
			fg: this.theme.rule,
			bg: background,
			height: 1,
			width: "100%",
			wrapMode: "none",
			selectable: false,
		});
		this.separator = separator;
		this.root.add(separator);

		// Левая accent-полоса начинается под верхней линией и заканчивается
		// на footer, не создавая ступеньку/overshoot в углу.
		const body = new BoxRenderable(this.renderer, {
			flexDirection: "column",
			width: "100%",
			border: ["left"],
			borderColor: this.theme.accent,
			backgroundColor: background,
		});
		this.root.add(body);

		for (const entry of wrappedItems) {
			const rowBg = entry.isSelected ? this.theme.userBg : background;
			for (const parts of entry.lines) {
				const row = new BoxRenderable(this.renderer, {
					width: "100%",
					height: 1,
					flexDirection: "row",
					paddingX: 1,
					backgroundColor: rowBg,
				});
				row.add(
					new TextRenderable(this.renderer, {
						content: styled(opaqueParts(parts, rowBg)),
						bg: rowBg,
						wrapMode: "none",
						truncate: true,
					}),
				);
				row.onMouseDown = () => this.options.onPick?.(entry.item, entry.absoluteIndex);
				row.onMouseScroll = (event: MouseEvent) => {
					const direction = event.scroll?.direction === "up" ? -1 : event.scroll?.direction === "down" ? 1 : 0;
					if (direction !== 0) this.options.onWheel?.(direction * 3);
				};
				body.add(row);
			}
		}

		const footer = new BoxRenderable(this.renderer, {
			width: "100%",
			height: 1,
			flexDirection: "row",
			justifyContent: "space-between",
			paddingX: 1,
			backgroundColor: background,
		});
		footer.add(
			new TextRenderable(this.renderer, {
				content: styled(opaqueText(autocompleteFooterCount(visible.selected, this.state.items.length), this.theme.dim, background)),
				bg: background,
				wrapMode: "none",
			}),
		);
		footer.add(
			new TextRenderable(this.renderer, {
				content: styled(opaqueText(AUTOCOMPLETE_FOOTER_HINT, this.theme.muted, background)),
				bg: background,
				wrapMode: "none",
			}),
		);
		body.add(footer);

		this.root.visible = true;
		this.layout(rowCount + 2);
	}

	private get popupWidth(): number {
		if (this.options.host) return Math.max(1, Math.floor(this.renderer.width));
		return autocompletePopupWidth(this.renderer.width, this.options.width);
	}

	private get innerWidth(): number {
		// Только левая граница (1 колонка), без горизонтальных отступов у коробки.
		return Math.max(1, this.popupWidth - 1);
	}

	private layout(explicitHeight?: number): void {
		if (this.destroyed) return;
		if (!this.state || this.state.items.length === 0) {
			this.root.height = 0;
			if (this.options.host) this.options.host.height = 0;
			return;
		}
		const height = Math.max(3, explicitHeight ?? this.root.height);
		this.root.width = this.popupWidth;
		// Разделитель всегда во всю внутреннюю ширину, в том числе после resize.
		if (this.separator) this.separator.content = rule(this.popupWidth);
		if (this.options.host) {
			this.root.left = undefined;
			this.root.top = undefined;
			this.root.height = height;
			this.options.host.height = height;
		} else {
			const composerRows = this.composerRowsValue ?? this.options.composerRows ?? 3;
			this.root.left = 2;
			// Нижняя строка попапа — непосредственно над верхней линией композера.
			this.root.top = Math.max(1, this.renderer.height - composerRows - height);
		}
		this.renderer.requestRender();
	}

	/** Сколько строк занимает низ экрана (композер + инфобар + dock). */
	setComposerRows(rows: number): void {
		this.composerRowsValue = Math.max(1, rows);
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		if (this.options.host) this.options.host.height = 0;
		this.renderer.off("resize", this.resizeHandler);
		try {
			this.root.destroyRecursively();
		} catch {
			// renderer уже закрыт
		}
	}
}
