/**
 * Единый переиспользуемый нижний пикер: фильтр, скользящее окно, ↑/↓ и
 * Ctrl+P/N, Enter, Esc, клик мышью. Без внешней коробки; на широком экране
 * умеет показывать правую split-preview.
 */
import type { KeyEvent, PasteEvent } from "@opentui/core";
import type { PickerItem, ThemeTokens } from "../types.ts";
import { ModalFrame, type ModalFrameOptions, type RowView } from "./frame.ts";
import { fuzzyRank } from "../services/fuzzy.ts";
import { pasteText } from "../../../format/paste.ts";
import { pageScrollStep } from "../../../format/keyboard.ts";
import { mixHex, padEnd, truncate, type Part } from "./styled.ts";
import { wrapLabeledText, wrapParts, wrapText } from "./text-wrap.ts";

export type PickerActivation = "keyboard" | "mouse";

export type PreviewLine = {
	key?: string;
	value: string;
	color?: "fg" | "muted" | "dim" | "accent" | "success" | "warn";
	bold?: boolean;
};

export type PreviewData = {
	title?: string;
	lines: PreviewLine[];
};

export type ModalPickerOptions = {
	title: string;
	subtitle?: string;
	/** Полный текст диалога (например, confirm message), переносится по ширине. */
	banner?: string;
	footer?: string;
	footerRight?: string;
	status?: string;
	items: readonly PickerItem[];
	width?: number;
	height?: number;
	emptyText?: string;
	showFilter?: boolean;
	initialIndex?: number;
	maxVisible?: number;
	/** Свой фильтр; по умолчанию fuzzy по title+description. */
	filter?: (item: PickerItem, query: string) => boolean;
	/** Своя отрисовка строки (без префикса выбора). */
	rowRenderer?: (item: PickerItem, selected: boolean, picker: ModalPicker) => Part[];
	/** Правая split-preview; включается только при ширине >= 100. */
	preview?: (item: PickerItem) => PreviewData | undefined;
	/** Принудительно включить/выключить split. */
	split?: boolean;
	onActivate: (item: PickerItem, activation: PickerActivation) => void;
	onCancel: () => void;
	/** Кастомные клавиши до стандартной обработки. true — клавиша поглощена. */
	onKey?: (key: KeyEvent, picker: ModalPicker) => boolean;
	onQueryChange?: (query: string) => void;
};

/** Аккуратно обрезать массив частей под ширину, не теряя цвета. */
export function fitParts(parts: readonly Part[], width: number): Part[] {
	let remaining = Math.max(0, width);
	const out: Part[] = [];
	for (const part of parts) {
		if (remaining <= 0) break;
		if (part.text.length <= remaining) {
			out.push(part);
			remaining -= part.text.length;
			continue;
		}
		const cut = truncate(part.text, remaining);
		out.push({ ...part, text: cut });
		remaining = 0;
	}
	return out;
}

function previewColor(theme: ThemeTokens, color: PreviewLine["color"]): string {
	switch (color) {
		case "muted":
			return theme.muted;
		case "dim":
			return theme.dim;
		case "accent":
			return theme.accent;
		case "success":
			return theme.success;
		case "warn":
			return theme.warn;
		default:
			return theme.fg;
	}
}

export class ModalPicker extends ModalFrame {
	protected readonly pickerOptions: ModalPickerOptions;
	protected itemsValue: PickerItem[];
	protected filteredValue: PickerItem[] = [];
	protected queryValue = "";
	protected selectedValue = 0;
	protected scrollValue = 0;
	protected pageSize = 10;
	private dirty = true;
	private closed = false;
	private readonly previewHeightCache = new Map<string, number>();
	private previewCacheWidth = 0;
	private readonly rowHeightCache = new Map<string, number>();
	private rowCacheWidth = 0;
	private layoutReady = false;

	constructor(renderer: ConstructorParameters<typeof ModalFrame>[0], theme: ThemeTokens, options: ModalPickerOptions) {
		const frameOptions: ModalFrameOptions = {
			title: options.title,
			subtitle: options.subtitle,
			footer: options.footer ?? "↑/↓ · Ctrl+P/N — select · Enter — open · Esc — close",
			footerRight: options.footerRight,
			status: options.status,
			split: options.split ?? Boolean(options.preview),
			onClose: options.onCancel,
			width: options.width ?? 78,
			height: options.height ?? 22,
		};
		super(renderer, theme, frameOptions);
		this.pickerOptions = options;
		this.itemsValue = [...options.items];
		if (options.initialIndex !== undefined) {
			this.selectedValue = Math.max(0, Math.min(options.initialIndex, this.itemsValue.length - 1));
		}
		this.pageSize = this.computePageSize();
		this.setSplit(options.split ?? Boolean(options.preview));
		this.render();
		this.layoutReady = true;
	}

	get query(): string {
		return this.queryValue;
	}

	get filtered(): readonly PickerItem[] {
		this.ensureFiltered();
		return this.filteredValue;
	}

	get selectedIndex(): number {
		return this.selectedValue;
	}

	get selectedItem(): PickerItem | undefined {
		this.ensureFiltered();
		return this.filteredValue[this.selectedValue];
	}

	get isClosed(): boolean {
		return this.closed;
	}

	setItems(items: readonly PickerItem[], options: { keepSelection?: boolean } = {}): void {
		const previousId = options.keepSelection === false ? undefined : this.selectedItem?.id;
		this.itemsValue = [...items];
		this.dirty = true;
		this.previewHeightCache.clear();
		this.rowHeightCache.clear();
		this.rowCacheWidth = 0;
		this.ensureFiltered();
		if (previousId) {
			const index = this.filteredValue.findIndex((item) => item.id === previousId);
			if (index >= 0) this.selectedValue = index;
		}
		this.selectedValue = Math.min(this.selectedValue, Math.max(0, this.filteredValue.length - 1));
		this.clampScroll();
		this.render();
	}

	setQuery(query: string): void {
		this.queryValue = query;
		this.selectedValue = 0;
		this.scrollValue = 0;
		this.dirty = true;
		this.pickerOptions.onQueryChange?.(query);
		this.render();
	}

	setPageSize(size: number): void {
		this.pageSize = Math.max(1, size);
		this.clampScroll();
		this.render();
	}

	open(): void {
		this.closed = false;
		this.render();
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.destroy();
		this.pickerOptions.onCancel();
	}

	protected requestClose(): void {
		this.close();
	}

	/** Закрыть без `onCancel` (успешное действие). */
	dismiss(): void {
		if (this.closed) return;
		this.closed = true;
		this.destroy();
	}

	/** Стандартная обработка клавиш. Возвращает true, если клавиша использована. */
	handleKey(key: KeyEvent): boolean {
		if (this.closed) return false;
		if (this.pickerOptions.onKey?.(key, this)) {
			this.render();
			return true;
		}
		if (key.name === "escape") {
			// Esc всегда закрывает меню, даже если в фильтре остался текст.
			this.close();
			return true;
		}
		if (key.name === "return" || key.name === "enter") {
			this.activate("keyboard");
			return true;
		}
		if ((key.ctrl && key.name === "p") || key.name === "up") {
			this.move(-1);
			return true;
		}
		if ((key.ctrl && key.name === "n") || key.name === "down") {
			this.move(1);
			return true;
		}
		if (key.name === "pageup") {
			this.move(-pageScrollStep(this.pageSize, Boolean(key.shift)));
			return true;
		}
		if (key.name === "pagedown") {
			this.move(pageScrollStep(this.pageSize, Boolean(key.shift)));
			return true;
		}
		if (key.name === "home") {
			this.selectIndex(0);
			return true;
		}
		if (key.name === "end") {
			this.selectIndex(this.filteredValue.length - 1);
			return true;
		}
		if (key.name === "backspace") {
			if (this.queryValue) this.setQuery(this.queryValue.slice(0, -1));
			return true;
		}
		if (key.ctrl || key.meta || key.option) return false;
		const text = key.sequence;
		if (typeof text === "string" && text.length === 1 && text >= " " && text !== "\x7f") {
			this.setQuery(this.queryValue + text);
			return true;
		}
		return false;
	}

	/** Вставка в фильтр: терминал присылает её одним bracketed-paste событием. */
	handlePaste(event: PasteEvent): boolean {
		if (this.closed) return false;
		const text = pasteText(event.bytes);
		if (!text) return true;
		this.setQuery(this.queryValue + text);
		return true;
	}

	move(delta: number): void {
		this.ensureFiltered();
		if (this.filteredValue.length === 0) return;
		const size = this.filteredValue.length;
		this.selectedValue = (this.selectedValue + delta + size) % size;
		this.clampScroll();
		this.render();
	}

	selectIndex(index: number): void {
		this.ensureFiltered();
		if (this.filteredValue.length === 0) return;
		this.selectedValue = Math.max(0, Math.min(index, this.filteredValue.length - 1));
		this.clampScroll();
		this.render();
	}

	activate(activation: PickerActivation = "keyboard"): void {
		const item = this.selectedItem;
		if (item && !item.disabled) this.pickerOptions.onActivate(item, activation);
	}

	protected computePageSize(): number {
		return Math.max(1, Math.min(this.pickerOptions.maxVisible ?? Number.MAX_SAFE_INTEGER, this.innerHeight - 2));
	}

	protected ensureFiltered(): void {
		if (!this.dirty) return;
		const query = this.queryValue.trim();
		if (!query) {
			this.filteredValue = [...this.itemsValue];
		} else if (this.pickerOptions.filter) {
			this.filteredValue = this.itemsValue.filter((item) => this.pickerOptions.filter!(item, query));
		} else {
			this.filteredValue = fuzzyRank(this.itemsValue, query, (item) => `${item.title} ${item.description ?? ""} ${item.badge ?? ""}`).map(
				(result) => result.item,
			);
		}
		this.dirty = false;
	}

	private rowLineCount(item: PickerItem, width: number): number {
		if (this.rowCacheWidth !== width) {
			this.rowHeightCache.clear();
			this.rowCacheWidth = width;
		}
		let count = this.rowHeightCache.get(item.id);
		if (count === undefined) {
			count = wrapParts(this.rowParts(item, false), width, { continuationIndent: 2 }).length;
			this.rowHeightCache.set(item.id, count);
		}
		return count;
	}

	protected clampScroll(): void {
		this.ensureFiltered();
		const count = this.filteredValue.length;
		if (count === 0) {
			this.selectedValue = 0;
			this.scrollValue = 0;
			return;
		}
		this.selectedValue = Math.max(0, Math.min(this.selectedValue, count - 1));
		if (this.selectedValue < this.scrollValue) this.scrollValue = this.selectedValue;
		this.scrollValue = Math.max(0, Math.min(this.scrollValue, this.selectedValue));
		const filterRows = this.pickerOptions.showFilter === false ? 0 : 1;
		const capacity = Math.max(1, this.maxBodyHeight - filterRows);
		const width = Math.max(1, this.innerWidth);
		let used = 0;
		for (let index = this.scrollValue; index <= this.selectedValue; index += 1) {
			used += this.rowLineCount(this.filteredValue[index]!, width);
		}
		while (this.scrollValue < this.selectedValue && used > capacity) {
			used -= this.rowLineCount(this.filteredValue[this.scrollValue]!, width);
			this.scrollValue += 1;
		}
	}

	protected rowParts(item: PickerItem, selected: boolean): Part[] {
		if (this.pickerOptions.rowRenderer) return this.pickerOptions.rowRenderer(item, selected, this);
		const t = this.theme;
		const parts: Part[] = [
			{ text: selected ? "▸ " : "  ", fg: t.accent, bold: selected },
			{ text: item.title, fg: item.disabled ? t.dim : t.fg, bold: selected || item.current },
		];
		if (item.role) parts.push({ text: ` @${item.role}`, fg: t.inlineCode });
		if (item.roles && item.roles.length > 0) {
			parts.push({ text: ` ${item.roles.map((role) => `@${role.label}`).join(" ")}`, fg: t.inlineCode });
		}
		if (item.description) parts.push({ text: `  ${item.description}`, fg: t.muted });
		if (item.thinkingLevel) parts.push({ text: `  ${item.thinkingLevel}`, fg: t.modeEdit });
		if (item.overContext) parts.push({ text: "  over context", fg: t.warn });
		if (item.badge) parts.push({ text: `  ${item.badge}`, fg: item.current ? t.success : t.dim });
		return parts;
	}

	private customTitle?: string;
	private customSubtitle?: string;

	/** Переопределённый заголовок (fallback-режим) переживает перерисовку. */
	setTitle(title: string, subtitle?: string): void {
		this.customTitle = title;
		this.customSubtitle = subtitle;
		super.setTitle(title, subtitle);
	}

	protected render(): void {
		if (this.closed) return;
		this.ensureFiltered();
		const filterRows = this.pickerOptions.showFilter === false ? 0 : 1;
		const total = this.itemsValue.length;
		const shown = this.filteredValue.length;
		const wantSplit =
			(this.pickerOptions.split ?? Boolean(this.pickerOptions.preview)) &&
			shown > 0 &&
			Boolean(this.pickerOptions.preview);
		// Пустой список и списки без preview не должны показывать одинокий `│`.
		this.setSplit(wantSplit);
		// На узком экране правой панели нет — не резервируем её высоту.
		const previewMax = this.split ? this.maxPreviewLines() : 0;
		const width = Math.max(1, this.innerWidth);
		const bannerLines = this.pickerOptions.banner ? wrapText(this.pickerOptions.banner, width) : [];
		let totalListLines = 0;
		let lastSection: string | undefined;
		for (const item of this.filteredValue) {
			if (item.section && item.section !== lastSection) {
				totalListLines += 1;
				lastSection = item.section;
			}
			totalListLines += this.rowLineCount(item, width);
		}
		const bannerHeight = bannerLines.length > 0 ? bannerLines.length + 1 : 0;
		const contentRows = Math.max(bannerHeight + totalListLines + filterRows, previewMax);
		const bodyHeight = Math.max(1, Math.min(this.maxBodyHeight, contentRows));
		// Заполняем всю фактическую высоту body, без дыры под последней строкой.
		this.pageSize = Math.max(1, Math.min(this.pickerOptions.maxVisible ?? Number.MAX_SAFE_INTEGER, bodyHeight - filterRows));
		this.clampScroll();
		if (this.selectedValue >= this.filteredValue.length && this.filteredValue.length > 0) {
			this.selectedValue = this.filteredValue.length - 1;
		}
		const baseTitle = this.customTitle ?? this.pickerOptions.title;
		const baseSubtitle = this.customSubtitle ?? this.pickerOptions.subtitle;
		const subtitle = baseSubtitle ? `${baseSubtitle} · ${shown}/${total}` : `${shown}/${total}`;
		super.setTitle(baseTitle, subtitle);

		const rows: RowView[] = [];
		if (this.pickerOptions.showFilter !== false) {
			// Фильтр — отдельная полоса: светлее --bg, но темнее выбранной
			// строки (userBg). Иначе `> filter...` сливается с первой строкой.
			const filterBg = mixHex(this.theme.bg, this.theme.userBg, 0.25);
			rows.push({
				parts:
					this.queryValue.length > 0
						? [
								{ text: "> ", fg: this.theme.muted, bold: true },
								{ text: this.queryValue, fg: this.theme.fg },
							]
						: [
								{ text: "> ", fg: this.theme.muted, bold: true },
								{ text: "filter...", fg: this.theme.dim },
							],
				flat: true,
				background: filterBg,
			});
		}

		if (bannerLines.length > 0) {
			for (const line of bannerLines) {
				rows.push({ parts: [{ text: line, fg: this.theme.fg }], flat: true });
			}
			rows.push({ parts: [{ text: "", fg: this.theme.dim }], flat: true });
		}

		if (shown === 0) {
			rows.push({ parts: [{ text: this.pickerOptions.emptyText ?? "Nothing found", fg: this.theme.muted }], flat: true });
			this.setRows(rows);
			this.setPreviewRows([]);
			this.setBodyHeight(Math.max(1, Math.min(this.maxBodyHeight, rows.length)));
			return;
		}

		const capacity = Math.max(1, bodyHeight - filterRows - bannerHeight);
		let linesUsed = 0;
		let previousSection: string | undefined;
		for (let index = this.scrollValue; index < this.filteredValue.length; index += 1) {
			const item = this.filteredValue[index]!;
			if (item.section && item.section !== previousSection) {
				if (linesUsed >= capacity) break;
				rows.push({ parts: [{ text: item.section.toUpperCase(), fg: this.theme.dim, bold: true }], flat: true });
				previousSection = item.section;
				linesUsed += 1;
			}
			const selected = index === this.selectedValue;
			const wrapped = wrapParts(this.rowParts(item, selected), width, { continuationIndent: 2 });
			for (const parts of wrapped) {
				if (linesUsed >= capacity) break;
				rows.push({
					parts,
					selected,
					onPress: () => {
						this.selectedValue = index;
						this.clampScroll();
						this.render();
						this.activate("mouse");
					},
					onWheel: (direction) => {
						if (direction !== 0) this.move(direction * 3);
					},
				});
				linesUsed += 1;
			}
			if (linesUsed >= capacity) break;
		}
		this.setRows(rows);
		this.setPreviewRows(this.previewRows(this.selectedItem));
		// previewMax — максимум по всем элементам, а не только по выбранному:
		// иначе шторка прыгает при ↑/↓.
		this.setBodyHeight(Math.max(1, Math.min(this.maxBodyHeight, Math.max(rows.length, previewMax))));
	}

	private previewRows(item: PickerItem | undefined): RowView[] {
		const data = item ? this.pickerOptions.preview?.(item) : undefined;
		if (!data) return [];
		const rows: RowView[] = [];
		const width = this.previewWidth();
		if (data.title) rows.push({ parts: [{ text: data.title, fg: this.theme.accent, bold: true }], flat: true });
		for (const line of data.lines) {
			const color = previewColor(this.theme, line.color);
			if (line.key) {
				const keyWidth = Math.min(10, Math.max(1, width));
				const label = padEnd(line.key, keyWidth);
				for (const text of wrapLabeledText(label, line.value, width, keyWidth)) {
					rows.push({
						parts: [
							{ text: text.slice(0, keyWidth), fg: this.theme.muted },
							{ text: text.slice(keyWidth), fg: color, bold: line.bold },
						],
						flat: true,
					});
				}
			} else {
				for (const text of wrapText(line.value, width)) {
					rows.push({ parts: [{ text, fg: color, bold: line.bold }], flat: true });
				}
			}
		}
		return rows;
	}

	protected onLayout(): void {
		if (!this.layoutReady) return;
		this.render();
	}

	/** Самое высокое превью среди всех элементов — высота не прыгает при ↑/↓. */
	private maxPreviewLines(): number {
		if (this.previewCacheWidth !== this.root.width) {
			this.previewHeightCache.clear();
			this.previewCacheWidth = this.root.width;
		}
		const cap = this.maxBodyHeight;
		let max = 0;
		for (const item of this.filteredValue) {
			let height = this.previewHeightCache.get(item.id);
			if (height === undefined) {
				height = this.previewRows(item).length;
				this.previewHeightCache.set(item.id, height);
			}
			if (height > max) max = height;
			if (max >= cap) break;
		}
		return max;
	}

	private previewWidth(): number {
		const total = typeof this.root.width === "number" ? this.root.width : this.renderer.width;
		return Math.max(12, Math.floor(total * 0.44) - 5);
	}

	destroy(): void {
		super.destroy();
	}
}


