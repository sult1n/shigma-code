/**
 * PTY-харнесс для сквозных тестов настоящего `src/main.ts`.
 *
 * Процесс запускается через `script(1)` (настоящий псевдотерминал), а вывод
 * разбирается `@xterm/headless`: получаем реальную сетку, цвета ячеек и
 * историю OSC 52.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, readlinkSync, rmSync } from "node:fs";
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
								getFgColor(): number;
								isFgDefault(): boolean;
								isFgRGB(): boolean;
								isFgPalette(): boolean;
							};
					  }
					| undefined;
				getNullCell(): unknown;
			};
		};
		write(data: string, callback?: () => void): void;
		resize(cols: number, rows: number): void;
		dispose(): void;
	};
};

const KEY_SEQUENCES: Record<string, string> = {
	enter: "\r",
	return: "\r",
	escape: "\x1b",
	esc: "\x1b",
	"shift+escape": "\x1b[27;2u",
	"shift+esc": "\x1b[27;2u",
	tab: "\t",
	"shift+tab": "\x1b[Z",
	"ctrl+c": "\x03",
	"ctrl+v": "\x16",
	"ctrl+f": "\x06",
	"ctrl+o": "\x0f",
	"ctrl+t": "\x14",
	"ctrl+h": "\x1b[104;5u",
	"alt+p": "\x1bp",
	"alt+shift+p": "\x1b[112;4u",
	"alt+enter": "\x1b[13;3u",
	"ctrl+enter": "\x1b[13;5u",
	"alt+up": "\x1b[1;3A",
	"ctrl+up": "\x1b[1;5A",
	"ctrl+down": "\x1b[1;5B",
	"ctrl+u": "\x15",
	"ctrl+w": "\x17",
	"ctrl+a": "\x01",
	"ctrl+e": "\x05",
	"ctrl+shift+a": "\x1b[97;6u",
	"ctrl+k": "\x0b",
	up: "\x1b[A",
	down: "\x1b[B",
	left: "\x1b[D",
	right: "\x1b[C",
	"shift+left": "\x1b[1;2D",
	"shift+right": "\x1b[1;2C",
	pageup: "\x1b[5~",
	pagedown: "\x1b[6~",
	"shift+pageup": "\x1b[5;2~",
	"shift+pagedown": "\x1b[6;2~",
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
	/** Дополнительные argv приложения (например `--continue`). */
	args?: string[];
	/** false — запустить настоящий omp вместо --mock. */
	mock?: boolean;
};

export type PtySession = {
	readonly cols: number;
	readonly rows: number;
	/** Изменить размер PTY приложения и сетки @xterm/headless. */
	resize(cols: number, rows: number): Promise<void>;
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
	/** Отправить сигнал именно node-процессу приложения (через /proc). */
	signal(signal: NodeJS.Signals): void;
	/** Сырые байты в PTY (CSI-u, modifyOtherKeys) без посимвольной задержки. */
	writeRaw(data: string): Promise<void>;
	/** Цвет фона ячейки (0xRRGGBB) или undefined. */
	bgAt(row: number, col: number): Promise<number | undefined>;
	/** Сколько ячеек строки имеют заданный фон. */
	bgCount(row: number, color: number): Promise<number>;
	/** Цвет текста ячейки (0xRRGGBB) или undefined. */
	fgAt(row: number, col: number): Promise<number | undefined>;
	/** Сколько ячеек строки имеют заданный цвет текста. */
	fgCount(row: number, color: number): Promise<number>;
	close(): Promise<void>;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Непосредственные дети процесса из procfs. */
function readChildren(pid: number): number[] {
	try {
		return readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8")
			.trim()
			.split(/\s+/)
			.filter(Boolean)
			.map(Number)
			.filter((value) => Number.isInteger(value) && value > 0);
	} catch {
		return [];
	}
}

function readComm(pid: number): string | undefined {
	try {
		return readFileSync(`/proc/${pid}/comm`, "utf8").trim();
	} catch {
		return undefined;
	}
}

function readFd(pid: number, fd: number): string | undefined {
	try {
		return readlinkSync(`/proc/${pid}/fd/${fd}`);
	} catch {
		return undefined;
	}
}

/**
 * `script` запускает `sh -c "...; node ..."`, поэтому node — не прямой ребёнок,
 * а потомок. Ищем его рекурсивно: сначала по comm=node и PTY в fd, затем по
 * любому PTY-потомку (на случай, если node заменил shell через exec).
 */
function findAppProcess(rootPid: number | undefined): { pid: number; pts: string } | undefined {
	if (!rootPid) return undefined;
	const descendants: number[] = [];
	const queue = readChildren(rootPid);
	while (queue.length > 0) {
		const pid = queue.shift()!;
		if (descendants.includes(pid)) continue;
		descendants.push(pid);
		queue.push(...readChildren(pid));
	}

	let nodePid: number | undefined;
	let fallback: { pid: number; pts: string } | undefined;
	for (const pid of descendants) {
		const pts = [readFd(pid, 0), readFd(pid, 1), readFd(pid, 2)].find((fd) => fd?.startsWith("/dev/pts/"));
		const isNode = readComm(pid) === "node";
		if (isNode && pts) return { pid, pts };
		if (isNode && nodePid === undefined) nodePid = pid;
		if (pts && fallback === undefined) fallback = { pid, pts };
	}
	if (nodePid !== undefined && fallback) return { pid: nodePid, pts: fallback.pts };
	return fallback;
}

export function startPty(options: BootOptions): PtySession {
	let cols = options.cols;
	let rows = options.rows;
	const configRoot = mkdtempSync(join(tmpdir(), "shigma-e2e-"));
	const mockFlag = options.mock === false ? "" : "--mock ";
	const extraArgs = options.args?.length ? ` ${options.args.join(" ")}` : "";
	const appLine = `stty rows ${rows} cols ${cols} 2>/dev/null; node --disable-warning=ExperimentalWarning --experimental-ffi --experimental-strip-types src/main.ts ${mockFlag}--cwd ${options.cwd}${extraArgs}`;
	const child: ChildProcess = spawn("script", ["-qf", "/dev/null", "-c", appLine], {
		cwd: options.cwd,
		// Своя process group: close() убивает и `script`, и дочерний node,
		// иначе mock-процессы остаются сиротами и копят память.
		detached: true,
		env: {
			...process.env,
			TERM: "xterm-256color",
			COLORTERM: "truecolor",
			// Включает kitty keyboard protocol в opentui: без этого CSI-u
			// (`\x1b[13;3u`) теряет модификаторы и Alt/Ctrl+Enter читается как Enter.
			KITTY_WINDOW_ID: "1",
			XDG_CONFIG_HOME: configRoot,
			XDG_STATE_HOME: join(configRoot, "state"),
			SHIGMA_MOCK_DELAY_SCALE: String(options.delayScale ?? 0.1),
			SHIGMA_NO_SPLASH: "1",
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
			// Alternate-screen buffer не рефлоуится при resize: старые ячейки
			// за пределами новой ширины остаются в строке. Видимая сетка —
			// только текущие cols, поэтому обрезаем по ним.
			result.push(line ? line.translateToString(true, 0, cols) : "");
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
			await sleep(25);
		}
	}

	const session: PtySession = {
		get cols() {
			return cols;
		},
		get rows() {
			return rows;
		},
		async resize(nextCols, nextRows) {
			if (!Number.isInteger(nextCols) || !Number.isInteger(nextRows) || nextCols < 1 || nextRows < 1) {
				throw new Error(`invalid terminal size ${nextCols}x${nextRows}`);
			}
			const target = findAppProcess(child.pid);
			if (!target) throw new Error("cannot locate node app process under script");
			execFileSync("stty", ["-F", target.pts, "rows", String(nextRows), "cols", String(nextCols)], {
				timeout: 2_000,
			});
			process.kill(target.pid, "SIGWINCH");
			terminal.resize(nextCols, nextRows);
			cols = nextCols;
			rows = nextRows;
			// Дать рендереру обработать SIGWINCH (у @opentui debounce 100 мс)
			// и перерисовать экран до того, как тест начнёт читать сетку.
			await sleep(130);
			await refresh();
		},
		async key(name) {
			const sequence = KEY_SEQUENCES[name] ?? (name.length === 1 ? name : undefined);
			if (!sequence) throw new Error(`unknown key ${name}`);
			child.stdin?.write(sequence);
			await sleep(50);
		},
		async type(text) {
			// Небольшая пауза на символ: textarea/autocomplete успевают
			// обработать поток, а ожидание экрана идёт через waitFor.
			for (const char of text) {
				child.stdin?.write(char);
				await sleep(20);
			}
			await sleep(100);
		},
		async writeRaw(data) {
			child.stdin?.write(data);
			await sleep(30);
		},
		async click(col, row) {
			const safeCol = Math.max(1, Math.min(cols, col));
			const safeRow = Math.max(1, Math.min(rows, row));
			child.stdin?.write(`\x1b[<0;${safeCol};${safeRow}M`);
			await sleep(20);
			child.stdin?.write(`\x1b[<0;${safeCol};${safeRow}m`);
			await sleep(70);
		},
		async drag(startCol, startRow, endCol, endRow) {
			const clampCol = (value: number) => Math.max(1, Math.min(cols, value));
			const clampRow = (value: number) => Math.max(1, Math.min(rows, value));
			const fromCol = clampCol(startCol);
			const fromRow = clampRow(startRow);
			const toCol = clampCol(endCol);
			const toRow = clampRow(endRow);
			const midCol = clampCol(Math.round((fromCol + toCol) / 2));
			const midRow = clampRow(Math.round((fromRow + toRow) / 2));
			child.stdin?.write(`\x1b[<0;${fromCol};${fromRow}M`);
			await sleep(25);
			child.stdin?.write(`\x1b[<32;${midCol};${midRow}M`);
			await sleep(25);
			child.stdin?.write(`\x1b[<32;${toCol};${toRow}M`);
			await sleep(25);
			child.stdin?.write(`\x1b[<0;${toCol};${toRow}m`);
			await sleep(120);
		},
		async scroll(col, row, direction) {
			const button = direction === "up" ? 64 : 65;
			const safeCol = Math.max(1, Math.min(cols, col));
			const safeRow = Math.max(1, Math.min(rows, row));
			child.stdin?.write(`\x1b[<${button};${safeCol};${safeRow}M`);
			await sleep(90);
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
		signal(signal) {
			const target = findAppProcess(child.pid);
			if (target) {
				process.kill(target.pid, signal);
				return;
			}
			child.kill(signal);
		},
		async bgAt(row, col) {
			await refresh();
			if (row < 0 || row >= rows || col < 0 || col >= cols) return undefined;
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
			if (row < 0 || row >= rows) return 0;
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
		async fgAt(row, col) {
			await refresh();
			if (row < 0 || row >= rows || col < 0 || col >= cols) return undefined;
			const buffer = terminal.buffer.active;
			const line = buffer.getLine(buffer.viewportY + row);
			const cell = line?.getCell(col, buffer.getNullCell()) as
				| { getFgColor(): number; isFgDefault(): boolean; isFgRGB(): boolean }
				| undefined;
			if (!cell || cell.isFgDefault() || !cell.isFgRGB()) return undefined;
			return cell.getFgColor();
		},
		async fgCount(row, color) {
			await refresh();
			if (row < 0 || row >= rows) return 0;
			const buffer = terminal.buffer.active;
			const line = buffer.getLine(buffer.viewportY + row);
			const nullCell = buffer.getNullCell();
			let count = 0;
			for (let col = 0; col < cols; col += 1) {
				const cell = line?.getCell(col, nullCell) as
					| { getFgColor(): number; isFgDefault(): boolean; isFgRGB(): boolean }
					| undefined;
				if (cell && !cell.isFgDefault() && cell.isFgRGB() && cell.getFgColor() === color) count += 1;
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
