/**
 * PTY-харнесс для сквозных тестов настоящего `src/main.ts`.
 *
 * Процесс запускается через `script(1)` (настоящий псевдотерминал), а вывод
 * разбирается `@xterm/headless`: получаем реальную сетку, цвета ячеек и
 * историю OSC 52.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { Terminal } = require("@xterm/headless") as {
	Terminal: new (options: {
		cols: number;
		rows: number;
		allowProposedApi?: boolean;
		scrollback?: number;
		convertEol?: boolean;
	}) => {
		cols: number;
		rows: number;
		buffer: {
			active: {
				type: string;
				viewportY: number;
				length: number;
				cursorY: number;
				getLine(y: number):
					| {
							translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string;
							getCell(x: number, cell?: unknown): {
								getChars(): string;
								getBgColor(): number;
								isBgDefault(): boolean;
								isBgRGB(): boolean;
								isBgPalette(): boolean;
							};
					  }
					| undefined;
				getNullCell(): unknown;
			};
		};
		write(data: string, callback?: () => void): void;
		dispose(): void;
	};
};

const KEY_SEQUENCES: Record<string, string> = {
	enter: "\r",
	return: "\r",
	escape: "\x1b",
	esc: "\x1b",
	tab: "\t",
	"shift+tab": "\x1b[Z",
	"ctrl+c": "\x03",
	"ctrl+f": "\x06",
	"ctrl+o": "\x0f",
	"ctrl+t": "\x14",
	"alt+p": "\x1bp",
	"ctrl+u": "\x15",
	"ctrl+w": "\x17",
	"ctrl+a": "\x01",
	"ctrl+e": "\x05",
	"ctrl+k": "\x0b",
	up: "\x1b[A",
	down: "\x1b[B",
	left: "\x1b[D",
	right: "\x1b[C",
	pageup: "\x1b[5~",
	pagedown: "\x1b[6~",
	home: "\x1b[H",
	end: "\x1b[F",
	backspace: "\x7f",
	delete: "\x1b[3~",
	"ctrl+d": "\x04",
	space: " ",
};

export type BootOptions = {
	cols: number;
	rows: number;
	cwd: string;
	/** Масштаб задержек mock-сессии (1 = как в приложении). */
	delayScale?: number;
	extraEnv?: NodeJS.ProcessEnv;
};

export type PtySession = {
	readonly cols: number;
	readonly rows: number;
	key(name: string): Promise<void>;
	type(text: string): Promise<void>;
	click(col: number, row: number): Promise<void>;
	drag(startCol: number, startRow: number, endCol: number, endRow: number): Promise<void>;
	scroll(col: number, row: number, direction: "up" | "down"): Promise<void>;
	/** Перерисовать экран и вернуть строки (trimRight). */
	lines(): Promise<string[]>;
	/** Найти подстроку на экране (0-based row/col). */
	find(needle: string): Promise<{ row: number; col: number } | undefined>;
	waitFor(predicate: (lines: string[]) => boolean, timeoutMs?: number): Promise<string[]>;
	waitForText(needle: string, timeoutMs?: number): Promise<string[]>;
	/** Все расшифрованные payload'ы OSC 52 в порядке появления. */
	osc52(): string[];
	raw(): string;
	/** Цвет фона ячейки (0xRRGGBB) или undefined. */
	bgAt(row: number, col: number): Promise<number | undefined>;
	/** Сколько ячеек строки имеют заданный фон. */
	bgCount(row: number, color: number): Promise<number>;
	close(): Promise<void>;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function startPty(options: BootOptions): PtySession {
	const cols = options.cols;
	const rows = options.rows;
	const configRoot = mkdtempSync(join(tmpdir(), "shigma-e2e-"));
	const appLine = `stty rows ${rows} cols ${cols} 2>/dev/null; node --experimental-ffi --experimental-strip-types src/main.ts --mock --cwd ${options.cwd}`;
	const child: ChildProcess = spawn("script", ["-qf", "/dev/null", "-c", appLine], {
		cwd: options.cwd,
		// Своя process group: close() убивает и `script`, и дочерний node,
		// иначе mock-процессы остаются сиротами и копят память.
		detached: true,
		env: {
			...process.env,
			TERM: "xterm-256color",
			COLORTERM: "truecolor",
			XDG_CONFIG_HOME: configRoot,
			SHIGMA_MOCK_DELAY_SCALE: String(options.delayScale ?? 0.1),
			...options.extraEnv,
		},
		stdio: ["pipe", "pipe", "pipe"],
	});

	let output = "";
	child.stdout?.setEncoding("utf8");
	child.stdout?.on("data", (chunk: string) => {
		output += chunk;
	});
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		output += chunk;
	});

	const terminal = new Terminal({
		cols,
		rows,
		allowProposedApi: true,
		scrollback: 4000,
		convertEol: false,
	});
	let fed = 0;

	async function refresh(): Promise<void> {
		if (output.length > fed) {
			const chunk = output.slice(fed);
			fed = output.length;
			await new Promise<void>((resolve) => terminal.write(chunk, () => resolve()));
		}
	}

	async function lines(): Promise<string[]> {
		await refresh();
		const buffer = terminal.buffer.active;
		const result: string[] = [];
		for (let row = 0; row < rows; row += 1) {
			const line = buffer.getLine(buffer.viewportY + row);
			result.push(line ? line.translateToString(true) : "");
		}
		return result;
	}

	async function find(needle: string): Promise<{ row: number; col: number } | undefined> {
		const screen = await lines();
		for (let row = 0; row < screen.length; row += 1) {
			const col = screen[row]!.indexOf(needle);
			if (col >= 0) return { row, col };
		}
		return undefined;
	}

	async function waitFor(predicate: (lines: string[]) => boolean, timeoutMs = 25_000): Promise<string[]> {
		const started = Date.now();
		for (;;) {
			const screen = await lines();
			if (predicate(screen)) return screen;
			if (Date.now() - started > timeoutMs) {
				throw new Error(`timeout; screen:\n${screen.map((line, index) => `${String(index).padStart(2)} |${line}`).join("\n")}`);
			}
			await sleep(100);
		}
	}

	const session: PtySession = {
		cols,
		rows,
		async key(name) {
			const sequence = KEY_SEQUENCES[name] ?? (name.length === 1 ? name : undefined);
			if (!sequence) throw new Error(`unknown key ${name}`);
			child.stdin?.write(sequence);
			await sleep(90);
		},
		async type(text) {
			for (const char of text) {
				child.stdin?.write(char);
				await sleep(100);
			}
			await sleep(150);
		},
		async click(col, row) {
			child.stdin?.write(`\x1b[<0;${col};${row}M`);
			await sleep(40);
			child.stdin?.write(`\x1b[<0;${col};${row}m`);
			await sleep(250);
		},
		async drag(startCol, startRow, endCol, endRow) {
			child.stdin?.write(`\x1b[<0;${startCol};${startRow}M`);
			await sleep(50);
			const midCol = Math.round((startCol + endCol) / 2);
			const midRow = Math.round((startRow + endRow) / 2);
			child.stdin?.write(`\x1b[<32;${midCol};${midRow}M`);
			await sleep(50);
			child.stdin?.write(`\x1b[<32;${endCol};${endRow}M`);
			await sleep(50);
			child.stdin?.write(`\x1b[<0;${endCol};${endRow}m`);
			await sleep(350);
		},
		async scroll(col, row, direction) {
			const button = direction === "up" ? 64 : 65;
			child.stdin?.write(`\x1b[<${button};${col};${row}M`);
			await sleep(200);
		},
		lines,
		find,
		waitFor,
		waitForText(needle, timeoutMs) {
			return waitFor((screen) => screen.some((line) => line.includes(needle)), timeoutMs);
		},
		osc52() {
			const payloads: string[] = [];
			const regex = /\x1b\]52;[cps];([A-Za-z0-9+/=]+)\x07/g;
			for (const match of output.matchAll(regex)) payloads.push(Buffer.from(match[1]!, "base64").toString("utf8"));
			return payloads;
		},
		raw() {
			return output;
		},
		async bgAt(row, col) {
			await refresh();
			const buffer = terminal.buffer.active;
			const line = buffer.getLine(buffer.viewportY + row);
			const cell = line?.getCell(col, buffer.getNullCell()) as
				| { getBgColor(): number; isBgDefault(): boolean }
				| undefined;
			if (!cell || cell.isBgDefault()) return undefined;
			return cell.getBgColor();
		},
		async bgCount(row, color) {
			await refresh();
			const buffer = terminal.buffer.active;
			const line = buffer.getLine(buffer.viewportY + row);
			const nullCell = buffer.getNullCell();
			let count = 0;
			for (let col = 0; col < cols; col += 1) {
				const cell = line?.getCell(col, nullCell) as
					| { getBgColor(): number; isBgDefault(): boolean }
					| undefined;
				if (cell && !cell.isBgDefault() && cell.getBgColor() === color) count += 1;
			}
			return count;
		},
		async close() {
			const killGroup = (signal: NodeJS.Signals): void => {
				if (!child.pid) return;
				// `script` создаёт дочернюю сессию; её лидер — прямой ребёнок script.
				try {
					const children = readFileSync(`/proc/${child.pid}/task/${child.pid}/children`, "utf8")
						.trim()
						.split(/\s+/)
						.filter(Boolean);
					for (const pid of children) {
						const value = Number(pid);
						try {
							process.kill(-value, signal);
						} catch {
							try {
								process.kill(value, signal);
							} catch {
								// уже завершился
							}
						}
					}
				} catch {
					// /proc недоступен или процесс уже завершился
				}
				try {
					process.kill(-child.pid, signal);
				} catch {
					// группа уже завершилась
				}
			};
			killGroup("SIGTERM");
			child.stdin?.end();
			await new Promise<void>((resolve) => {
				const timer = setTimeout(() => {
					killGroup("SIGKILL");
					child.kill("SIGKILL");
					resolve();
				}, 600);
				timer.unref?.();
				child.once("exit", () => {
					clearTimeout(timer);
					// `script` мог выйти раньше дочернего node — добиваем группу.
					killGroup("SIGKILL");
					resolve();
				});
				killGroup("SIGTERM");
			});
			terminal.dispose();
			rmSync(configRoot, { recursive: true, force: true });
		},
	};
	return session;
}

export { sleep };
