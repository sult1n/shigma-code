/** Режимы отображения стримящихся tool call и разбор partial JSON. */
import { summarizeTool } from "./tools.ts";

export type ToolDisplayVariant = 1 | 2 | 3 | 4;
export const TOOL_DISPLAY_VARIANTS = [1, 2, 3, 4] as const;
export const DEFAULT_TOOL_DISPLAY_VARIANT: ToolDisplayVariant = 2;

const VARIANT_ALIASES: Record<string, ToolDisplayVariant> = {
	"1": 1,
	live: 1,
	"live-line": 1,
	"live-1-line": 1,
	"2": 2,
	tail: 2,
	"auto-tail": 2,
	"auto-tail-3": 2,
	"3": 3,
	full: 3,
	"full-stream": 3,
	stream: 3,
	"4": 4,
	"gen-bar": 4,
	"gen-bar-only": 4,
};

export function normalizeToolDisplayVariant(value: unknown): ToolDisplayVariant {
	if (typeof value === "number" && Number.isFinite(value)) {
		const rounded = Math.trunc(value);
		if (rounded >= 1 && rounded <= 4) return rounded as ToolDisplayVariant;
		return DEFAULT_TOOL_DISPLAY_VARIANT;
	}
	if (typeof value === "string") {
		const key = value.trim().toLowerCase();
		if (key in VARIANT_ALIASES) return VARIANT_ALIASES[key]!;
	}
	return DEFAULT_TOOL_DISPLAY_VARIANT;
}

export function nextToolDisplayVariant(current: ToolDisplayVariant, direction = 1): ToolDisplayVariant {
	const index = TOOL_DISPLAY_VARIANTS.indexOf(current);
	const base = index < 0 ? DEFAULT_TOOL_DISPLAY_VARIANT - 1 : index;
	const size = TOOL_DISPLAY_VARIANTS.length;
	return TOOL_DISPLAY_VARIANTS[(((base + direction) % size) + size) % size]!;
}

export function toolDisplayVariantLabel(variant: ToolDisplayVariant): string {
	switch (variant) {
		case 1:
			return "1 · Live 1-line";
		case 2:
			return "2 · Auto-tail (3 lines)";
		case 3:
			return "3 · Full stream";
		case 4:
			return "4 · Gen bar only";
	}
}

type JsonStringRead = { value: string; end: number; closed: boolean };

function skipWhitespace(raw: string, index: number): number {
	let cursor = index;
	while (cursor < raw.length && /\s/.test(raw[cursor]!)) cursor += 1;
	return cursor;
}

/** Прочитать (возможно недописанную) JSON-строку; `start` — сразу после открывающей кавычки. */
function readJsonStringBody(raw: string, start: number): JsonStringRead {
	let out = "";
	let index = start;
	while (index < raw.length) {
		const char = raw[index]!;
		if (char === "\"") return { value: out, end: index + 1, closed: true };
		if (char !== "\\") {
			out += char;
			index += 1;
			continue;
		}
		if (index + 1 >= raw.length) return { value: out, end: raw.length, closed: false };
		const escape = raw[index + 1]!;
		switch (escape) {
			case "\"":
			case "\\":
			case "/":
				out += escape;
				index += 2;
				break;
			case "b":
				out += "\b";
				index += 2;
				break;
			case "f":
				out += "\f";
				index += 2;
				break;
			case "n":
				out += "\n";
				index += 2;
				break;
			case "r":
				out += "\r";
				index += 2;
				break;
			case "t":
				out += "\t";
				index += 2;
				break;
			case "u": {
				const hex = raw.slice(index + 2, index + 6);
				if (!/^[0-9a-fA-F]{4}$/.test(hex)) return { value: out, end: raw.length, closed: false };
				out += String.fromCharCode(Number.parseInt(hex, 16));
				index += 6;
				break;
			}
			default:
				// Недописанный/неизвестный escape: показываем символ как есть.
				out += escape;
				index += 2;
		}
	}
	return { value: out, end: raw.length, closed: false };
}

function skipJsonValue(raw: string, start: number): number {
	let index = skipWhitespace(raw, start);
	if (index >= raw.length) return index;
	const first = raw[index]!;
	if (first === "\"") return readJsonStringBody(raw, index + 1).end;
	if (first === "{" || first === "[") {
		let depth = 0;
		while (index < raw.length) {
			const char = raw[index]!;
			if (char === "\"") {
				index = readJsonStringBody(raw, index + 1).end;
				continue;
			}
			if (char === "{" || char === "[") depth += 1;
			else if (char === "}" || char === "]") {
				depth -= 1;
				if (depth <= 0) return index + 1;
			}
			index += 1;
		}
		return index;
	}
	while (index < raw.length && raw[index] !== "," && raw[index] !== "}") index += 1;
	return index;
}

/**
 * Достать строковое поле верхнего уровня из полного или частично
 * пришедшего JSON без ожидания закрывающей кавычки/скобки.
 */
export function extractPartialJsonString(raw: string, key: string): string | undefined {
	if (!raw) return undefined;
	const start = raw.indexOf("{");
	if (start < 0) return undefined;
	let index = start + 1;
	while (index < raw.length) {
		index = skipWhitespace(raw, index);
		if (index >= raw.length || raw[index] === "}") break;
		if (raw[index] === ",") {
			index += 1;
			continue;
		}
		if (raw[index] !== "\"") {
			index += 1;
			continue;
		}
		const keyRead = readJsonStringBody(raw, index + 1);
		if (!keyRead.closed) break;
		index = skipWhitespace(raw, keyRead.end);
		if (raw[index] !== ":") {
			index += 1;
			continue;
		}
		index = skipWhitespace(raw, index + 1);
		if (raw[index] === "\"") {
			const valueRead = readJsonStringBody(raw, index + 1);
			if (keyRead.value === key) return valueRead.value;
			if (!valueRead.closed) break;
			index = valueRead.end;
			continue;
		}
		const next = skipJsonValue(raw, index);
		index = next > index ? next : index + 1;
	}
	return undefined;
}

export type ComposingPreviewRow =
	| { kind: "code"; line: number; text: string }
	| { kind: "diff"; sign: "+" | "-"; text: string }
	| { kind: "text"; text: string };

export type ComposingToolPreview = {
	/** `<verb> <target>` без точки. */
	label: string;
	/** Метаданные без скобок: `writing · 3 lines · 42 B`. */
	meta: string;
	rows: ComposingPreviewRow[];
	previewKind: "code" | "diff" | "bash" | "none";
	/** Известный тул (write/edit/bash) с собственным live-preview. */
	supported: boolean;
};

const WRITE_TOOLS: Record<string, true> = { write: true, write_file: true, create: true };
const EDIT_TOOLS: Record<string, true> = { edit: true, edited: true, multiedit: true, apply_patch: true };
const BASH_TOOLS: Record<string, true> = { bash: true, shell: true, exec: true, powershell: true, sh: true };

function splitLines(text: string | undefined): string[] {
	return text ? text.split("\n") : [];
}

function editPreviewRows(
	oldText: string | undefined,
	newText: string | undefined,
	patch: string | undefined,
): ComposingPreviewRow[] {
	if (oldText !== undefined || newText !== undefined) {
		const rows: ComposingPreviewRow[] = [];
		for (const line of splitLines(oldText)) rows.push({ kind: "diff", sign: "-", text: line });
		for (const line of splitLines(newText)) rows.push({ kind: "diff", sign: "+", text: line });
		return rows;
	}
	if (!patch) return [];
	const rows: ComposingPreviewRow[] = [];
	for (const line of patch.split("\n")) {
		if (line.startsWith("+++") || line.startsWith("---")) continue;
		if (line.startsWith("+")) rows.push({ kind: "diff", sign: "+", text: line.slice(1) });
		else if (line.startsWith("-")) rows.push({ kind: "diff", sign: "-", text: line.slice(1) });
	}
	return rows;
}

/**
 * Разобрать стримящиеся аргументы tool call в заголовок и строки preview.
 * Повторяет эвристики reference-прототипа для write/edit/bash; остальные
 * инструменты получают компактный заголовок из уже известных полей.
 */
export function parseComposingTool(name: string, rawArgs: string): ComposingToolPreview {
	const tool = name.trim().toLowerCase();
	const bytes = rawArgs.length;
	const path =
		extractPartialJsonString(rawArgs, "path") ??
		extractPartialJsonString(rawArgs, "file_path") ??
		extractPartialJsonString(rawArgs, "file");
	const command =
		extractPartialJsonString(rawArgs, "command") ??
		extractPartialJsonString(rawArgs, "cmd") ??
		extractPartialJsonString(rawArgs, "script");
	const content = extractPartialJsonString(rawArgs, "content");
	const oldText = extractPartialJsonString(rawArgs, "oldText") ?? extractPartialJsonString(rawArgs, "old_string");
	const newText = extractPartialJsonString(rawArgs, "newText") ?? extractPartialJsonString(rawArgs, "new_string");
	const patch = extractPartialJsonString(rawArgs, "input") ?? extractPartialJsonString(rawArgs, "patch");

	if (WRITE_TOOLS[tool] === true) {
		const lines = splitLines(content);
		const rows: ComposingPreviewRow[] = lines.map((text, index) => ({ kind: "code", line: index + 1, text }));
		const label = path ? `Write ${path}` : "Preparing write…";
		const meta = content !== undefined ? `writing · ${lines.length} lines · ${bytes} B` : `${bytes} B`;
		return { label, meta, rows, previewKind: "code", supported: true };
	}

	if (EDIT_TOOLS[tool] === true) {
		const rows = editPreviewRows(oldText, newText, patch);
		const label = path ? `Edit ${path}` : "Preparing edit…";
		const meta = rows.length > 0 ? `writing patch · ${rows.length} lines · ${bytes} B` : `${bytes} B`;
		return { label, meta, rows, previewKind: "diff", supported: true };
	}

	if (BASH_TOOLS[tool] === true) {
		const shortCmd = command
			? command.length > 62
				? `${command.slice(0, 62)}…`
				: command
			: undefined;
		const label = command ? `Bash ${shortCmd}` : "Preparing bash…";
		const meta = command ? `${command.length} chars` : `${bytes} B`;
		const rows: ComposingPreviewRow[] = splitLines(command).map((text) => ({ kind: "text", text }));
		return { label, meta, rows, previewKind: "bash", supported: true };
	}

	if (!name.trim()) {
		return { label: "Preparing tool…", meta: bytes > 0 ? `${bytes} B` : "", rows: [], previewKind: "none", supported: false };
	}
	const partialArgs: Record<string, unknown> = {};
	if (path !== undefined) partialArgs.path = path;
	if (command !== undefined) partialArgs.command = command;
	const pattern = extractPartialJsonString(rawArgs, "pattern") ?? extractPartialJsonString(rawArgs, "query");
	if (pattern !== undefined) partialArgs.pattern = pattern;
	const summary = summarizeTool(name, partialArgs, undefined, "pending");
	return {
		label: summary.label,
		meta: bytes > 0 ? `${bytes} B` : "",
		rows: [],
		previewKind: "none",
		supported: false,
	};
}
