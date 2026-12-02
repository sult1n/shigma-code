/**
 * OSC 52: копирование текста в буфер обмена терминала (работает из песочницы).
 *
 * Последовательность совместима с tmux (DCS-обёртка) и не содержит переводов
 * строк в base64-полезной нагрузке.
 */
import { spawnSync } from "node:child_process";

export type Osc52Options = {
	/** Внутри tmux OSC проходит только через DCS-обёртку. */
	tmux?: boolean;
	/** Какой буфер терминала использовать: clipboard/primary/secondary. */
	clipboard?: "c" | "p" | "s";
};

/** `\x1b]52;c;<base64 UTF-8>\x07` (+ DCS для tmux). */
export function osc52(text: string, options: Osc52Options = {}): string {
	const payload = Buffer.from(text, "utf8").toString("base64").replace(/\s+/g, "");
	const sequence = `\x1b]52;${options.clipboard ?? "c"};${payload}\x07`;
	// Внутри tmux OSC проходит только через DCS-обёртку.
	if (options.tmux) return `\x1bPtmux;\x1b${sequence}\x1b\\`;
	return sequence;
}

export type CopyResult = { ok: boolean; chars: number; status: string; sequence: string; error?: string };

export type CopyDeps = {
	/** Куда писать последовательность; по умолчанию stdout. */
	write?: (data: string) => void;
	tmux?: boolean;
	/** Резервный путь, если терминал не ответил (например, файл/буфер хоста). */
	fallback?: (text: string) => void;
	env?: NodeJS.ProcessEnv;
	/** Буфер OSC 52 (по умолчанию clipboard). */
	clipboard?: "c" | "p" | "s";
	/** Разрешить внешние утилиты (wl-copy/xclip/pbcopy) при наличии GUI. */
	clipboardFallback?: boolean;
};

function hasGui(env: NodeJS.ProcessEnv): boolean {
	if (env.WAYLAND_DISPLAY || env.DISPLAY) return true;
	if (process.platform === "darwin") return true;
	const ostype = env.OSTYPE?.toLowerCase();
	return ostype?.includes("darwin") === true || env.platform === "darwin";
}

function externalClipboard(text: string, env: NodeJS.ProcessEnv, clipboard: "c" | "p" | "s"): boolean {
	const candidates: Array<[string, string[]]> = [];
	if (env.WAYLAND_DISPLAY) {
		candidates.push(["wl-copy", clipboard === "p" ? ["--primary"] : []]);
	}
	if (env.DISPLAY) {
		const selection = clipboard === "p" ? "primary" : clipboard === "s" ? "secondary" : "clipboard";
		candidates.push(["xclip", ["-selection", selection]]);
	}
	if (process.platform === "darwin" || env.OSTYPE?.toLowerCase().includes("darwin") === true) {
		candidates.push(["pbcopy", []]);
	}
	for (const [command, args] of candidates) {
		try {
			const result = spawnSync(command, args, {
				input: text,
				encoding: "utf8",
				stdio: ["pipe", "ignore", "ignore"],
				timeout: 500,
				windowsHide: true,
			});
			if (result.status === 0) return true;
		} catch {
			// Утилиты может не быть — это не ошибка копирования через OSC 52.
		}
	}
	return false;
}

/** Скопировать текст в буфер терминала. Ничего не бросает. */
export function copyText(text: string, deps: CopyDeps = {}): CopyResult {
	const chars = text.length;
	const env = deps.env ?? process.env;
	const tmux = deps.tmux ?? Boolean(env.TMUX);
	const clipboard = deps.clipboard ?? "c";
	const sequence = osc52(text, { tmux, clipboard });
	const canFallback = deps.clipboardFallback !== false;

	try {
		const write = deps.write ?? ((data: string) => process.stdout.write(data));
		write(sequence);
		deps.fallback?.(text);
		if (canFallback && hasGui(env)) externalClipboard(text, env, clipboard);
		return { ok: true, chars, status: `Copied ${chars} chars`, sequence };
	} catch (error) {
		let copied = false;
		if (canFallback && hasGui(env)) {
			try {
				copied = externalClipboard(text, env, clipboard);
			} catch {
				copied = false;
			}
		}
		if (copied) {
			try {
				deps.fallback?.(text);
			} catch {
				// Резервный обработчик тоже не должен ломать копирование.
			}
			return { ok: true, chars, status: `Copied ${chars} chars`, sequence };
		}
		return {
			ok: false,
			chars,
			status: `Copy failed: ${error instanceof Error ? error.message : String(error)}`,
			sequence,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

/** Терминальный bell для сигнала о завершении долгого хода. */
export const BELL = "\x07";
