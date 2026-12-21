/**
 * `ask` / `extension_ui_request` в нижней шторке: без рамок, accent-линия
 * сверху, адаптивный split-preview и стабильная высота при навигации.
 *
 * Поддерживает оба диалекта omp:
 *  - `method:"ask"` + `questions[]` (extension `ui.askDialog`);
 *  - `method:"form"` + HTML `<form>` (встроенный тул `ask`).
 */
import type { CliRenderer, KeyEvent, MouseEvent, PasteEvent } from "@opentui/core";
import type {
	AskAnswer,
	AskQuestion,
	ExtensionUiRequest,
	ThemeTokens,
} from "../types.ts";
import { ModalFrame, type RowView } from "./frame.ts";
import { padEnd, styled, type Part } from "./styled.ts";
import { wrapLabeledText, wrapParts, wrapText } from "./text-wrap.ts";
import { pasteText } from "../../../format/paste.ts";
import { shortcutKeyName } from "../../../format/keyboard.ts";
import { LineInput } from "../../../format/line-input.ts";
import {
	buildFormData,
	parseAskForm,
	type AskFormQuestion,
} from "../services/ask-form.ts";

type SheetOption = {
	/** Значение, которое уйдёт в ответ (`label` для ask, `value` для form). */
	value: string;
	label: string;
	displayLabel?: string;
	description?: string;
	preview?: string;
	reason?: string;
	recommended?: boolean;
};

type SheetQuestion = {
	id: string;
	question: string;
	header?: string;
	multi: boolean;
	options: SheetOption[];
	other: boolean;
	recommended?: number;
	kind: "select" | "text" | "textarea" | "booldeck";
	placeholder?: string;
	initial?: string;
};

type Draft = {
	selected: Set<string>;
	customText: LineInput;
	note: LineInput;
};

function createDraft(): Draft {
	return { selected: new Set(), customText: new LineInput(), note: new LineInput() };
}

export type AskSheetOptions = {
	request: ExtensionUiRequest;
	/** `ask` — questions[], `form` — HTML form. */
	mode: "ask" | "form";
	onAnswers: (answers: AskAnswer[]) => void;
	onData: (data: Record<string, string | number | string[] | boolean>) => void;
	onCancel: () => void;
	/** Заметки `n` — только для ленты: в RPC `AskAnswer` поля note нет. */
	onNotes?: (notes: Record<string, string>) => void;
};

type TabRange = { start: number; end: number; index: number };

const OTHER = "Other (type your own)";

function fromQuestions(questions: readonly AskQuestion[]): SheetQuestion[] {
	return questions.map((question) => ({
		id: question.id,
		question: question.question,
		header: question.header,
		multi: question.multi === true,
		other: true,
		recommended: question.recommended,
		kind: "select",
		options: question.options.map((option, index) => ({
			value: option.label,
			label: option.label,
			displayLabel: option.label,
			description: option.description,
			preview: option.preview,
			reason: option.reason,
			recommended: index === question.recommended,
		})),
	}));
}

function fromForm(questions: readonly AskFormQuestion[]): SheetQuestion[] {
	return questions.map((question) => {
		const enabled = question.options
			.map((option, index) => ({ option, index }))
			.filter(({ option }) => !option.disabled);
		const recommended = question.recommended === undefined
			? undefined
			: enabled.findIndex(({ index }) => index === question.recommended);
		return {
			id: question.id,
			question: question.question,
			// В HTML-форме у поля обычно нет короткого заголовка: для полосы
			// вкладок берём humanized name, а полный вопрос остаётся в теле.
			header: question.header ?? question.id.replace(/[_-]+/g, " "),
			multi: question.multi,
			other: question.other === true,
			recommended: recommended !== undefined && recommended >= 0 ? recommended : undefined,
			kind: question.kind,
			placeholder: question.placeholder,
			initial: question.initial,
			options: enabled.map(({ option }) => ({
				value: option.value,
				label: option.label,
				displayLabel: option.displayLabel,
				description: option.description,
				recommended: option.recommended === true,
			})),
		};
	});
}

function isFreeText(question: SheetQuestion): boolean {
	return (
		question.kind === "text" ||
		question.kind === "textarea" ||
		(question.options.length === 0 && question.other)
	);
}

function listTotal(question: SheetQuestion): number {
	return question.options.length + (question.other ? 1 : 0);
}

function isAnswered(draft: Draft, question: SheetQuestion): boolean {
	if (isFreeText(question)) return draft.customText.value.trim().length > 0;
	return draft.selected.size > 0 || draft.customText.value.trim().length > 0;
}

function answerLabels(draft: Draft, question: SheetQuestion): string[] {
	const labels = question.options
		.filter((option) => draft.selected.has(option.value))
		.map((option) => option.displayLabel ?? option.label);
	const custom = draft.customText.value.trim();
	if (custom) labels.push(`"${custom}"`);
	return labels;
}

export class AskSheet extends ModalFrame {
	private readonly askOptions: AskSheetOptions;
	private readonly questions: SheetQuestion[];
	private readonly formQuestions: AskFormQuestion[] | undefined;
	private readonly drafts = new Map<string, Draft>();
	private index = 0;
	private cursor = 0;
	private scroll = 0;
	private mode: "list" | "custom" | "note" = "list";
	private readonly buffer = new LineInput();
	private responded = false;
	private closed = false;
	private tabRanges: TabRange[] = [];
	private readonly isForm: boolean;
	private readonly parseError: string | undefined;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: AskSheetOptions) {
		const parsed = options.mode === "form" ? parseAskForm(options.request.html ?? "") : undefined;
		const questions =
			options.mode === "ask"
				? fromQuestions(options.request.questions ?? [])
				: parsed?.ok
					? fromForm(parsed.questions)
					: [];
		super(renderer, theme, {
			title: "Ask",
			footer: "",
			width: 88,
			height: 18,
			split: true,
		});
		this.askOptions = options;
		this.questions = questions;
		this.formQuestions = parsed?.ok ? parsed.questions : undefined;
		this.isForm = options.mode === "form";
		this.parseError = parsed && !parsed.ok ? parsed.reason : undefined;
		this.setSplit(true);
		for (const question of questions) {
			const draft = createDraft();
			if (isFreeText(question)) {
				draft.customText.setValue(question.initial ?? "", "end");
			} else if (question.multi) {
				for (const option of question.options) {
					if (option.recommended) draft.selected.add(option.value);
				}
			} else if (this.isForm) {
				const checked = question.options.find((option) => option.recommended);
				if (checked) draft.selected.add(checked.value);
			}
			this.drafts.set(question.id, draft);
		}
		const first = questions[0];
		const firstTotal = first ? listTotal(first) : 1;
		this.cursor = Math.max(0, Math.min(first?.recommended ?? 0, Math.max(0, firstTotal - 1)));
		this.setCloseLabel("[Esc skip]");
		this.render();
	}

	get isOpen(): boolean {
		return !this.closed && !this.responded;
	}

	handleKey(key: KeyEvent): boolean {
		if (this.closed || this.responded) return false;
		const name = shortcutKeyName(key.name);
		const question = this.questions[this.index];

		if (name === "escape") {
			if (this.mode !== "list") {
				this.mode = "list";
				this.buffer.clear();
				this.render();
				return true;
			}
			this.cancel();
			return true;
		}

		if (this.isReview()) return this.handleReviewKey(key);
		if (!question) return true;

		// Свободный текст: любые печатные символы сразу в ответ.
		if (isFreeText(question)) {
			if (name === "return" || name === "enter") {
				this.advance();
				return true;
			}
			const draft = this.draft(question);
			if (draft.customText.handleKey(key)) this.render();
			return true;
		}

		if (this.mode === "custom" || this.mode === "note") return this.handleInputKey(key, question);

		const total = listTotal(question);
		if (name === "up" || name === "k" || (key.ctrl && name === "p")) {
			this.moveCursor(-1, total);
			return true;
		}
		if (name === "down" || name === "j" || (key.ctrl && name === "n")) {
			this.moveCursor(1, total);
			return true;
		}
		if (name === "left" || name === "h" || (key.shift && name === "tab")) {
			this.previousQuestion();
			return true;
		}
		if (name === "right" || name === "l" || name === "tab") {
			this.nextQuestion();
			return true;
		}
		if (name === "n" && !key.ctrl && !key.meta) {
			this.openInput("note", this.draft(question).note.value);
			return true;
		}
		if (name === "space" || key.sequence === " ") {
			if (question.multi) {
				this.toggleCursor(question);
				return true;
			}
		}
		if (name === "return" || name === "enter") {
			this.activateCursor(question, false);
			return true;
		}
		if (typeof key.sequence === "string" && /^[1-9]$/.test(key.sequence)) {
			const next = Number(key.sequence) - 1;
			if (next < total) {
				this.cursor = next;
				this.activateCursor(question, true);
			}
			return true;
		}
		return true;
	}

	handlePaste(event: PasteEvent): boolean {
		if (this.closed || this.responded) return false;
		const text = pasteText(event.bytes);
		if (!text) return true;
		if (this.isReview()) return true;
		if (this.mode === "custom" || this.mode === "note") {
			this.buffer.insert(text);
			this.render();
			return true;
		}
		const question = this.questions[this.index];
		if (question && isFreeText(question)) {
			this.draft(question).customText.insert(text);
			this.render();
		}
		return true;
	}

	destroy(): void {
		this.closed = true;
		super.destroy();
	}

	// ── состояние ────────────────────────────────────────────────────────────

	private draft(question: SheetQuestion): Draft {
		let draft = this.drafts.get(question.id);
		if (!draft) {
			draft = createDraft();
			this.drafts.set(question.id, draft);
		}
		return draft;
	}

	private isReview(): boolean {
		return this.questions.length > 1 && this.index >= this.questions.length;
	}

	private moveCursor(delta: number, total: number): void {
		if (total <= 0) return;
		this.cursor = (this.cursor + delta + total) % total;
		this.render();
	}

	private nextQuestion(): void {
		if (this.questions.length <= 1) return;
		this.index = Math.min(this.questions.length, this.index + 1);
		this.cursor = 0;
		this.scroll = 0;
		this.mode = "list";
		this.buffer.clear();
		this.render();
	}

	private previousQuestion(): void {
		if (this.questions.length <= 1) return;
		this.index = Math.max(0, this.index - 1);
		this.cursor = 0;
		this.scroll = 0;
		this.mode = "list";
		this.buffer.clear();
		this.render();
	}

	private openCustom(question: SheetQuestion): void {
		if (!question.other) return;
		this.openInput("custom", this.draft(question).customText.value);
	}

	private toggleCursor(question: SheetQuestion): void {
		if (this.cursor >= question.options.length) {
			this.openCustom(question);
			return;
		}
		const option = question.options[this.cursor];
		if (!option) return;
		const draft = this.draft(question);
		if (draft.selected.has(option.value)) draft.selected.delete(option.value);
		else draft.selected.add(option.value);
		this.render();
	}

	private activateCursor(question: SheetQuestion, quick: boolean): void {
		if (this.cursor >= question.options.length) {
			this.openCustom(question);
			return;
		}
		const option = question.options[this.cursor];
		if (!option) return;
		const draft = this.draft(question);
		if (question.multi) {
			if (quick) {
				if (draft.selected.has(option.value)) draft.selected.delete(option.value);
				else draft.selected.add(option.value);
			}
			// Space/цифра переключают, Enter подтверждает набор.
			if (!quick) this.advance();
			else this.render();
			return;
		}
		draft.selected.clear();
		draft.selected.add(option.value);
		draft.customText.clear();
		this.advance();
	}

	private handleReviewKey(key: KeyEvent): boolean {
		const name = shortcutKeyName(key.name);
		if (name === "return" || name === "enter") {
			this.submit();
			return true;
		}
		if (name === "left") {
			this.index = this.questions.length - 1;
			this.mode = "list";
			this.render();
			return true;
		}
		if (name === "up" || name === "k") {
			this.cursor = Math.max(0, this.cursor - 1);
			this.render();
			return true;
		}
		if (name === "down" || name === "j") {
			this.cursor = Math.min(this.questions.length - 1, this.cursor + 1);
			this.render();
			return true;
		}
		return true;
	}

	private openInput(mode: "custom" | "note", initial: string): void {
		this.mode = mode;
		this.buffer.setValue(initial, "end");
		this.render();
	}

	private handleInputKey(key: KeyEvent, question: SheetQuestion): boolean {
		const name = shortcutKeyName(key.name);
		if (name === "return" || name === "enter") {
			const wasCustom = this.mode === "custom";
			const draft = this.draft(question);
			const value = this.buffer.value.trim();
			if (wasCustom) {
				draft.customText.setValue(value, "end");
				if (!question.multi) draft.selected.clear();
			} else {
				draft.note.setValue(value, "end");
			}
			this.mode = "list";
			this.buffer.clear();
			if (wasCustom && !question.multi) this.advance();
			else this.render();
			return true;
		}
		if (name === "escape") {
			this.mode = "list";
			this.buffer.clear();
			this.render();
			return true;
		}
		if (this.buffer.handleKey(key)) this.render();
		return true;
	}

	private advance(): void {
		if (this.questions.length === 1) {
			this.submit();
			return;
		}
		if (this.index < this.questions.length) {
			this.index += 1;
			this.cursor = 0;
			this.scroll = 0;
			this.mode = "list";
			this.buffer.clear();
			this.render();
		}
	}

	private notesSnapshot(): Record<string, string> {
		const notes: Record<string, string> = {};
		for (const question of this.questions) {
			const note = this.draft(question).note.value.trim();
			if (note) notes[question.id] = note;
		}
		return notes;
	}

	private submit(): void {
		if (this.responded || this.closed) return;
		this.responded = true;
		this.closed = true;
		const notes = this.notesSnapshot();
		if (Object.keys(notes).length > 0) this.askOptions.onNotes?.(notes);
		if (this.isForm) {
			const selected = new Map<string, readonly string[]>();
			const custom = new Map<string, string>();
			for (const question of this.questions) {
				const draft = this.draft(question);
				selected.set(question.id, [...draft.selected]);
				if (draft.customText.value.trim()) custom.set(question.id, draft.customText.value.trim());
			}
			const data = buildFormData(this.formQuestions ?? [], selected, custom);
			const score: Record<string, string | number | string[] | boolean> = {};
			for (const [key, value] of Object.entries(data)) {
				if (value !== undefined) score[key] = value as string | number | string[] | boolean;
			}
			this.destroy();
			this.askOptions.onData(score);
			return;
		}
		const answers: AskAnswer[] = this.questions.map((question) => {
			const draft = this.draft(question);
			const customInput = draft.customText.value.trim();
			const answer: AskAnswer = { id: question.id, selectedOptions: [...draft.selected] };
			if (customInput) answer.customInput = customInput;
			return answer;
		});
		this.destroy();
		this.askOptions.onAnswers(answers);
	}

	private cancel(): void {
		if (this.responded || this.closed) return;
		this.responded = true;
		this.closed = true;
		this.destroy();
		this.askOptions.onCancel();
	}

	protected requestClose(): void {
		this.cancel();
	}

	// ── отрисовка ────────────────────────────────────────────────────────────

	protected render(): void {
		if (this.closed) return;
		const question = this.questions[this.index];
		const width = this.innerWidth;
		this.setCloseLabel(this.isReview() ? "[Esc cancel]" : "[Esc skip]");
		this.renderHeader();
		if (this.isReview()) {
			this.renderReview();
			return;
		}
		if (!question) {
			const rows: RowView[] = wrapText("No questions in this ask request.", width).map((line) => ({
				parts: [{ text: line, fg: this.theme.muted }],
			}));
			if (this.parseError) {
				for (const line of wrapText(this.parseError, width)) {
					rows.push({ parts: [{ text: line, fg: this.theme.warn }] });
				}
			}
			this.setRows(rows);
			this.setFooter("Esc cancel");
			return;
		}
		const total = listTotal(question);
		this.cursor = Math.min(this.cursor, Math.max(0, total - 1));
		const desired = this.desiredHeight(question);
		this.setBodyHeight(desired);
		const questionRows = this.questionRows(question, width);
		const counts = this.optionLineCounts(question, width);
		const bottomHeight = this.descriptionHeight(question, width);
		const visible = Math.max(1, desired - questionRows.length - bottomHeight);
		if (this.cursor < this.scroll) this.scroll = this.cursor;
		let usedLines = 0;
		for (let index = this.scroll; index <= this.cursor; index += 1) usedLines += counts[index] ?? 0;
		while (this.scroll < this.cursor && usedLines > visible) {
			usedLines -= counts[this.scroll] ?? 0;
			this.scroll += 1;
		}
		this.scroll = Math.max(0, Math.min(this.scroll, Math.max(0, total - 1)));

		const rows: RowView[] = [...questionRows];

		if (isFreeText(question)) {
			const draft = this.draft(question);
			const { before, after } = draft.customText.split();
			rows.push({
				parts: [
					{ text: "> ", fg: this.theme.accent, bold: true },
					{ text: before, fg: this.theme.fg },
					{ text: "▏", fg: this.theme.accent },
					{ text: after, fg: this.theme.fg },
				],
				onPress: () => this.render(),
			});
			if (draft.customText.value.length === 0 && question.placeholder) {
				rows.push({ parts: [{ text: `  ${question.placeholder}`, fg: this.theme.dim }], flat: true });
			}
			this.setRows(rows);
			this.setPreviewRows(this.previewRows(question, undefined));
			this.setFooter("Type an answer · Enter submit · Esc cancel");
			this.setFooterRight(this.footerRight());
			return;
		}

		let listLines = 0;
		for (let optionIndex = this.scroll; optionIndex < total && listLines < visible; optionIndex += 1) {
			const selected = optionIndex === this.cursor;
			const baseParts =
				optionIndex < question.options.length
					? this.optionParts(question, question.options[optionIndex]!, optionIndex, selected, width)
					: this.otherParts(question, selected, width);
			for (const parts of wrapParts(baseParts, width)) {
				if (listLines >= visible) break;
				rows.push({
					parts,
					selected,
					onPress: () => {
						this.cursor = optionIndex;
						if (optionIndex < question.options.length) this.activateCursor(question, false);
						else this.openCustom(question);
					},
				});
				listLines += 1;
			}
		}
		const current = this.cursor < question.options.length ? question.options[this.cursor] : undefined;
		if (this.mode === "custom" || this.mode === "note") {
			rows.push(this.inputRow());
		} else {
			const descriptionRows = this.descriptionRows(question, current, width);
			rows.push(...descriptionRows.slice(0, this.descriptionHeight(question, width)));
		}
		this.setRows(rows);
		this.setPreviewRows(this.previewRows(question, current));
		this.setFooter(this.askFooterText(question));
		this.setFooterRight(this.footerRight());
	}

	private renderHeader(): void {
		if (this.questions.length <= 1) {
			const question = this.questions[0];
			this.header.content = this.styledTitle("Ask", question?.multi ? "multi-select" : "choose one");
			this.subtitleText.content = "";
			this.subtitleText.visible = false;
			return;
		}
		const parts = [] as { text: string; fg: string; bold?: boolean }[];
		this.tabRanges = [];
		let column = 0;
		for (let index = 0; index <= this.questions.length; index += 1) {
			const review = index === this.questions.length;
			const active = index === this.index;
			const question = this.questions[index];
			const done = question ? isAnswered(this.draft(question), question) : false;
			const label = review ? "Submit" : `${index + 1}. ${question?.header || question?.question || "Question"}`;
			const text = `${!active && done ? "✓ " : ""}${label}`;
			if (index > 0) {
				parts.push({ text: "   ", fg: this.theme.dim });
				column += 3;
			}
			const color = active ? this.theme.accent : done && !review ? this.theme.success : this.theme.muted;
			parts.push({ text, fg: color, bold: active });
			this.tabRanges.push({ start: column, end: column + text.length, index });
			column += text.length;
		}
		this.header.content = this.styledParts(parts);
		this.subtitleText.content = "";
		this.subtitleText.visible = false;
		this.header.onMouseDown = (event: MouseEvent) => this.onHeaderClick(event);
	}

	private onHeaderClick(event: MouseEvent): void {
		const column = event.x - Number(this.root.left ?? 0) - 1;
		const range = this.tabRanges.find((entry) => column >= entry.start && column < entry.end);
		if (!range) return;
		this.index = range.index;
		this.cursor = 0;
		this.scroll = 0;
		this.mode = "list";
		this.buffer.clear();
		this.render();
	}

	private renderReview(): void {
		const width = Math.max(1, this.innerWidth);
		const max = Math.max(4, Math.floor(this.renderer.height * 0.48) - 4);
		const rows: RowView[] = [
			{ parts: [{ text: "Review answers & submit", fg: this.theme.fg, bold: true }], flat: true, background: this.theme.bg },
		];
		this.questions.forEach((question, index) => {
			const labels = answerLabels(this.draft(question), question);
			const selected = index === this.cursor;
			const parts: Part[] = [
				{ text: selected ? "▸ " : "  ", fg: this.theme.accent },
				{ text: `${question.header || `Q${index + 1}`}: `, fg: this.theme.muted },
				{ text: labels.join(", ") || "(none selected)", fg: this.theme.fg },
				...(this.draft(question).note.value
					? [{ text: `  · note: ${this.draft(question).note.value}`, fg: this.theme.muted }]
					: []),
			];
			for (const lineParts of wrapParts(parts, width, { continuationIndent: 2 })) {
				rows.push({
					parts: lineParts,
					selected,
					onPress: () => {
						this.index = index;
						this.mode = "list";
						this.render();
					},
				});
			}
		});
		const desired = Math.min(max, Math.max(rows.length, this.questions.length + 2));
		this.setBodyHeight(desired);
		this.setRows(rows.slice(0, desired));
		this.setPreviewRows([
			{ parts: [{ text: "Ready to send", fg: this.theme.accent, bold: true }] },
			{ parts: [{ text: `Press Enter to send all ${this.questions.length} answers back to the model.`, fg: this.theme.fg }] },
			{ parts: [{ text: "Click a row to adjust it.", fg: this.theme.muted }] },
		]);
		this.setFooter("Enter submit answers · ← back · Esc cancel");
		this.setFooterRight(`${this.questions.length}/${this.questions.length}`);
	}

	private questionRows(question: SheetQuestion, width: number): RowView[] {
		const parts: Part[] = [{ text: question.question, fg: this.theme.fg, bold: true }];
		return wrapParts(parts, width).map((lineParts) => ({
			parts: lineParts,
			flat: true,
			background: this.theme.bg,
		}));
	}

	private optionParts(question: SheetQuestion, option: SheetOption, index: number, selected: boolean, width: number): Part[] {
		const draft = this.draft(question);
		const checked = draft.selected.has(option.value);
		const marker = question.multi ? `[${checked ? "✓" : " "}]` : `${index + 1}.`;
		const parts: Part[] = [
			{ text: selected ? "▸ " : "  ", fg: this.theme.accent },
			{ text: marker, fg: checked ? this.theme.success : this.theme.dim },
			{ text: ` ${option.displayLabel ?? option.label}`, fg: this.theme.fg },
		];
		if (option.recommended) {
			const used = parts.reduce((sum, part) => sum + part.text.length, 0);
			parts.push({ text: padEnd("", Math.max(1, width - used - 11)), fg: this.theme.bg });
			parts.push({ text: "recommended", fg: this.theme.success });
		}
		return parts;
	}

	private otherParts(question: SheetQuestion, selected: boolean, width: number): Part[] {
		const draft = this.draft(question);
		const custom = draft.customText.value;
		const marker = question.multi ? `[${custom ? "✓" : " "}]` : `${question.options.length + 1}.`;
		const parts: Part[] = [
			{ text: selected ? "▸ " : "  ", fg: this.theme.accent },
			{ text: marker, fg: this.theme.dim },
			{ text: ` ${OTHER}`, fg: this.theme.fg },
		];
		if (custom) {
			const used = parts.reduce((sum, part) => sum + part.text.length, 0);
			parts.push({ text: padEnd("", Math.max(1, width - used - Math.min(24, custom.length + 2))), fg: this.theme.bg });
			parts.push({ text: `"${custom}"`, fg: this.theme.inlineCode });
		}
		return parts;
	}

	private optionLineCounts(question: SheetQuestion, width: number): number[] {
		const counts = question.options.map(
			(option, index) => wrapParts(this.optionParts(question, option, index, false, width), width).length,
		);
		if (question.other) counts.push(wrapParts(this.otherParts(question, false, width), width).length);
		return counts;
	}

	private inputRow(): RowView {
		const label = this.mode === "note" ? "note:" : ">";
		const placeholder =
			this.mode === "note"
				? "Optional clarification for this choice…"
				: "Type custom answer and press Enter…";
		const empty = this.buffer.value.length === 0;
		const { before, after } = this.buffer.split();
		return {
			parts: [
				{ text: "  ", fg: this.theme.bg },
				{ text: `${label} `, fg: this.theme.accent, bold: true },
				...(empty
					? [
							{ text: placeholder, fg: this.theme.dim },
							{ text: "▏", fg: this.theme.accent },
						]
					: [
							{ text: before, fg: this.theme.fg },
							{ text: "▏", fg: this.theme.accent },
							{ text: after, fg: this.theme.fg },
						]),
			],
			background: this.theme.bg,
			flat: true,
		};
	}

	private descriptionRows(_question: SheetQuestion, option: SheetOption | undefined, width: number): RowView[] {
		if (this.split) return [{ parts: [], flat: true, background: this.theme.bg }];
		const description = option?.description;
		if (!description) return [{ parts: [], flat: true, background: this.theme.bg }];
		return wrapLabeledText("  ", description, width, 2).map((line) => ({
			parts: [{ text: line, fg: this.theme.muted }],
			flat: true,
			background: this.theme.bg,
		}));
	}

	private descriptionHeight(_question: SheetQuestion, width: number): number {
		if (this.split) return 1;
		let height = 1;
		for (const option of _question.options) {
			if (!option.description) continue;
			height = Math.max(height, wrapLabeledText("  ", option.description, width, 2).length);
		}
		return height;
	}

	private previewRows(question: SheetQuestion, option: SheetOption | undefined): RowView[] {
		if (!option) {
			if (!question.other && !isFreeText(question)) return [];
			const rows: RowView[] = [{ parts: [{ text: OTHER, fg: this.theme.accent, bold: true }], flat: true }];
			this.pushWrapped(rows, "Enter your own answer directly instead of picking a preset option.", this.theme.fg);
			return rows;
		}
		const previewWidth = this.previewWidth();
		const rows: RowView[] = [];
		const titleParts: Part[] = [{ text: option.displayLabel ?? option.label, fg: this.theme.accent, bold: true }];
		for (const lineParts of wrapParts(titleParts, previewWidth)) {
			rows.push({ parts: lineParts, flat: true });
		}
		const reason = option.reason;
		if (option.recommended) {
			this.pushWrapped(rows, reason ? `★ Recommended: ${reason}` : "★ Recommended", this.theme.success);
		}
		if (option.description) this.pushWrapped(rows, option.description, this.theme.fg);
		if (option.preview) {
			for (const raw of option.preview.split(/\r?\n/)) {
				for (const line of wrapText(raw, Math.max(1, previewWidth - 2))) {
					rows.push({
						parts: [
							{ text: "│ ", fg: this.theme.rule },
							{ text: line, fg: this.theme.codeBlock },
						],
						flat: true,
					});
				}
			}
		}
		const note = this.draft(question).note.value;
		if (note) this.pushWrapped(rows, `Note: ${note}`, this.theme.fg);
		return rows;
	}

	private previewWidth(): number {
		const total = typeof this.root.width === "number" ? this.root.width : this.renderer.width;
		return Math.max(12, Math.floor(total * 0.44) - 5);
	}

	private pushWrapped(rows: RowView[], text: string, fg: string): void {
		for (const line of wrapText(text, this.previewWidth())) {
			rows.push({ parts: [{ text: line, fg }], flat: true });
		}
	}

	private askFooterText(question: SheetQuestion): string {
		if (this.mode === "custom" || this.mode === "note") return "Enter confirm · Esc back";
		if (question.multi) return "Space toggle · Enter confirm · ↑/↓ move · n note · Esc skip";
		return "↑/↓ move · 1-9 quick pick · Enter confirm · n note · Esc skip";
	}

	private footerRight(): string {
		if (this.questions.length <= 1) return "ask";
		if (this.isReview()) return `${this.questions.length}/${this.questions.length}`;
		return `Q${this.index + 1}/${this.questions.length}`;
	}

	private desiredHeight(question: SheetQuestion): number {
		const max = Math.max(4, Math.floor(this.renderer.height * 0.48) - 4);
		const width = Math.max(1, this.innerWidth);
		const questionHeight = wrapParts([{ text: question.question, fg: this.theme.fg, bold: true }], width).length;
		if (isFreeText(question)) return Math.min(questionHeight + 2, max);
		const optionHeight = this.optionLineCounts(question, width).reduce((sum, count) => sum + count, 0);
		const listHeight = questionHeight + optionHeight + this.descriptionHeight(question, width);
		if (!this.split) return Math.min(listHeight, max);
		let previewMax = question.other || isFreeText(question) ? this.previewRows(question, undefined).length : 0;
		for (const option of question.options) {
			previewMax = Math.max(previewMax, this.previewRows(question, option).length);
		}
		return Math.min(Math.max(listHeight, previewMax), max);
	}

	private styledParts(parts: readonly { text: string; fg: string; bold?: boolean }[]) {
		return styled(parts);
	}

	private styledTitle(title: string, subtitle: string) {
		return styled([
			{ text: title, fg: this.theme.fg, bold: true },
			{ text: `  ${subtitle}`, fg: this.theme.muted },
		]);
	}
}
