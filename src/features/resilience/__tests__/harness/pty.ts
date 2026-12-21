/**
 * PTY-харнесс через `script(1)`: запускает demo-harness в настоящем
 * псевдотерминале, умеет слать клавиши, SGR-мышь и отдавать экран.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { stripAnsi } from "./ansi.ts";

export type PtySession = {
	write(data: string): void;
	key(name: string): void;
	click(col: number, row: number): void;
	drag(startCol: number, startRow: number, endCol: number, endRow: number): void;
	scroll(col: number, row: number, direction: "up" | "down"): void;
	screen(): string[];
	raw(): string;
	close(): Promise<void>;
};

const KEY_SEQUENCES: Record<string, string> = {
	enter: "\r",
	escape: "\x1b",
	tab: "\t",
	"shift+tab": "\x1b[Z",
	"ctrl+c": "\x03",
	"ctrl+f": "\x06",
	"ctrl+p": "\x10",
	"ctrl+n": "\x0e",
	up: "\x1b[A",
	down: "\x1b[B",
	left: "\x1b[D",
	right: "\x1b[C",
	pageup: "\x1b[5~",
	pagedown: "\x1b[6~",
	"shift+pageup": "\x1b[5;2~",
	"shift+pagedown": "\x1b[6;2~",
	home: "\x1b[H",
	end: "\x1b[F",
	backspace: "\x7f",
	space: " ",
};

export function startPty(options: {
	args: string[];
	cols: number;
	rows: number;
	cwd: string;
	command?: string;
}): PtySession {
	const command = options.command ?? "node";
	const appLine = `stty rows ${options.rows} cols ${options.cols} 2>/dev/null; ${command} --disable-warning=ExperimentalWarning --experimental-ffi --experimental-strip-types ${options.args.join(" ")}`;
	const child: ChildProcess = spawn("script", ["-qf", "/dev/null", "-c", appLine], {
		cwd: options.cwd,
		env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", SHIGMA_NO_SPLASH: "1" },
		stdio: ["pipe", "pipe", "pipe"],
	});
	let out = "";
	child.stdout?.setEncoding("utf8");
	child.stdout?.on("data", (chunk: string) => {
		out += chunk;
	});
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		out += chunk;
	});
	return {
		write(data) {
			child.stdin?.write(data);
		},
		key(name) {
			const seq = KEY_SEQUENCES[name] ?? (name.length === 1 ? name : undefined);
			if (!seq) throw new Error(`нет последовательности для ${name}`);
			child.stdin?.write(seq);
		},
		click(col, row) {
			child.stdin?.write(`\x1b[<0;${col};${row}M`);
			child.stdin?.write(`\x1b[<0;${col};${row}m`);
		},
		drag(startCol, startRow, endCol, endRow) {
			child.stdin?.write(`\x1b[<0;${startCol};${startRow}M`);
			const midCol = Math.round((startCol + endCol) / 2);
			const midRow = Math.round((startRow + endRow) / 2);
			child.stdin?.write(`\x1b[<32;${midCol};${midRow}M`);
			child.stdin?.write(`\x1b[<32;${endCol};${endRow}M`);
			child.stdin?.write(`\x1b[<0;${endCol};${endRow}m`);
		},
		scroll(col, row, direction) {
			const button = direction === "up" ? 64 : 65;
			child.stdin?.write(`\x1b[<${button};${col};${row}M`);
		},
		screen() {
			const cleaned = out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\x1b\][^\x07]*\x07/g, "");
			return cleaned
				.split(/\r?\n/)
				.map((line) => stripAnsi(line).replace(/\s+$/, ""))
				.filter((line, index) => line.length > 0 || index > 0);
		},
		raw() {
			return out;
		},
		close() {
			return new Promise((resolve) => {
				child.on("exit", () => resolve());
				child.stdin?.end();
				setTimeout(() => {
					child.kill("SIGKILL");
					resolve();
				}, 800).unref?.();
			});
		},
	};
}
