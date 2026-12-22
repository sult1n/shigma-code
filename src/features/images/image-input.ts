/**
 * Локальные изображения для prompt-вложений: чтение файла, определение MIME и
 * размеров, разбор путей из вставки терминала.
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PromptImage } from "../../state/types.ts";

export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

export type ImageLoadResult =
	| { ok: true; image: PromptImage }
	| { ok: false; error: string };

/** MIME по magic-байтам (расширению не доверяем). */
export function sniffImageMime(buffer: Uint8Array): string | undefined {
	if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a) {
		return "image/png";
	}
	if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
	if (buffer.length >= 6 && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38 && (buffer[4] === 0x37 || buffer[4] === 0x39) && buffer[5] === 0x61) {
		return "image/gif";
	}
	if (buffer.length >= 12 && buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 && buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50) {
		return "image/webp";
	}
	if (buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d) return "image/bmp";
	return undefined;
}

export function extensionForImageMime(mimeType: string): string {
	if (mimeType === "image/png") return "png";
	if (mimeType === "image/jpeg") return "jpg";
	if (mimeType === "image/gif") return "gif";
	if (mimeType === "image/webp") return "webp";
	if (mimeType === "image/bmp") return "bmp";
	return "img";
}

function readUInt24LE(buffer: Buffer, offset: number): number {
	return buffer[offset]! | (buffer[offset + 1]! << 8) | (buffer[offset + 2]! << 16);
}

/** Ширина/высота из заголовка; undefined для неизвестного/обрезанного формата. */
export function imageDimensions(buffer: Buffer, mimeType: string): { width?: number; height?: number } {
	try {
		if (mimeType === "image/png" && buffer.length >= 24) {
			return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
		}
		if (mimeType === "image/gif" && buffer.length >= 10) {
			return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
		}
		if (mimeType === "image/bmp" && buffer.length >= 26) {
			return { width: Math.abs(buffer.readInt32LE(18)), height: Math.abs(buffer.readInt32LE(22)) };
		}
		if (mimeType === "image/jpeg") {
			let offset = 2;
			while (offset + 9 < buffer.length) {
				if (buffer[offset] !== 0xff) {
					offset += 1;
					continue;
				}
				let marker = buffer[offset + 1]!;
				while (marker === 0xff && offset + 2 < buffer.length) {
					offset += 1;
					marker = buffer[offset + 1]!;
				}
				if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
					offset += 2;
					continue;
				}
				if (marker === 0xda || marker === 0xd9) break;
				const length = buffer.readUInt16BE(offset + 2);
				const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
				if (isSof && offset + 8 < buffer.length) {
					return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
				}
				if (length < 2) break;
				offset += 2 + length;
			}
		}
		if (mimeType === "image/webp" && buffer.length >= 30) {
			const chunk = buffer.toString("ascii", 12, 16);
			if (chunk === "VP8X") return { width: readUInt24LE(buffer, 24) + 1, height: readUInt24LE(buffer, 27) + 1 };
			if (chunk === "VP8L" && buffer.length >= 25) {
				const bits = buffer.readUInt32LE(21);
				return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
			}
			if (chunk === "VP8 " && buffer.length >= 30) {
				return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
			}
		}
	} catch {
		// битый/обрезанный заголовок — размеры необязательны
	}
	return {};
}

export function formatImageBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function imageFromBuffer(buffer: Buffer, name?: string, mimeHint?: string): ImageLoadResult {
	if (buffer.length === 0) return { ok: false, error: "Image is empty" };
	if (buffer.length > MAX_IMAGE_BYTES) {
		return { ok: false, error: `Image is too large (${formatImageBytes(buffer.length)}; max ${formatImageBytes(MAX_IMAGE_BYTES)})` };
	}
	const mimeType = sniffImageMime(buffer) ?? mimeHint;
	if (!mimeType || !mimeType.startsWith("image/")) return { ok: false, error: "Unsupported image format" };
	const { width, height } = imageDimensions(buffer, mimeType);
	const ext = extensionForImageMime(mimeType);
	const imageName = name?.trim() || `image.${ext}`;
	return {
		ok: true,
		image: {
			type: "image",
			data: buffer.toString("base64"),
			mimeType,
			detail: "auto",
			name: imageName,
			size: buffer.length,
			...(width && height ? { width, height } : {}),
		},
	};
}

export function loadImageFile(path: string): ImageLoadResult {
	let stat;
	try {
		stat = statSync(path);
	} catch {
		return { ok: false, error: `File not found: ${path}` };
	}
	if (!stat.isFile()) return { ok: false, error: `Not a file: ${path}` };
	if (stat.size > MAX_IMAGE_BYTES) {
		return { ok: false, error: `Image is too large (${formatImageBytes(stat.size)}; max ${formatImageBytes(MAX_IMAGE_BYTES)})` };
	}
	let buffer: Buffer;
	try {
		buffer = readFileSync(path);
	} catch (error) {
		return { ok: false, error: `Cannot read ${path}: ${error instanceof Error ? error.message : String(error)}` };
	}
	return imageFromBuffer(buffer, basename(path));
}

function resolveImagePath(raw: string, cwd: string): string | undefined {
	let candidate = raw.trim();
	if (!candidate) return undefined;
	if ((candidate.startsWith('"') && candidate.endsWith('"')) || (candidate.startsWith("'") && candidate.endsWith("'")) || (candidate.startsWith("`") && candidate.endsWith("`"))) {
		candidate = candidate.slice(1, -1);
	}
	if (candidate.startsWith("file://")) {
		try {
			return fileURLToPath(candidate);
		} catch {
			return undefined;
		}
	}
	if (candidate === "~" || candidate.startsWith("~/")) candidate = resolve(homedir(), candidate.slice(2));
	const variants = [candidate, candidate.replace(/\\ /g, " ").replace(/\\([()\[\]{}'"`])/g, "$1")];
	for (const variant of variants) {
		const absolute = resolve(cwd, variant);
		try {
			if (!existsSync(absolute) || !statSync(absolute).isFile()) continue;
			const header = Buffer.alloc(16);
			const fd = openSync(absolute, "r");
			try {
				readSync(fd, header, 0, header.length, 0);
			} finally {
				closeSync(fd);
			}
			if (sniffImageMime(header)) return absolute;
		} catch {
			// пробуем следующий вариант
		}
	}
	return undefined;
}

/** Если весь вставленный текст — один или несколько путей к картинкам, вернуть их. */
export function resolvePastedImagePaths(text: string, cwd = process.cwd()): string[] {
	const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	if (lines.length === 0 || lines.length > 8) return [];
	const paths: string[] = [];
	for (const line of lines) {
		const path = resolveImagePath(line, cwd);
		if (!path) return [];
		paths.push(path);
	}
	return paths;
}

/** Разбор аргументов `/image`: пробелы, кавычки и обратные слэши. */
export function splitPathArgs(text: string): string[] {
	const args: string[] = [];
	let current = "";
	let quote: string | undefined;
	let escaped = false;
	for (const char of text) {
		if (escaped) {
			current += char;
			escaped = false;
			continue;
		}
		if (char === "\\" && quote !== "'") {
			escaped = true;
			continue;
		}
		if (quote) {
			if (char === quote) quote = undefined;
			else current += char;
			continue;
		}
		if (char === '"' || char === "'" || char === "`") {
			quote = char;
			continue;
		}
		if (/\s/.test(char)) {
			if (current) {
				args.push(current);
				current = "";
			}
			continue;
		}
		current += char;
	}
	if (current) args.push(current);
	return args;
}
