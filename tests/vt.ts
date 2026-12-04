/**
 * VT100/ANSI screen emulation for PTY tests. Uses @xterm/headless instead of
 * grepping raw stdout, so assertions run against the final visible frame.
 */
import { createRequire } from "node:module";
import type * as Xterm from "@xterm/headless";

const { Terminal } = createRequire(import.meta.url)("@xterm/headless") as typeof Xterm;

export class Screen {
	readonly cols: number;
	readonly rows: number;
	private readonly linesValue: string[];

	constructor(lines: readonly string[], cols = 0, rows = 0) {
		this.linesValue = [...lines];
		this.cols = cols;
		this.rows = rows;
	}

	lines(): string[] {
		return [...this.linesValue];
	}

	find(needle: string, fromRow = 0): { row: number; col: number } | undefined {
		for (let row = fromRow; row < this.linesValue.length; row += 1) {
			const col = this.linesValue[row]!.indexOf(needle);
			if (col >= 0) return { row, col };
		}
		return undefined;
	}

	has(needle: string): boolean {
		return Boolean(this.find(needle));
	}

	text(): string {
		return this.linesValue.filter(Boolean).join("\n");
	}
}

export class VtScreen {
	readonly cols: number;
	readonly rows: number;
	private terminal: InstanceType<typeof Terminal>;
	private rawLength = 0;

	constructor(cols: number, rows: number) {
		this.cols = cols;
		this.rows = rows;
		this.terminal = this.create();
	}

	private create(): InstanceType<typeof Terminal> {
		return new Terminal({ cols: this.cols, rows: this.rows, allowProposedApi: true, scrollback: 2000 });
	}

	/** Feed only new bytes; returns the current visible frame. */
	async sync(raw: string): Promise<Screen> {
		if (raw.length < this.rawLength) {
			this.terminal.dispose();
			this.terminal = this.create();
			this.rawLength = 0;
		}
		const delta = raw.slice(this.rawLength);
		this.rawLength = raw.length;
		if (delta) {
			const { promise, resolve } = Promise.withResolvers<void>();
			this.terminal.write(delta, resolve);
			await promise;
		}
		return this.snapshot();
	}

	snapshot(): Screen {
		const buffer = this.terminal.buffer.active;
		const top = buffer.baseY;
		const lines: string[] = [];
		for (let row = 0; row < this.rows; row += 1) {
			lines.push(buffer.getLine(top + row)?.translateToString(true).replace(/\s+$/, "") ?? "");
		}
		return new Screen(lines, this.cols, this.rows);
	}

	dispose(): void {
		this.terminal.dispose();
	}
}
