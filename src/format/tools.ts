import { firstFormQuestion } from "../features/management/services/ask-form.ts";

/** Однострочные резюме вызовов инструментов в стиле референса. */
export type ToolKind = "read" | "edit" | "bash" | "search" | "other";

export type ToolSummary = {
	/** Текст без точки и без цветов: `Read ~/.zshrc (lines 110–118)`. */
	label: string;
	kind: ToolKind;
	/** Приглушённый хвост: `waiting for answer below…`. */
	detail?: string;
};

const MAX = 120;

function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

function clip(text: string, limit = MAX): string {
	const value = oneLine(text);
	return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

export function shortenHome(path: string, home = process.env.HOME ?? ""): string {
	if (home && path.startsWith(home)) return `~${path.slice(home.length)}`;
	return path;
}

/** Кратко: `Postgres`, `A, B`, `custom: …`, `key=value`. */
function askAnswerSummary(details: Record<string, unknown>): string {
	const notes = details.notes && typeof details.notes === "object" ? (details.notes as Record<string, unknown>) : {};
	const noteText = Object.values(notes)
		.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
		.join("; ");
	const answers = details.answers;
	if (Array.isArray(answers)) {
		const text = answers
			.map((entry) => {
				if (!entry || typeof entry !== "object") return "";
				const record = entry as Record<string, unknown>;
				if (Array.isArray(record.selectedOptions)) {
					const labels = record.selectedOptions.filter((value): value is string => typeof value === "string");
					const custom = typeof record.customInput === "string" ? record.customInput : "";
					return [...labels, custom ? `"${custom}"` : ""].filter(Boolean).join(", ");
				}
				if (typeof record.answer === "string") return record.answer;
				return "";
			})
			.filter(Boolean)
			.join(" · ");
		return [text, noteText ? `note: ${noteText}` : ""].filter(Boolean).join(" · ");
	}
	const data = details.data;
	if (data && typeof data === "object") {
		const text = Object.entries(data as Record<string, unknown>)
			.map(([key, value]) => `${key}=${Array.isArray(value) ? value.join(", ") : String(value)}`)
			.join(" · ");
		return [text, noteText ? `note: ${noteText}` : ""].filter(Boolean).join(" · ");
	}
	return noteText ? `note: ${noteText}` : "";
}

function str(args: Record<string, unknown>, ...keys: string[]): string | undefined {
	for (const key of keys) {
		const value = args[key];
		if (typeof value === "string" && value.trim()) return value;
	}
	return undefined;
}

type DiffStat = { added: number; removed: number };

/** Строка diff из omp: `<prefix><line>|text`, prefix = " ", "-", "+". */
export type DiffRow = { kind: "context" | "add" | "remove"; line: number; text: string };

/** Разбирает `details.diff` omp (` 1|alpha`, `-2|beta`, `+2|BETA`). */
export function parseOmpDiff(diff: string | undefined): DiffRow[] {
	if (!diff) return [];
	const rows: DiffRow[] = [];
	for (const raw of diff.split("\n")) {
		if (!raw) continue;
		const match = /^(\s|[-+])(\d+)\|(.*)$/.exec(raw);
		if (!match) continue;
		const marker = match[1]!;
		const line = Number(match[2]);
		const text = match[3] ?? "";
		const kind = marker === "+" ? "add" : marker === "-" ? "remove" : "context";
		rows.push({ kind, line, text });
	}
	return rows;
}

/** Write: если diff не пришёл, считаем содержимое созданного файла добавленным. */
function writeStat(args: Record<string, unknown>, details: unknown): DiffStat | undefined {
	const fromDetails = diffStat(details);
	if (fromDetails) return fromDetails;
	const content = typeof args.content === "string" ? args.content : "";
	if (!content) return undefined;
	return { added: content.replace(/\n$/, "").split("\n").length, removed: 0 };
}

/** Строки содержимого для Write: номер строки + текст. */
export function contentRows(content: string | undefined): DiffRow[] {
	if (!content) return [];
	return content.replace(/\n$/, "").split("\n").map((text, index) => ({
		kind: "context" as const,
		line: index + 1,
		text,
	}));
}

/** Считает `+N -M`: сначала по `details.diff` omp, затем по stats/patch. */
export function diffStat(details: unknown): DiffStat | undefined {
	if (details && typeof details === "object") {
		const ompDiff = (details as Record<string, unknown>).diff;
		if (typeof ompDiff === "string" && ompDiff.trim()) {
			const rows = parseOmpDiff(ompDiff);
			return {
				added: rows.filter((row) => row.kind === "add").length,
				removed: rows.filter((row) => row.kind === "remove").length,
			};
		}
	}
	if (!details || typeof details !== "object") return undefined;
	const record = details as Record<string, unknown>;
	for (const key of ["diffStats", "stats", "changes"]) {
		const value = record[key];
		if (value && typeof value === "object") {
			const v = value as Record<string, unknown>;
			const added = Number(v.added ?? v.additions ?? v.add);
			const removed = Number(v.removed ?? v.deletions ?? v.del);
			if (Number.isFinite(added) || Number.isFinite(removed)) {
				return { added: Number.isFinite(added) ? added : 0, removed: Number.isFinite(removed) ? removed : 0 };
			}
		}
	}
	const patch = str(record, "patch", "diff", "unified");
	if (!patch) return undefined;
	let added = 0;
	let removed = 0;
	for (const line of patch.split("\n")) {
		if (line.startsWith("+") && !line.startsWith("+++")) added++;
		else if (line.startsWith("-") && !line.startsWith("---")) removed++;
	}
	return { added, removed };
}

/** Диапазон строк: `(lines 110–118)` из details.range или из аргументов. */
function lineRange(args: Record<string, unknown>): string | undefined {
	const offset = Number(args.offset);
	const limit = Number(args.limit);
	if (Number.isFinite(offset) && offset > 0) {
		const start = offset;
		const end = Number.isFinite(limit) && limit > 0 ? offset + limit - 1 : start;
		return start === end ? ` (line ${start})` : ` (lines ${start}–${end})`;
	}
	const range = args.range;
	if (range && typeof range === "object") {
		const r = range as Record<string, unknown>;
		const start = Number(r.start);
		const end = Number(r.end);
		if (Number.isFinite(start) && Number.isFinite(end)) return ` (lines ${start}–${end})`;
	}
	return undefined;
}

function tokenNumber(value: unknown): number | undefined {
	const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
	return Number.isFinite(number) && number >= 0 ? number : undefined;
}

/** Компактное число токенов для строки компакции: `12.3k`, `4.1k`, `1.0M`. */
function compactTokens(value: number): string {
	if (value < 1000) return `${Math.round(value)}`;
	if (value < 1_000_000) {
		const thousands = value / 1000;
		const rounded = Math.round(thousands * 10) / 10;
		return thousands < 100 ? `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}k` : `${Math.round(thousands)}k`;
	}
	if (value !== 1_000_000 && value < 1_050_000) return `${Math.round(value / 1000)}k`;
	return `${(value / 1_000_000).toFixed(1)}M`;
}

/** `● Read ~/.zshrc (lines 110–118)` */
export function summarizeTool(name: string, args: unknown, details?: unknown, status?: string): ToolSummary {
	const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
	const tool = name.toLowerCase();

	if (tool === "ask" || tool === "ask_user_question") {
		const pending = status === "pending";
		if (pending) return { label: "Asking user", kind: "other", detail: "waiting for answer below…" };
		const record = (details && typeof details === "object" ? details : {}) as Record<string, unknown>;
		if (record.cancelled === true) return { label: "Asked user", kind: "other", detail: "skipped" };
		const questions = Array.isArray(a.questions) ? a.questions : [];
		const firstQuestion =
			questions.length > 0 && questions[0] && typeof questions[0] === "object" && typeof (questions[0] as Record<string, unknown>).question === "string"
				? String((questions[0] as Record<string, unknown>).question)
				: firstFormQuestion(typeof a.html === "string" ? a.html : "");
		const title = firstQuestion ? `"${clip(firstQuestion, 70)}"` : "user";
		const answerText = askAnswerSummary(record);
		const prefix = questions.length > 1 ? `Asked ${questions.length} questions` : `Asked ${title}`;
		return { label: clip(`${prefix} → ${answerText || "no answer"}`), kind: "other" };
	}

	if (tool === "read" || tool === "cat") {
		const path = shortenHome(str(a, "path", "file_path", "file") ?? "?");
		return { label: `Read ${path}${lineRange(a) ?? ""}`, kind: "read" };
	}

	if (tool === "edit" || tool === "write" || tool === "multiedit") {
		const path = shortenHome(str(a, "path", "file_path", "file") ?? "?");
		const stats = tool === "write" ? writeStat(a, details) : diffStat(details);
		const statText = stats ? ` (+${stats.added} -${stats.removed})` : "";
		const verb = tool === "write" ? "Wrote" : "Edited";
		return { label: `${verb} ${path}${statText}`, kind: "edit" };
	}

	if (tool === "bash" || tool === "shell" || tool === "powershell" || tool === "exec") {
		const command = clip(str(a, "command", "cmd", "script") ?? "?");
		if (a.shell === true) return { label: `! ${command}`, kind: "bash" };
		return { label: `Ran ${command}`, kind: "bash" };
	}

	if (tool === "grep" || tool === "search" || tool === "rg") {
		const pattern = clip(str(a, "pattern", "query") ?? "?");
		const path = str(a, "path", "file_path", "glob");
		return {
			label: path ? `Searched '${pattern}' in ${shortenHome(path)}` : `Searched '${pattern}'`,
			kind: "search",
		};
	}

	if (tool === "glob" || tool === "find" || tool === "ls") {
		const pattern = clip(str(a, "pattern", "glob", "path") ?? "?");
		return { label: `Listed ${shortenHome(pattern)}`, kind: "search" };
	}

	if (tool === "compact") {
		if (status === "pending") return { label: "Compacting context", kind: "other", detail: "esc to cancel" };
		const record = (details && typeof details === "object" ? details : {}) as Record<string, unknown>;
		const before = tokenNumber(a.before ?? a.tokensBefore ?? record.before ?? record.tokensBefore);
		const after = tokenNumber(a.after ?? a.tokensAfter ?? record.after ?? record.tokensAfter);
		let label = "Compacted context";
		if (before !== undefined && after !== undefined) label += ` (${compactTokens(before)} → ${compactTokens(after)})`;
		else if (before !== undefined) label += ` (${compactTokens(before)} tokens)`;
		if (record.aborted === true) return { label, kind: "other", detail: "cancelled" };
		if (record.skipped === true) return { label, kind: "other", detail: "skipped" };
		if (record.error !== undefined || status === "error") return { label, kind: "other", detail: "failed" };
		return { label, kind: "other" };
	}

	const payload = str(a, "path", "file_path", "command", "query", "pattern");
	const label = payload ? `${name} ${clip(shortenHome(payload))}` : name;
	return { label, kind: "other" };
}

/** Вызовы, которые omp монтирует через bash (`details.toolCommands`), разворачиваем в человеческие. */
export function expandToolCommands(details: unknown): Array<{ name: string; args: Record<string, unknown> }> {
	if (!details || typeof details !== "object") return [];
	const commands = (details as Record<string, unknown>).toolCommands;
	if (!Array.isArray(commands)) return [];
	const out: Array<{ name: string; args: Record<string, unknown> }> = [];
	for (const entry of commands) {
		if (!entry || typeof entry !== "object") continue;
		const record = entry as Record<string, unknown>;
		const name = typeof record.name === "string" ? record.name : typeof record.tool === "string" ? record.tool : "";
		const args = (record.args ?? record.arguments ?? {}) as Record<string, unknown>;
		if (name) out.push({ name, args });
	}
	return out;
}
