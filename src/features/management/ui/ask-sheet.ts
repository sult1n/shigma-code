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
import { padEnd, styled } from "./styled.ts";
import { pasteText } from "../../../format/paste.ts";
import { shortcutKeyName } from "../../../format/keyboard.ts";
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
	customText: string;
	note: string;
};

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
	if (isFreeText(question)) return draft.customText.trim().length > 0;
	return draft.selected.size > 0 || draft.customText.trim().length > 0;
}

function answerLabels(draft: Draft, question: SheetQuestion): string[] {
	const labels = question.options
		.filter((option) => draft.selected.has(option.value))
		.map((option) => option.displayLabel ?? option.label);
	const custom = draft.customText.trim();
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
	private buffer = "";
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
			const draft: Draft = { selected: new Set(), customText: "", note: "" };
			if (isFreeText(question)) {
				draft.customText = question.initial ?? "";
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
				this.buffer = "";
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
			if (name === "backspace") {
				const draft = this.draft(question);
				draft.customText = draft.customText.slice(0, -1);
				this.render();
				return true;
			}
			if (!key.ctrl && !key.meta && !key.option && typeof key.sequence === "string" && key.sequence >= " ") {
				const draft = this.draft(question);
				draft.customText += key.sequence;
				this.render();
				return true;
			}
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
			this.openInput("note", this.draft(question).note);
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
			this.buffer += text;
			this.render();
			return true;
		}
		const question = this.questions[this.index];
		if (question && isFreeText(question)) {
			this.draft(question).customText += text;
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
			draft = { selected: new Set(), customText: "", note: "" };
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
		this.buffer = "";
		this.render();
	}

	private previousQuestion(): void {
		if (this.questions.length <= 1) return;
		this.index = Math.max(0, this.index - 1);
		this.cursor = 0;
		this.scroll = 0;
		this.mode = "list";
		this.buffer = "";
		this.render();
	}

	private openCustom(question: SheetQuestion): void {
		if (!question.other) return;
		this.openInput("custom", this.draft(question).customText);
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
		draft.customText = "";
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
		this.buffer = initial;
		this.render();
	}

	private handleInputKey(key: KeyEvent, question: SheetQuestion): boolean {
		const name = shortcutKeyName(key.name);
		if (name === "return" || name === "enter") {
			const wasCustom = this.mode === "custom";
			const draft = this.draft(question);
			const value = this.buffer.trim();
			if (wasCustom) {
				draft.customText = value;
				if (!question.multi) draft.selected.clear();
			} else {
				draft.note = value;
			}
			this.mode = "list";
			this.buffer = "";
			if (wasCustom && !question.multi) this.advance();
			else this.render();
			return true;
		}
		if (name === "escape") {
			this.mode = "list";
			this.buffer = "";
			this.render();
			return true;
		}
		if (name === "backspace") {
			this.buffer = this.buffer.slice(0, -1);
			this.render();
			return true;
		}
		if (name === "space" || key.sequence === " ") {
			this.buffer += " ";
			this.render();
			return true;
		}
		if (!key.ctrl && !key.meta && !key.option && typeof key.sequence === "string" && key.sequence.length === 1 && key.sequence >= " ") {
			this.buffer += key.sequence;
			this.render();
			return true;
		}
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
			this.buffer = "";
			this.render();
		}
	}

	private notesSnapshot(): Record<string, string> {
		const notes: Record<string, string> = {};
		for (const question of this.questions) {
			const note = this.draft(question).note.trim();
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
				if (draft.customText.trim()) custom.set(question.id, draft.customText.trim());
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
			const customInput = draft.customText.trim();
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
			const rows: RowView[] = [{ parts: [{ text: "No questions in this ask request.", fg: this.theme.muted }] }];
			if (this.parseError) rows.push({ parts: [{ text: this.parseError, fg: this.theme.warn }] });
			this.setRows(rows);
			this.setFooter("Esc cancel");
			return;
		}
		const total = listTotal(question);
		this.cursor = Math.min(this.cursor, Math.max(0, total - 1));
		const desired = this.desiredHeight(question);
		this.setBodyHeight(desired);
		const visible = Math.max(1, desired - 2);
		if (this.cursor < this.scroll) this.scroll = this.cursor;
		if (this.cursor >= this.scroll + visible) this.scroll = this.cursor - visible + 1;
		this.scroll = Math.max(0, Math.min(this.scroll, Math.max(0, total - visible)));

		const rows: RowView[] = [];
		rows.push({
			parts: [{ text: question.question, fg: this.theme.fg, bold: true }],
			flat: true,
			background: this.theme.bg,
		});

		if (isFreeText(question)) {
			const draft = this.draft(question);
			rows.push({
				parts: [
					{ text: "> ", fg: this.theme.accent, bold: true },
					{ text: draft.customText, fg: this.theme.fg },
					{ text: "▏", fg: this.theme.accent },
				],
				onPress: () => this.render(),
			});
			if (draft.customText.length === 0 && question.placeholder) {
				rows.push({ parts: [{ text: `  ${question.placeholder}`, fg: this.theme.dim }], flat: true });
			}
			this.setRows(rows);
			this.setPreviewRows(this.previewRows(question, undefined));
			this.setFooter("Type an answer · Enter submit · Esc cancel");
			this.setFooterRight(this.footerRight());
			return;
		}

		const listRows: RowView[] = [];
		for (let optionIndex = 0; optionIndex < total; optionIndex += 1) {
			const selected = optionIndex === this.cursor;
			if (optionIndex < question.options.length) {
				const option = question.options[optionIndex]!;
				listRows.push(this.optionRow(question, option, optionIndex, selected, width));
			} else {
				listRows.push(this.otherRow(question, selected, width));
			}
		}
		rows.push(...listRows.slice(this.scroll, this.scroll + visible));
		if (this.mode === "custom" || this.mode === "note") {
			rows.push(this.inputRow());
		} else {
			rows.push(this.descriptionRow(question, width));
		}
		this.setRows(rows);

		const current = this.cursor < question.options.length ? question.options[this.cursor] : undefined;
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
		this.buffer = "";
		this.render();
	}

	private renderReview(): void {
		const desired = Math.min(this.questions.length + 2, Math.max(4, Math.floor(this.renderer.height * 0.48) - 4));
		this.setBodyHeight(desired);
		const rows: RowView[] = [
			{ parts: [{ text: "Review answers & submit", fg: this.theme.fg, bold: true }], flat: true, background: this.theme.bg },
		];
		this.questions.forEach((question, index) => {
			const labels = answerLabels(this.draft(question), question);
			const selected = index === this.cursor;
			rows.push({
				parts: [
					{ text: selected ? "▸ " : "  ", fg: this.theme.accent },
					{ text: `${question.header || `Q${index + 1}`}: `, fg: this.theme.muted },
					{ text: labels.join(", ") || "(none selected)", fg: this.theme.fg },
					...(this.draft(question).note ? [{ text: `  · note: ${this.draft(question).note}`, fg: this.theme.muted }] : []),
				],
				selected,
				onPress: () => {
					this.index = index;
					this.mode = "list";
					this.render();
				},
			});
		});
		this.setRows(rows);
		this.setPreviewRows([
			{ parts: [{ text: "Ready to send", fg: this.theme.accent, bold: true }] },
			{ parts: [{ text: `Press Enter to send all ${this.questions.length} answers back to the model.`, fg: this.theme.fg }] },
			{ parts: [{ text: "Click a row to adjust it.", fg: this.theme.muted }] },
		]);
		this.setFooter("Enter submit answers · ← back · Esc cancel");
		this.setFooterRight(`${this.questions.length}/${this.questions.length}`);
	}

	private optionRow(question: SheetQuestion, option: SheetOption, index: number, selected: boolean, width: number): RowView {
		const draft = this.draft(question);
		const checked = draft.selected.has(option.value);
		const marker = question.multi ? `[${checked ? "✓" : " "}]` : `${index + 1}.`;
		const parts = [
			{ text: selected ? "▸ " : "  ", fg: this.theme.accent },
			{ text: marker, fg: checked ? this.theme.success : this.theme.dim },
			{ text: ` ${option.displayLabel ?? option.label}`, fg: this.theme.fg },
		];
		if (option.recommended) {
			const used = parts.reduce((sum, part) => sum + part.text.length, 0);
			parts.push({ text: padEnd("", Math.max(1, width - used - 11)) , fg: this.theme.bg });
			parts.push({ text: "recommended", fg: this.theme.success });
		}
		return {
			parts,
			selected,
			onPress: () => {
				this.cursor = index;
				this.activateCursor(question, false);
			},
		};
	}

	private otherRow(question: SheetQuestion, selected: boolean, width: number): RowView {
		const draft = this.draft(question);
		const marker = question.multi ? `[${draft.customText ? "✓" : " "}]` : `${question.options.length + 1}.`;
		const parts = [
			{ text: selected ? "▸ " : "  ", fg: this.theme.accent },
			{ text: marker, fg: this.theme.dim },
			{ text: ` ${OTHER}`, fg: this.theme.fg },
		];
		if (draft.customText) {
			const used = parts.reduce((sum, part) => sum + part.text.length, 0);
			parts.push({ text: padEnd("", Math.max(1, width - used - Math.min(24, draft.customText.length + 2))), fg: this.theme.bg });
			parts.push({ text: `"${draft.customText}"`, fg: this.theme.inlineCode });
		}
		return {
			parts,
			selected,
			onPress: () => {
				if (!question.other) return;
				this.cursor = question.options.length;
				this.openCustom(question);
			},
		};
	}

	private inputRow(): RowView {
		const label = this.mode === "note" ? "note:" : ">";
		const placeholder =
			this.mode === "note"
				? "Optional clarification for this choice…"
				: "Type custom answer and press Enter…";
		const value = this.buffer;
		return {
			parts: [
				{ text: "  ", fg: this.theme.bg },
				{ text: `${label} `, fg: this.theme.accent, bold: true },
				{ text: value, fg: this.theme.fg },
				...(value.length === 0 ? [{ text: placeholder, fg: this.theme.dim }] : []),
				{ text: "▏", fg: this.theme.accent },
			],
			background: this.theme.bg,
			flat: true,
		};
	}

	private descriptionRow(question: SheetQuestion, width: number): RowView {
		if (this.split) return { parts: [], flat: true, background: this.theme.bg };
		const option = this.cursor < question.options.length ? question.options[this.cursor] : undefined;
		const description = option?.description;
		if (!description) return { parts: [], flat: true, background: this.theme.bg };
		return {
			parts: [
				{ text: "  ", fg: this.theme.bg },
				{ text: padEnd(description, Math.max(1, width - 2)), fg: this.theme.muted },
			],
			flat: true,
			background: this.theme.bg,
		};
	}

	private previewRows(question: SheetQuestion, option: SheetOption | undefined): RowView[] {
		if (!option) {
			if (!question.other && !isFreeText(question)) return [];
			const rows: RowView[] = [{ parts: [{ text: OTHER, fg: this.theme.accent, bold: true }], flat: true }];
			this.pushWrapped(rows, "Enter your own answer directly instead of picking a preset option.", this.theme.fg);
			return rows;
		}
		const rows: RowView[] = [
			{ parts: [{ text: option.displayLabel ?? option.label, fg: this.theme.accent, bold: true }], flat: true },
		];
		const reason = option.reason;
		if (option.recommended) {
			this.pushWrapped(rows, reason ? `★ Recommended: ${reason}` : "★ Recommended", this.theme.success);
		}
		if (option.description) this.pushWrapped(rows, option.description, this.theme.fg);
		if (option.preview) {
			for (const line of option.preview.split("\n")) {
				rows.push({
					parts: [
						{ text: "│ ", fg: this.theme.rule },
						{ text: line, fg: this.theme.codeBlock },
					],
					flat: true,
				});
			}
		}
		const note = this.draft(question).note;
		if (note) this.pushWrapped(rows, `Note: ${note}`, this.theme.fg);
		return rows;
	}

	private pushWrapped(rows: RowView[], text: string, fg: string): void {
		const width = Math.max(12, Math.floor((this.renderer.width - 2) * 0.44) - 3);
		let line = "";
		for (const word of text.split(/\s+/).filter(Boolean)) {
			if (!line) {
				line = word;
			} else if (line.length + 1 + word.length <= width) {
				line += ` ${word}`;
			} else {
				rows.push({ parts: [{ text: line, fg }], flat: true });
				line = word;
			}
		}
		if (line) rows.push({ parts: [{ text: line, fg }], flat: true });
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
		if (isFreeText(question)) return Math.min(3, max);
		// question + options (and Other when allowed) + динамическая строка (description/input)
		const listHeight = 1 + listTotal(question) + 1;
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
