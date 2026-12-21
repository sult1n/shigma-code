/**
 * Небольшой переиспользуемый редактор одной/нескольких строк для инпут-окон
 * (не для главного композера: там Textarea).
 *
 * Курсор хранится как смещение в code points (`Array.from`), поэтому
 * суррогатные пары и прочие не-ASCII символы не разрезаются пополам.
 *
 * Семантика (одинаково предсказуема для всех модалок):
 *  - Left/Right — на code point; Ctrl+Left/Right и Alt+B/F — по словам
 *    (слово — последовательность не-пробельных символов; пробел/перевод
 *    строки разделяют слова).
 *  - Home/End — начало/конец текущей строки (в однострочном поле = всего
 *    текста); Ctrl+A/Ctrl+E — начало/конец всего текста.
 *  - Ctrl+W / Alt+Backspace — удалить слово назад.
 *  - Ctrl+U — удалить от курсора до начала текущей строки (в однострочном
 *    поле — до начала текста), НЕ трогая перевод строки перед строкой.
 *  - Ctrl+K — удалить от курсора до конца текущей строки (в однострочном
 *    поле — до конца текста), НЕ трогая перевод строки после строки.
 *  - Backspace/Delete — по одному code point до/после курсора.
 *  - В multiline-режиме обычный Enter/Shift+Enter вставляет `\n` в позицию
 *    курсора; Ctrl+Enter/Alt+Enter помощник не обрабатывает (false), чтобы
 *    модалка могла сабмитить.
 *  - Печатный ввод и `insert()` (paste) вставляются в позицию курсора.
 *  - Ctrl-хоткеи понимают русскую раскладку через `shortcutKeyName`.
 *
 * `handleKey` возвращает true только если клавиша обработана; иначе модалка
 * может применить свою навигацию/обработчик (Esc, Enter-сабмит, up/down и т.п.).
 */
import { shortcutKeyName } from "./keyboard.ts";

export type LineKeyLike = {
	name?: string;
	sequence?: string;
	ctrl?: boolean;
	meta?: boolean;
	option?: boolean;
	shift?: boolean;
	super?: boolean;
};

export type LineInputOptions = {
	multiline?: boolean;
	/** Начальная позиция курсора в code points; по умолчанию в конце текста. */
	cursor?: number | "start" | "end";
};

const CONTROL_CHAR = /[\u0000-\u001f\u007f]/;

function clampCursor(length: number, index: number): number {
	if (!Number.isFinite(index)) return length;
	return Math.max(0, Math.min(length, Math.trunc(index)));
}

function isPrintableSequence(sequence: string): boolean {
	if (!sequence) return false;
	if (sequence.startsWith("\x1b")) return false;
	return !CONTROL_CHAR.test(sequence);
}

export class LineInput {
	readonly multiline: boolean;
	private chars: string[];
	private index: number;

	constructor(initial = "", options: LineInputOptions = {}) {
		this.multiline = options.multiline === true;
		this.chars = Array.from(initial);
		const cursor = options.cursor ?? "end";
		this.index =
			cursor === "start" ? 0 : cursor === "end" ? this.chars.length : clampCursor(this.chars.length, cursor);
	}

	/** Текущее значение целиком. */
	get value(): string {
		return this.chars.join("");
	}

	set value(next: string) {
		this.setValue(next, "end");
	}

	/** Позиция курсора в code points (0..длина). */
	get cursor(): number {
		return this.index;
	}

	set cursor(index: number) {
		this.index = clampCursor(this.chars.length, index);
	}

	setValue(value: string, cursor: number | "start" | "end" = "end"): void {
		this.chars = Array.from(value);
		this.index =
			cursor === "start" ? 0 : cursor === "end" ? this.chars.length : clampCursor(this.chars.length, cursor);
	}

	clear(): void {
		this.chars = [];
		this.index = 0;
	}

	/** Вставить текст в позицию курсора и оставить курсор после вставленного. */
	insert(text: string): void {
		if (!text) return;
		const inserted = Array.from(text);
		this.chars.splice(this.index, 0, ...inserted);
		this.index += inserted.length;
	}

	moveToStart(): void {
		this.index = 0;
	}

	moveToEnd(): void {
		this.index = this.chars.length;
	}

	moveLeft(): void {
		if (this.index > 0) this.index -= 1;
	}

	moveRight(): void {
		if (this.index < this.chars.length) this.index += 1;
	}

	moveHome(): void {
		this.index = this.multiline ? this.lineStartIndex() : 0;
	}

	moveEnd(): void {
		this.index = this.multiline ? this.lineEndIndex() : this.chars.length;
	}

	moveWordLeft(): void {
		this.index = this.wordLeftIndex();
	}

	moveWordRight(): void {
		this.index = this.wordRightIndex();
	}

	deleteBefore(): boolean {
		if (this.index <= 0) return false;
		this.chars.splice(this.index - 1, 1);
		this.index -= 1;
		return true;
	}

	deleteAfter(): boolean {
		if (this.index >= this.chars.length) return false;
		this.chars.splice(this.index, 1);
		return true;
	}

	deleteWordBackward(): boolean {
		const start = this.wordLeftIndex();
		if (start === this.index) return false;
		this.chars.splice(start, this.index - start);
		this.index = start;
		return true;
	}

	deleteToLineStart(): boolean {
		const start = this.multiline ? this.lineStartIndex() : 0;
		if (start === this.index) return false;
		this.chars.splice(start, this.index - start);
		this.index = start;
		return true;
	}

	deleteToLineEnd(): boolean {
		const end = this.multiline ? this.lineEndIndex() : this.chars.length;
		if (end === this.index) return false;
		this.chars.splice(this.index, end - this.index);
		return true;
	}

	/**
	 * Разрез текста вокруг курсора. `mask` заменяет каждый code point на `•`
	 * (для секретного ввода), сохраняя позицию курсора.
	 */
	split(mask = false): { before: string; after: string } {
		const source = mask ? this.chars.map(() => "•") : this.chars;
		return {
			before: source.slice(0, this.index).join(""),
			after: source.slice(this.index).join(""),
		};
	}

	/** Номер строки (0-based) и колонка в code points. */
	lineColumn(): { line: number; column: number } {
		let line = 0;
		let column = 0;
		for (let i = 0; i < this.index; i += 1) {
			if (this.chars[i] === "\n") {
				line += 1;
				column = 0;
			} else {
				column += 1;
			}
		}
		return { line, column };
	}

	handleKey(key: LineKeyLike): boolean {
		const ctrl = key.ctrl === true;
		const alt = key.meta === true || key.option === true;
		const rawName = typeof key.name === "string" ? key.name : "";
		const name = shortcutKeyName(key.name);

		if (key.super === true) return false;

		if (ctrl && !alt) {
			if (name === "a") {
				this.moveToStart();
				return true;
			}
			if (name === "e") {
				this.moveToEnd();
				return true;
			}
			if (name === "w") {
				this.deleteWordBackward();
				return true;
			}
			if (name === "u") {
				this.deleteToLineStart();
				return true;
			}
			if (name === "k") {
				this.deleteToLineEnd();
				return true;
			}
			if (name === "left") {
				this.moveWordLeft();
				return true;
			}
			if (name === "right") {
				this.moveWordRight();
				return true;
			}
			if (name === "backspace") {
				this.deleteWordBackward();
				return true;
			}
			return false;
		}

		if (alt && !ctrl) {
			if (name === "backspace") {
				this.deleteWordBackward();
				return true;
			}
			if (name === "b" || name === "left") {
				this.moveWordLeft();
				return true;
			}
			if (name === "f" || name === "right") {
				this.moveWordRight();
				return true;
			}
			return false;
		}

		if (ctrl && alt) return false;

		if (name === "left") {
			this.moveLeft();
			return true;
		}
		if (name === "right") {
			this.moveRight();
			return true;
		}
		if (name === "home") {
			this.moveHome();
			return true;
		}
		if (name === "end") {
			this.moveEnd();
			return true;
		}
		if (name === "backspace") {
			this.deleteBefore();
			return true;
		}
		if (name === "delete") {
			this.deleteAfter();
			return true;
		}
		if (name === "return" || name === "enter" || name === "linefeed") {
			if (!this.multiline) return false;
			this.insert("\n");
			return true;
		}
		if (
			name === "escape" ||
			name === "tab" ||
			name === "up" ||
			name === "down" ||
			name === "pageup" ||
			name === "pagedown"
		) {
			return false;
		}

		if (name === "space") {
			this.insert(" ");
			return true;
		}

		const sequence = typeof key.sequence === "string" ? key.sequence : "";
		if (sequence) {
			if (!isPrintableSequence(sequence)) return false;
			this.insert(sequence);
			return true;
		}
		// Синтетические события без sequence (unit-тесты/некоторые терминалы).
		if (rawName.length === 1 && isPrintableSequence(rawName)) {
			this.insert(rawName);
			return true;
		}
		return false;
	}

	private isSpace(index: number): boolean {
		const char = this.chars[index];
		return char !== undefined && /\s/u.test(char);
	}

	private lineStartIndex(): number {
		let i = this.index;
		while (i > 0 && this.chars[i - 1] !== "\n") i -= 1;
		return i;
	}

	private lineEndIndex(): number {
		let i = this.index;
		while (i < this.chars.length && this.chars[i] !== "\n") i += 1;
		return i;
	}

	private wordLeftIndex(): number {
		let i = this.index;
		while (i > 0 && this.isSpace(i - 1)) i -= 1;
		while (i > 0 && !this.isSpace(i - 1)) i -= 1;
		return i;
	}

	private wordRightIndex(): number {
		let i = this.index;
		while (i < this.chars.length && this.isSpace(i)) i += 1;
		while (i < this.chars.length && !this.isSpace(i)) i += 1;
		return i;
	}
}
