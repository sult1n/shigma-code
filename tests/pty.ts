/**
 * PTY-харнесс: запускает TUI в настоящем псевдотерминале через `script(1)`,
 * умеет слать клавиши и SGR-мышь и отдавать итоговый экран.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripAnsi } from "./ansi.ts";
import { killProcessTree } from "./processes.ts";

export type PtySession = {
	write(data: string): void;
	key(name: string): void;
	click(col: number, row: number): void;
	wheel(col: number, row: number, direction: "up" | "down"): void;
	screen(): string[];
	raw(): string;
	close(): Promise<void>;
	/** Код выхода процесса (null при сигнале); ждём с таймаутом. */
	waitExit(timeoutMs?: number): Promise<number | null | "timeout">;
};

const KEY_SEQUENCES: Record<string, string> = {
	enter: "\r",
	escape: "\x1b",
	"shift+escape": "\x1b[27;2u",
	"shift+esc": "\x1b[27;2u",
	tab: "\t",
	"alt+shift+p": "\x1b[112;4u",
	"ctrl+t": "\x14",
	"ctrl+o": "\x0f",
	"ctrl+d": "\x04",
	"ctrl+f": "\x06",
	"ctrl+c": "\x03",
	up: "\x1b[A",
	"ctrl+up": "\x1b[1;5A",
	"ctrl+down": "\x1b[1;5B",
	down: "\x1b[B",
	pageup: "\x1b[5~",
	pagedown: "\x1b[6~",
	"shift+pageup": "\x1b[5;2~",
	"shift+pagedown": "\x1b[6;2~",
	end: "\x1b[F",
	backspace: "\x7f",
	space: " ",
	delete: "\x1b[3~",
};

export function startPty(options: {
	args: string[];
	cols: number;
	rows: number;
	cwd: string;
	command?: string;
	env?: NodeJS.ProcessEnv;
}): PtySession {
	const command = options.command ?? "node";
	const configRoot = mkdtempSync(join(tmpdir(), "shigma-legacy-pty-"));
	const appLine = `stty rows ${options.rows} cols ${options.cols} 2>/dev/null; ${command} --disable-warning=ExperimentalWarning --experimental-ffi --experimental-strip-types ${options.args.join(" ")}`;
	const child: ChildProcess = spawn("script", ["-qf", "/dev/null", "-c", appLine], {
		cwd: options.cwd,
		env: {
			...process.env,
			TERM: "xterm-256color",
			COLORTERM: "truecolor",
			XDG_CONFIG_HOME: configRoot,
			XDG_STATE_HOME: join(configRoot, "state"),
			SHIGMA_NO_SPLASH: "1",
			...options.env,
		},
		stdio: ["pipe", "pipe", "pipe"],
		detached: true,
	});
	let out = "";
	let exitCode: number | null | undefined;
	child.on("exit", (code) => {
		exitCode = code;
	});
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
		wheel(col, row, direction) {
			const button = direction === "up" ? 64 : 65;
			child.stdin?.write(`\x1b[<${button};${col};${row}M`);
		},
		click(col, row) {
			// SGR: press и release левой кнопкой в 1-based координатах.
			child.stdin?.write(`\x1b[<0;${col};${row}M`);
			child.stdin?.write(`\x1b[<0;${col};${row}m`);
		},
		screen() {
			return screenLines(out);
		},
		raw() {
			return out;
		},
		waitExit(timeoutMs = 4000) {
			return new Promise<number | null | "timeout">((resolve) => {
				const started = Date.now();
				const timer = setInterval(() => {
					if (exitCode !== undefined) {
						clearInterval(timer);
						resolve(exitCode);
					} else if (Date.now() - started > timeoutMs) {
						clearInterval(timer);
						resolve("timeout");
					}
				}, 100);
			});
		},
		close() {
			return new Promise((resolve) => {
				child.on("exit", () => resolve());
				child.stdin?.end();
				if (child.pid) killProcessTree(child.pid);
				else child.kill("SIGKILL");
				rmSync(configRoot, { recursive: true, force: true });
				resolve();
			});
		},
	};
}

/** Последний кадр: строки между последним переводом в начало и концом буфера. */
export function screenLines(raw: string): string[] {
	// Кадры alternate-screen перерисовываются с \x1b[H; берём хвост после последнего clear/home.
	const cleaned = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\x1b\][^\x07]*\x07/g, "");
	const lines = cleaned.split(/\r?\n/).map((line) => stripAnsi(line).replace(/\s+$/, ""));
	return lines.filter((line, index) => line.length > 0 || index > 0);
}
