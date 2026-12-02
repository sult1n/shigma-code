/**
 * Минимальный эмулятор экрана для PTY-тестов: позиционирование, очистка,
 * SGR игнорируется. Отдаёт сетку и координаты подстрок для кликов.
 */
export class Screen {
	private grid: string[][] = [];
	private row = 0;
	private col = 0;

	readonly cols: number;
	readonly rows: number;

	constructor(cols: number, rows: number) {
		this.cols = cols;
		this.rows = rows;
	}

	private ensure(row: number, col: number): void {
		while (this.grid.length <= row) this.grid.push([]);
		const line = this.grid[row]!;
		while (line.length <= col) line.push(" ");
	}

	write(text: string): void {
		let index = 0;
		while (index < text.length) {
			const char = text[index]!;
			if (char === "\x1b") {
				index = this.escape(text, index);
				continue;
			}
			if (char === "\r") {
				this.col = 0;
				index += 1;
				continue;
			}
			if (char === "\n") {
				this.row = Math.min(this.rows - 1, this.row + 1);
				index += 1;
				continue;
			}
			if (char === "\b") {
				this.col = Math.max(0, this.col - 1);
				index += 1;
				continue;
			}
			if (char >= " " || char > "\u007f") {
				if (this.row < this.rows && this.col < this.cols) {
					this.ensure(this.row, this.col);
					this.grid[this.row]![this.col] = char;
					this.col += 1;
				}
				index += 1;
				continue;
			}
			index += 1;
		}
	}

	private escape(text: string, start: number): number {
		const next = text[start + 1];
		if (next === "[") {
			const match = /^\x1b\[([0-9;?]*)([A-Za-z])/.exec(text.slice(start));
			if (!match) return start + 1;
			const params = match[1] ?? "";
			const command = match[2]!;
			const numbers = params
				.split(";")
				.map((value) => Number.parseInt(value, 10))
				.filter((value) => Number.isFinite(value));
			switch (command) {
				case "H":
				case "f":
					this.row = Math.max(0, (numbers[0] ?? 1) - 1);
					this.col = Math.max(0, (numbers[1] ?? 1) - 1);
					break;
				case "A":
					this.row = Math.max(0, this.row - (numbers[0] ?? 1));
					break;
				case "B":
					this.row = Math.min(this.rows - 1, this.row + (numbers[0] ?? 1));
					break;
				case "C":
					this.col = Math.min(this.cols - 1, this.col + (numbers[0] ?? 1));
					break;
				case "D":
					this.col = Math.max(0, this.col - (numbers[0] ?? 1));
					break;
				case "G":
					this.col = Math.max(0, (numbers[0] ?? 1) - 1);
					break;
				case "K": {
					this.ensure(this.row, 0);
					const line = this.grid[this.row]!;
					line.length = Math.min(line.length, this.col);
					break;
				}
				case "J":
					if ((numbers[0] ?? 0) >= 2) this.grid = [];
					break;
				default:
					break;
			}
			return start + match[0].length;
		}
		if (next === "]") {
			const end = text.indexOf("\x07", start);
			const st = text.indexOf("\x1b\\", start);
			const stop = end === -1 ? st : st === -1 ? end : Math.min(end, st);
			if (stop === -1) return text.length;
			return stop + (text[stop] === "\x07" ? 1 : 2);
		}
		if (next === "P") {
			const st = text.indexOf("\x1b\\", start);
			return st === -1 ? text.length : st + 2;
		}
		return start + 2;
	}

	lines(): string[] {
		return this.grid.map((line) => line.join("").replace(/\s+$/, ""));
	}

	find(needle: string, fromRow = 0): { row: number; col: number } | undefined {
		for (let row = fromRow; row < this.grid.length; row += 1) {
			const text = (this.grid[row] ?? []).join("");
			const col = text.indexOf(needle);
			if (col >= 0) return { row, col };
		}
		return undefined;
	}

	has(needle: string): boolean {
		return Boolean(this.find(needle));
	}
}
