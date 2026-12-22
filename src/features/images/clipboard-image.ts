/**
 * Чтение картинки из системного буфера обмена.
 *
 * Поддерживает Wayland (`wl-paste`), X11 (`xclip`/`xsel`) и macOS
 * (`pngpaste`/`osascript`). Терминал сам картинки не передаёт, поэтому
 * Ctrl+V читает буфер напрямую; путь к файлу можно также вставить текстом.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostClipboard, type HostClipboardService } from "@opentui/core";
import type { PromptImage } from "../../state/types.ts";
import { extensionForImageMime, imageFromBuffer, loadImageFile, MAX_IMAGE_BYTES, type ImageLoadResult } from "./image-input.ts";

export type ClipboardRunResult = {
	status: number | null;
	stdout: Buffer;
	stderr: string;
	error?: NodeJS.ErrnoException;
};

export type ClipboardRunner = (command: string, args: string[], timeoutMs?: number) => ClipboardRunResult;

export type NativeClipboardImageResult =
	| { status: "read"; mimeType: string; bytes: Uint8Array }
	| { status: "empty" | "unsupported" | "cancelled" | "timed-out" | "limit-exceeded" }
	| { status: "failed"; error: Error };

export type NativeClipboardReader = (timeoutMs: number) => Promise<NativeClipboardImageResult>;

export type NativeClipboardTextReader = (timeoutMs: number) => Promise<string | undefined>;

export type ClipboardOptions = {
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	runner?: ClipboardRunner;
	nativeReader?: NativeClipboardReader | false;
};

export type ClipboardTextOptions = {
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	runner?: ClipboardRunner;
	nativeTextReader?: NativeClipboardTextReader | false;
};

const IMAGE_MIME_ORDER = ["image/png", "image/webp", "image/jpeg", "image/gif", "image/bmp"] as const;
const NATIVE_IMAGE_PREFERENCE: readonly [string, ...string[]] = [...IMAGE_MIME_ORDER];

async function defaultNativeTextReader(timeoutMs: number): Promise<string | undefined> {
	let host: HostClipboardService | undefined;
	try {
		host = createHostClipboard({ timeoutMs });
		const result = await host.read({ preferredTypes: ["text/plain"], selection: "clipboard" });
		if (result.status !== "read") return undefined;
		return Buffer.from(result.representation.bytes).toString("utf8").replace(/\r\n?/g, "\n");
	} catch {
		return undefined;
	} finally {
		try {
			await host?.dispose();
		} catch {
			// сервис буфера уже мог завершиться
		}
	}
}

async function defaultNativeReader(timeoutMs: number): Promise<NativeClipboardImageResult> {
	let host: HostClipboardService | undefined;
	try {
		host = createHostClipboard({ timeoutMs, maxReadBytes: MAX_IMAGE_BYTES });
		const result = await host.read({ preferredTypes: NATIVE_IMAGE_PREFERENCE, selection: "clipboard" });
		if (result.status === "read") {
			return {
				status: "read",
				mimeType: result.representation.mimeType,
				bytes: result.representation.bytes,
			};
		}
		if (result.status === "failed") return { status: "failed", error: result.error };
		return { status: result.status };
	} catch (error) {
		return { status: "failed", error: error instanceof Error ? error : new Error(String(error)) };
	} finally {
		try {
			await host?.dispose();
		} catch {
			// сервис буфера уже мог завершиться
		}
	}
}

function defaultRunner(command: string, args: string[], timeoutMs = 3000): ClipboardRunResult {
	const result = spawnSync(command, args, {
		timeout: timeoutMs,
		windowsHide: true,
		maxBuffer: MAX_IMAGE_BYTES + 1024 * 1024,
	});
	const stdout = Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.alloc(0);
	const stderr = result.stderr ? (Buffer.isBuffer(result.stderr) ? result.stderr.toString("utf8") : String(result.stderr)) : "";
	return { status: result.status, stdout, stderr, error: result.error as NodeJS.ErrnoException | undefined };
}

function pickImageMime(types: string): string | undefined {
	const available = types
		.split(/\r?\n/)
		.map((line) => line.trim().toLowerCase())
		.filter((line) => line.startsWith("image/"));
	for (const mime of IMAGE_MIME_ORDER) {
		if (available.includes(mime)) return mime;
	}
	return available[0];
}

function tryWayland(run: ClipboardRunner): { result?: ImageLoadResult; sawTool: boolean; error?: string } {
	let sawTool = false;
	const list = run("wl-paste", ["--list-types"]);
	if (list.error?.code === "ENOENT") return { sawTool: false };
	sawTool = true;
	const types = list.status === 0 ? list.stdout.toString("utf8") : "";
	const preferred = pickImageMime(types);
	const candidates = preferred ? [preferred, ...IMAGE_MIME_ORDER.filter((m) => m !== preferred)] : ["image/png"];
	for (const mime of candidates) {
		const got = run("wl-paste", ["--type", mime]);
		if (got.error?.code === "ENOENT") return { sawTool: false };
		if (got.status === 0 && got.stdout.length > 0) {
			const loaded = imageFromBuffer(got.stdout, `clipboard.${mime.split("/")[1] ?? "img"}`, mime);
			if (loaded.ok) return { result: loaded, sawTool };
			return { result: loaded, sawTool, error: loaded.error };
		}
	}
	return { sawTool };
}

function tryXclip(run: ClipboardRunner): { result?: ImageLoadResult; sawTool: boolean } {
	const targets = run("xclip", ["-selection", "clipboard", "-t", "TARGETS", "-o"]);
	if (targets.error?.code === "ENOENT") return { sawTool: false };
	const types = targets.status === 0 ? targets.stdout.toString("utf8") : "";
	const preferred = pickImageMime(types);
	const candidates = preferred ? [preferred, ...IMAGE_MIME_ORDER.filter((m) => m !== preferred)] : ["image/png"];
	for (const mime of candidates) {
		const got = run("xclip", ["-selection", "clipboard", "-t", mime, "-o"]);
		if (got.status === 0 && got.stdout.length > 0) {
			const loaded = imageFromBuffer(got.stdout, `clipboard.${mime.split("/")[1] ?? "img"}`, mime);
			if (loaded.ok) return { result: loaded, sawTool: true };
			return { result: loaded, sawTool: true };
		}
	}
	return { sawTool: true };
}

function tryXsel(run: ClipboardRunner): { result?: ImageLoadResult; sawTool: boolean } {
	let sawTool = false;
	for (const mime of IMAGE_MIME_ORDER) {
		const got = run("xsel", ["--clipboard", "--output", "--target", mime]);
		if (got.error?.code === "ENOENT") {
			if (!sawTool) return { sawTool: false };
			continue;
		}
		sawTool = true;
		if (got.status === 0 && got.stdout.length > 0) {
			const loaded = imageFromBuffer(got.stdout, `clipboard.${mime.split("/")[1] ?? "img"}`, mime);
			if (loaded.ok) return { result: loaded, sawTool };
			return { result: loaded, sawTool };
		}
	}
	return { sawTool };
}

function tryMacClipboard(run: ClipboardRunner): { result?: ImageLoadResult; sawTool: boolean } {
	const pngpaste = run("pngpaste", ["-"]);
	if (!pngpaste.error || pngpaste.error.code !== "ENOENT") {
		if (pngpaste.status === 0 && pngpaste.stdout.length > 0) {
			const loaded = imageFromBuffer(pngpaste.stdout, "clipboard.png", "image/png");
			if (loaded.ok) return { result: loaded, sawTool: true };
			return { result: loaded, sawTool: true };
		}
	}
	// osascript может достать PNGf из системного буфера без сторонних утилит.
	let dir: string | undefined;
	try {
		dir = mkdtempSync(join(tmpdir(), "shigma-clip-"));
		const file = join(dir, "clipboard.png");
		const script = [
			`set f to (open for access POSIX file "${file}" with write permission)`,
			"try",
			"write (the clipboard as «class PNGf») to f",
			"on error",
			"close access f",
			"error number -128",
			"end try",
			"close access f",
		].join("\n");
		const result = run("osascript", ["-e", script]);
		if (result.error?.code === "ENOENT") return { sawTool: pngpaste.error?.code !== "ENOENT" };
		if (result.status === 0 && existsSync(file)) {
			const loaded = imageFromBuffer(readFileSync(file), "clipboard.png", "image/png");
			return { result: loaded, sawTool: true };
		}
		return { sawTool: true };
	} catch {
		return { sawTool: pngpaste.error?.code !== "ENOENT" };
	} finally {
		if (dir) {
			try {
				rmSync(dir, { recursive: true, force: true });
			} catch {
				// временная папка не критична
			}
		}
	}
}

export function readClipboardImage(options: ClipboardOptions = {}): ImageLoadResult {
	const env = options.env ?? process.env;
	if (env.SHIGMA_CLIPBOARD_IMAGE?.trim()) return loadImageFile(env.SHIGMA_CLIPBOARD_IMAGE.trim());
	const platform = options.platform ?? process.platform;
	const run = options.runner ?? defaultRunner;
	let sawTool = false;
	const failures: string[] = [];
	const accept = (outcome: { result?: ImageLoadResult; sawTool: boolean; error?: string }): ImageLoadResult | undefined => {
		if (outcome.sawTool) sawTool = true;
		if (outcome.result) {
			if (outcome.result.ok) return outcome.result;
			failures.push(outcome.result.error);
		} else if (outcome.error) {
			failures.push(outcome.error);
		}
		return undefined;
	};

	if (platform === "darwin" || env.OSTYPE?.toLowerCase().includes("darwin")) {
		const got = accept(tryMacClipboard(run));
		if (got) return got;
	} else {
		if (env.WAYLAND_DISPLAY || platform === "linux") {
			const got = accept(tryWayland(run));
			if (got) return got;
		}
		if (env.DISPLAY) {
			const got = accept(tryXclip(run));
			if (got) return got;
			const gotXsel = accept(tryXsel(run));
			if (gotXsel) return gotXsel;
		}
	}
	if (failures.length > 0) return { ok: false, error: failures[0]! };
	if (!sawTool) {
		return { ok: false, error: "No image clipboard tool found (wl-paste / xclip / pngpaste). Use /image <path> or paste an image path." };
	}
	return { ok: false, error: "Clipboard has no image" };
}

/**
 * Асинхронное чтение: сначала нативный clipboard OpenTUI (Wayland/X11/macOS
 * без внешних утилит), потом CLI-fallback (`wl-paste`/`xclip`/`pngpaste`).
 */
export async function readClipboardImageAsync(options: ClipboardOptions = {}): Promise<ImageLoadResult> {
	const env = options.env ?? process.env;
	if (env.SHIGMA_CLIPBOARD_IMAGE?.trim()) return readClipboardImage(options);
	const nativeReader =
		options.nativeReader !== undefined
			? options.nativeReader
			: options.runner || env.SHIGMA_NO_NATIVE_CLIPBOARD
				? false
				: defaultNativeReader;
	if (nativeReader) {
		try {
			const result = await nativeReader(1500);
			if (result.status === "read" && result.bytes.length > 0) {
				const mimeType = result.mimeType || "image/png";
				const loaded = imageFromBuffer(
					Buffer.from(result.bytes),
					`clipboard.${extensionForImageMime(mimeType)}`,
					mimeType,
				);
				if (loaded.ok) return loaded;
			}
		} catch {
			// нативный сервис недоступен — пробуем CLI-утилиты
		}
	}
	return readClipboardImage(options);
}

export function clipboardImageName(image: PromptImage): string {
	return image.name ?? `clipboard.${image.mimeType.split("/")[1] ?? "img"}`;
}

/**
 * Текст из системного буфера: нужен как fallback для Ctrl+V (умная вставка),
 * когда картинки в буфере нет, а терминал не прислал bracketed paste.
 */
export function readClipboardTextSync(options: ClipboardTextOptions = {}): string {
	const env = options.env ?? process.env;
	const platform = options.platform ?? process.platform;
	const run = options.runner ?? defaultRunner;
	const decode = (result: ClipboardRunResult): string | undefined =>
		result.status === 0 ? result.stdout.toString("utf8").replace(/\r\n?/g, "\n") : undefined;

	if (platform === "darwin" || env.OSTYPE?.toLowerCase().includes("darwin")) {
		return decode(run("pbpaste", [])) ?? "";
	}
	if (env.WAYLAND_DISPLAY) {
		const got = decode(run("wl-paste", ["--type", "text", "--no-newline"]));
		if (got !== undefined) return got;
	}
	if (env.DISPLAY) {
		const xclip = decode(run("xclip", ["-selection", "clipboard", "-o"]));
		if (xclip !== undefined) return xclip;
		const xsel = decode(run("xsel", ["--clipboard", "--output"]));
		if (xsel !== undefined) return xsel;
	}
	return "";
}

export async function readClipboardText(options: ClipboardTextOptions = {}): Promise<string> {
	const env = options.env ?? process.env;
	const nativeTextReader =
		options.nativeTextReader !== undefined
			? options.nativeTextReader
			: options.runner || env.SHIGMA_NO_NATIVE_CLIPBOARD
				? false
				: defaultNativeTextReader;
	if (nativeTextReader) {
		try {
			const text = await nativeTextReader(1500);
			if (text) return text;
		} catch {
			// нативный сервис недоступен — пробуем CLI-утилиты
		}
	}
	return readClipboardTextSync(options);
}
