/**
 * Word-wrap helpers for modal content with terminal display-width awareness
 * (Cyrillic = 1 cell, CJK/emoji = 2 cells). Keeps explicit newlines, blank
 * lines and leading indentation; long words/URLs are sliced by width.
 */
import { displayWidth } from "../../../ui/transcript.ts";

export { displayWidth };

/** Prefix wider than the line: keep at least one cell for content. */
function clampPrefix(prefix: string, width: number): string {
	const limit = Math.max(1, width);
	if (displayWidth(prefix) < limit) return prefix;
	return takeByWidth(prefix, Math.max(0, limit - 1))[0];
}

/** Split `text` into a head no wider than `width` and the remaining suffix. */
function takeByWidth(text: string, width: number): [head: string, rest: string] {
	const limit = Math.max(0, width);
	if (limit <= 0) return ["", text];
	let head = "";
	let used = 0;
	let index = 0;
	for (const char of text) {
		const charWidth = displayWidth(char);
		if (index > 0 && used + charWidth > limit) break;
		if (index === 0 && charWidth > limit && limit > 0) {
			// A wide glyph cannot fit in one cell; keep it to guarantee progress.
			head = char;
			index = char.length;
			break;
		}
		head += char;
		used += charWidth;
		index += char.length;
		if (used >= limit) break;
	}
	return [head, text.slice(index)];
}

/** Truncate `text` to display width, appending an ellipsis when cut. */
export function truncateText(text: string, width: number): string {
	const limit = Math.max(0, Math.floor(width));
	if (limit <= 0) return "";
	if (displayWidth(text) <= limit) return text;
	if (limit === 1) return "…";
	const [head] = takeByWidth(text, limit - 1);
	return `${head}…`;
}

function normalizeText(text: string): string {
	return text.replace(/\r\n?/g, "\n").replace(/\t/g, "  ");
}

/** Wrap `body` with already-selected first/continuation prefixes. */
function wrapBodyWithPrefixes(
	body: string,
	limit: number,
	firstPrefix: string,
	contPrefix: string,
): string[] {
	const words = body.match(/\S+/g) ?? [];
	if (words.length === 0) return [firstPrefix.replace(/[ ]+$/, "")];
	const out: string[] = [];
	let line = firstPrefix;
	let lineWidth = displayWidth(firstPrefix);
	let hasWord = false;

	const finishLine = (): void => {
		out.push(line.replace(/[ ]+$/, ""));
		line = contPrefix;
		lineWidth = displayWidth(contPrefix);
		hasWord = false;
	};

	for (const word of words) {
		let rest = word;
		while (rest.length > 0) {
			const sep = hasWord ? 1 : 0;
			const room = limit - lineWidth - sep;
			const wordWidth = displayWidth(rest);
			if (wordWidth <= room) {
				if (sep > 0) {
					line += " ";
					lineWidth += 1;
				}
				line += rest;
				lineWidth += wordWidth;
				hasWord = true;
				rest = "";
				continue;
			}
			if (hasWord) {
				finishLine();
				continue;
			}
			// Fresh line and the word is still too wide: slice by display width.
			const capacity = Math.max(1, limit - lineWidth);
			let [head, tail] = takeByWidth(rest, capacity);
			if (head.length === 0) {
				// Prefix consumed the whole width; fall back to full line width.
				[head, tail] = takeByWidth(rest, limit);
			}
			line += head;
			lineWidth += displayWidth(head);
			hasWord = head.length > 0;
			rest = tail;
			if (rest.length > 0) finishLine();
		}
	}
	if (hasWord || out.length === 0) out.push(line.replace(/[ ]+$/, ""));
	return out;
}

/**
 * Wrap plain text to `width` display cells. Explicit `\n`, blank lines and
 * leading indentation are preserved; long tokens are cut by width.
 */
export function wrapText(text: string, width: number): string[] {
	const limit = Math.max(1, Math.floor(width));
	const normalized = normalizeText(text);
	const out: string[] = [];
	for (const raw of normalized.split("\n")) {
		if (raw.length === 0) {
			out.push("");
			continue;
		}
		if (displayWidth(raw) <= limit) {
			out.push(raw);
			continue;
		}
		const indent = /^[ ]*/.exec(raw)?.[0] ?? "";
		const body = raw.slice(indent.length);
		if (body.length === 0) {
			out.push(takeByWidth(raw, limit)[0]);
			continue;
		}
		const prefix = clampPrefix(indent, limit);
		out.push(...wrapBodyWithPrefixes(body, limit, prefix, prefix));
	}
	return out.length > 0 ? out : [""];
}

/**
 * Wrap `text` under a leading `label` (for example `"Objective: "`) so
 * continuation lines start at `indent` columns (default: label display width).
 */
export function wrapLabeledText(
	label: string,
	text: string,
	width: number,
	indent: number | string = displayWidth(label),
): string[] {
	const limit = Math.max(1, Math.floor(width));
	const labelText = normalizeText(label);
	const normalized = normalizeText(text);
	let contPrefix =
		typeof indent === "string" ? normalizeText(indent) : " ".repeat(Math.max(0, Math.floor(indent)));
	const lines: string[] = [];

	if (displayWidth(labelText) >= limit) {
		lines.push(labelText.replace(/[ ]+$/, ""));
		contPrefix = clampPrefix(contPrefix, limit);
		for (const segment of normalized.split("\n")) {
			if (segment.length === 0) {
				lines.push(contPrefix.replace(/[ ]+$/, ""));
				continue;
			}
			lines.push(...wrapBodyWithPrefixes(segment, limit, contPrefix, contPrefix));
		}
		return lines;
	}

	contPrefix = clampPrefix(contPrefix, limit);
	const segments = normalized.split("\n");
	for (let index = 0; index < segments.length; index += 1) {
		const segment = segments[index]!;
		const firstPrefix = index === 0 ? labelText : contPrefix;
		if (segment.length === 0) {
			lines.push(firstPrefix.replace(/[ ]+$/, ""));
			continue;
		}
		lines.push(...wrapBodyWithPrefixes(segment, limit, firstPrefix, contPrefix));
	}
	return lines.length > 0 ? lines : [labelText.replace(/[ ]+$/, "")];
}

const LABEL_RE = /^([ ]*[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё0-9 _./-]{0,30}: )/;

/** Wrap one output line, hanging labeled lines under the value text. */
export function wrapOutputLine(line: string, width: number): string[] {
	const match = LABEL_RE.exec(line);
	if (!match || match[1]!.length >= line.length) return wrapText(line, width);
	return wrapLabeledText(match[1]!, line.slice(match[1]!.length), width);
}

/** Wrap already-split lines; `hangingLabels` keeps `Label: value` aligned. */
export function wrapLines(
	lines: readonly string[],
	width: number,
	options: { hangingLabels?: boolean } = {},
): string[] {
	const out: string[] = [];
	for (const line of lines) {
		if (options.hangingLabels) out.push(...wrapOutputLine(line, width));
		else out.push(...wrapText(line, width));
	}
	return out.length > 0 ? out : [""];
}

type StyledChar<T extends { text: string }> = { ch: string; part: T };

function charsWidth<T extends { text: string }>(chars: readonly StyledChar<T>[]): number {
	let width = 0;
	for (const item of chars) width += displayWidth(item.ch);
	return width;
}

function takeCharsByWidth<T extends { text: string }>(
	chars: readonly StyledChar<T>[],
	width: number,
): [head: StyledChar<T>[], rest: StyledChar<T>[]] {
	const limit = Math.max(0, width);
	if (limit <= 0) return [[], [...chars]];
	const head: StyledChar<T>[] = [];
	let used = 0;
	for (let index = 0; index < chars.length; index += 1) {
		const item = chars[index]!;
		const charWidth = displayWidth(item.ch);
		if (head.length > 0 && used + charWidth > limit) return [head, chars.slice(index)];
		if (head.length === 0 && charWidth > limit && limit > 0) {
			return [[item], chars.slice(index + 1)];
		}
		head.push(item);
		used += charWidth;
		if (used >= limit) return [head, chars.slice(index + 1)];
	}
	return [head, []];
}

function charsToParts<T extends { text: string }>(chars: readonly StyledChar<T>[]): T[] {
	const out: T[] = [];
	let current: T | undefined;
	let text = "";
	const flush = (): void => {
		if (current && text.length > 0) out.push({ ...current, text });
		text = "";
	};
	for (const item of chars) {
		if (current === item.part) {
			text += item.ch;
			continue;
		}
		flush();
		current = item.part;
		text = item.ch;
	}
	flush();
	return out;
}

/**
 * Styled word-wrap preserving part colors and explicit line breaks.
 * `continuationIndent` adds spaces before wrapped continuation lines.
 */
export function wrapParts<T extends { text: string }>(
	parts: readonly T[],
	width: number,
	options: { continuationIndent?: number } = {},
): T[][] {
	const limit = Math.max(1, Math.floor(width));
	const extraIndent = Math.max(0, Math.floor(options.continuationIndent ?? 0));
	const logicalLines: StyledChar<T>[][] = [[]];
	for (const part of parts) {
		const text = normalizeText(part.text);
		for (const ch of text) {
			if (ch === "\n") {
				logicalLines.push([]);
				continue;
			}
			logicalLines[logicalLines.length - 1]!.push({ ch, part });
		}
	}
	const basePart = parts[0];
	const out: T[][] = [];

	for (const chars of logicalLines) {
		if (chars.length === 0) {
			out.push([]);
			continue;
		}
		const plain = chars.map((item) => item.ch).join("");
		if (displayWidth(plain) <= limit) {
			out.push(charsToParts(chars));
			continue;
		}
		let leadingCount = 0;
		while (leadingCount < chars.length && chars[leadingCount]!.ch === " ") leadingCount += 1;
		let leading = chars.slice(0, leadingCount);
		const body = chars.slice(leadingCount);
		if (body.length === 0) {
			out.push(charsToParts(takeCharsByWidth(chars, limit)[0]));
			continue;
		}
		if (charsWidth(leading) >= limit) leading = takeCharsByWidth(leading, Math.max(0, limit - 1))[0];
		const spacerPart = leading[0]?.part ?? body[0]?.part ?? basePart;
		const makeSpaces = (count: number): StyledChar<T>[] =>
			spacerPart && count > 0
				? Array.from({ length: count }, () => ({ ch: " ", part: spacerPart }))
				: [];
		const contPrefix = [...leading, ...makeSpaces(extraIndent)];
		if (charsWidth(contPrefix) >= limit) {
			contPrefix.splice(0, contPrefix.length, ...takeCharsByWidth(contPrefix, Math.max(0, limit - 1))[0]);
		}

		// Tokenize body into words; spaces between words become a single space.
		const words: StyledChar<T>[][] = [];
		let word: StyledChar<T>[] = [];
		for (const item of body) {
			if (item.ch === " ") {
				if (word.length > 0) {
					words.push(word);
					word = [];
				}
				continue;
			}
			word.push(item);
		}
		if (word.length > 0) words.push(word);

		let line: StyledChar<T>[] = [...leading];
		let lineWidth = charsWidth(line);
		let hasWord = false;
		const finishLine = (): void => {
			if (line.length > 0) out.push(charsToParts(line));
			line = [...contPrefix];
			lineWidth = charsWidth(line);
			hasWord = false;
		};

		const appendWord = (wordChars: StyledChar<T>[]): void => {
			const spacePart = wordChars[0]?.part ?? spacerPart;
			if (hasWord) line.push({ ch: " ", part: spacePart! });
			line.push(...wordChars);
		};

		for (const wordChars of words) {
			let rest = wordChars;
			while (rest.length > 0) {
				const sep = hasWord ? 1 : 0;
				const room = limit - lineWidth - sep;
				const wordWidth = charsWidth(rest);
				if (wordWidth <= room) {
					appendWord(rest);
					lineWidth += sep + wordWidth;
					hasWord = true;
					rest = [];
					continue;
				}
				if (hasWord) {
					finishLine();
					continue;
				}
				const capacity = Math.max(1, limit - lineWidth);
				let [head, tail] = takeCharsByWidth(rest, capacity);
				if (head.length === 0) [head, tail] = takeCharsByWidth(rest, limit);
				appendWord(head);
				lineWidth += charsWidth(head);
				hasWord = head.length > 0;
				rest = tail;
				if (rest.length > 0) finishLine();
			}
		}
		if (hasWord) out.push(charsToParts(line));
		else if (out.length === 0) out.push([]);
	}
	return out.length > 0 ? out : [[]];
}
