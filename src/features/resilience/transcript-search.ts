/**
 * Поиск по текущей ленте: все блоки (user, thinking, tools, assistant),
 * навигация по совпадениям и модель однострочной панели Ctrl+F.
 */
import type { SearchableBlock } from "./types.ts";
import { LineInput } from "../../format/line-input.ts";

export type SearchField = "user" | "thinking" | "assistant" | "tool-header" | "tool-details" | "tool-output" | "notice";

export type SearchMatch = {
	blockId: string;
	blockIndex: number;
	kind: string;
	field: SearchField;
	/** 0-based строка внутри поля. */
	line: number;
	start: number;
	end: number;
	/** Строка целиком — для превью. */
	text: string;
	/** Thinking/тулз свёрнут в ленте. */
	collapsed: boolean;
};

export type SearchOptions = {
	regex?: boolean;
	caseSensitive?: boolean;
};

export type SearchResult = {
	query: string;
	matches: SearchMatch[];
	index: number;
	total: number;
	error?: string;
};

function argsSummary(args: unknown): string {
	if (args === undefined || args === null) return "";
	if (typeof args === "string") return args;
	if (typeof args === "object") {
		const record = args as Record<string, unknown>;
		for (const key of ["command", "path", "pattern", "file", "query", "url"]) {
			if (typeof record[key] === "string") return record[key] as string;
		}
		try {
			return JSON.stringify(args);
		} catch {
			return "";
		}
	}
	return String(args);
}

function detailsText(details: unknown): string {
	if (details === undefined || details === null) return "";
	try {
		return typeof details === "string" ? details : JSON.stringify(details);
	} catch {
		return "";
	}
}

type FieldLine = { field: SearchField; text: string; collapsed: boolean; line: number };

function fieldLines(block: SearchableBlock): FieldLine[] {
	const collapsed = block.expanded !== true;
	switch (block.kind) {
		case "user":
			return String(block.text ?? "")
				.split("\n")
				.map((text, line) => ({ field: "user", text, collapsed: false, line }));
		case "thinking":
			return String(block.text ?? "")
				.split("\n")
				.map((text, line) => ({ field: "thinking", text, collapsed, line }));
		case "assistant":
			return String(block.text ?? "")
				.split("\n")
				.map((text, line) => ({ field: "assistant", text, collapsed: false, line }));
		case "tool": {
			const header = `● ${block.name ?? "tool"} ${argsSummary(block.args)}`.trimEnd();
			const lines: FieldLine[] = [{ field: "tool-header", text: header, collapsed, line: 0 }];
			const details = detailsText(block.details);
			if (details) {
				for (const [line, text] of details.split("\n").entries()) lines.push({ field: "tool-details", text, collapsed, line });
			}
			for (const [line, text] of String(block.output ?? "").split("\n").entries()) {
				lines.push({ field: "tool-output", text, collapsed, line });
			}
			return lines;
		}
		case "notice":
			return String(block.text ?? "")
				.split("\n")
				.map((text, line) => ({ field: "notice", text, collapsed: false, line }));
		default:
			return [];
	}
}

/** Построить все совпадения. */
export function findMatches(
	blocks: readonly SearchableBlock[],
	query: string,
	options: SearchOptions = {},
): { matches: SearchMatch[]; error?: string } {
	const q = query;
	if (!q) return { matches: [] };
	let regex: RegExp | undefined;
	if (options.regex) {
		try {
			regex = new RegExp(q, options.caseSensitive ? "g" : "gi");
		} catch (error) {
			return { matches: [], error: error instanceof Error ? error.message : "invalid regex" };
		}
	}
	const needle = options.caseSensitive ? q : q.toLowerCase();
	const matches: SearchMatch[] = [];

	blocks.forEach((block, blockIndex) => {
		for (const { field, text, collapsed, line } of fieldLines(block)) {
			if (regex) {
				regex.lastIndex = 0;
				for (let hit = regex.exec(text); hit; hit = regex.exec(text)) {
					matches.push({
						blockId: block.id,
						blockIndex,
						kind: block.kind,
						field,
						line,
						start: hit.index,
						end: hit.index + hit[0].length,
						text,
						collapsed,
					});
					if (hit[0].length === 0) regex.lastIndex += 1;
					if (regex.lastIndex > text.length) break;
				}
				continue;
			}
			const haystack = options.caseSensitive ? text : text.toLowerCase();
			let from = 0;
			for (;;) {
				const index = haystack.indexOf(needle, from);
				if (index < 0) break;
				matches.push({
					blockId: block.id,
					blockIndex,
					kind: block.kind,
					field,
					line,
					start: index,
					end: index + needle.length,
					text,
					collapsed,
				});
				from = index + Math.max(1, needle.length);
			}
		}
	});
	return { matches };
}

/** Stateful-поиск с навигацией. */
export class TranscriptSearch {
	private blocks: readonly SearchableBlock[];
	private options: SearchOptions;
	private result: SearchResult = { query: "", matches: [], index: 0, total: 0 };

	constructor(blocks: readonly SearchableBlock[] = [], options: SearchOptions = {}) {
		this.blocks = blocks;
		this.options = options;
	}

	setBlocks(blocks: readonly SearchableBlock[]): void {
		const previous = this.result;
		const selected = this.current;
		this.blocks = blocks;
		if (!previous.query) return;
		const { matches, error } = findMatches(blocks, previous.query, this.options);
		let index = matches.length > 0 ? Math.min(Math.max(previous.index, 0), matches.length - 1) : -1;
		if (selected) {
			const exact = matches.find(
				(match) =>
					match.blockId === selected.blockId &&
					match.field === selected.field &&
					match.line === selected.line &&
					match.start === selected.start &&
					match.end === selected.end,
			);
			if (exact) index = matches.indexOf(exact);
		}
		this.result = { query: previous.query, matches, index, total: matches.length, error };
	}

	/** Обновить данные без пересчёта совпадений (поиск закрыт). */
	updateBlocks(blocks: readonly SearchableBlock[]): void {
		this.blocks = blocks;
	}

	setOptions(options: SearchOptions): void {
		this.options = { ...this.options, ...options };
		if (this.result.query) this.search(this.result.query);
	}

	search(query: string): SearchResult {
		const { matches, error } = findMatches(this.blocks, query, this.options);
		this.result = { query, matches, index: matches.length > 0 ? 0 : -1, total: matches.length, error };
		return this.result;
	}

	get state(): SearchResult {
		return this.result;
	}

	get current(): SearchMatch | undefined {
		return this.result.matches[this.result.index];
	}

	get total(): number {
		return this.result.matches.length;
	}

	next(): SearchMatch | undefined {
		if (this.result.total === 0) return undefined;
		this.result = { ...this.result, index: (this.result.index + 1) % this.result.total };
		return this.current;
	}

	prev(): SearchMatch | undefined {
		if (this.result.total === 0) return undefined;
		this.result = { ...this.result, index: (this.result.index - 1 + this.result.total) % this.result.total };
		return this.current;
	}

	/** Перейти к конкретному совпадению (клик/навигация из UI). */
	select(index: number): SearchMatch | undefined {
		if (this.result.total === 0) return undefined;
		this.result = { ...this.result, index: ((index % this.result.total) + this.result.total) % this.result.total };
		return this.current;
	}

	/** Диапазоны подсветки для одного блока (все совпадения). */
	highlightsFor(blockId: string): SearchMatch[] {
		return this.result.matches.filter((match) => match.blockId === blockId);
	}
}

// ── однострочная панель ─────────────────────────────────────────────────────

export type SearchBarState = {
	open: boolean;
	query: string;
	index: number;
	total: number;
	error?: string;
	/** Позиция курсора в query (code points); без поля курсор не рисуется. */
	cursor?: number;
};

/** Разрезать query вокруг курсора (code points), не ломая суррогатные пары. */
export function splitSearchQuery(query: string, cursor: number | undefined): { before: string; after: string } {
	if (cursor === undefined) return { before: query, after: "" };
	const chars = Array.from(query);
	const at = Math.max(0, Math.min(chars.length, Math.trunc(cursor)));
	return { before: chars.slice(0, at).join(""), after: chars.slice(at).join("") };
}

/** `Find: <query>   3/14   [Enter/Shift+Enter · Esc]`; с курсором — `▏` в позиции. */
export function formatSearchBar(state: SearchBarState): string {
	const position = state.total > 0 ? `${state.index + 1}/${state.total}` : "0/0";
	const error = state.error ? `  ! ${state.error}` : "";
	const query =
		state.cursor === undefined
			? state.query
			: (() => {
					const { before, after } = splitSearchQuery(state.query, state.cursor);
					return `${before}▏${after}`;
				})();
	return `Find: ${query}   ${position}${error}   [Enter/Shift+Enter · Esc]`;
}

export type SearchKey = {
	name: string;
	shift?: boolean;
	ctrl?: boolean;
	meta?: boolean;
	option?: boolean;
	sequence?: string;
};

/** Модель панели поиска; UI-слой только рисует `formatSearchBar`. */
export class SearchBarController {
	readonly search: TranscriptSearch;
	private readonly input = new LineInput();
	private openValue = false;
	private onChange?: (state: SearchBarState) => void;

	constructor(blocks: readonly SearchableBlock[] = [], options: SearchOptions & { onChange?: (state: SearchBarState) => void } = {}) {
		this.search = new TranscriptSearch(blocks, options);
		this.onChange = options.onChange;
	}

	get isOpen(): boolean {
		return this.openValue;
	}

	get state(): SearchBarState {
		return {
			open: this.openValue,
			query: this.search.state.query,
			index: this.search.state.index,
			total: this.search.state.total,
			error: this.search.state.error,
			cursor: this.input.cursor,
		};
	}

	setBlocks(blocks: readonly SearchableBlock[]): void {
		if (this.openValue) this.search.setBlocks(blocks);
		else this.search.updateBlocks(blocks);
		// Закрытый поиск не должен дёргать панель/ScrollBox на каждый delta.
		if (this.openValue) this.emit();
	}

	open(initial = ""): void {
		this.openValue = true;
		this.input.setValue(initial, "end");
		this.search.search(initial);
		this.emit();
	}

	close(): void {
		this.openValue = false;
		this.emit();
	}

	/** true — клавиша поглощена панелью. */
	handleKey(key: SearchKey): boolean {
		if (!this.openValue) return false;
		if (key.name === "escape") {
			this.close();
			return true;
		}
		if (key.name === "return" || key.name === "enter") {
			if (key.shift) this.search.prev();
			else this.search.next();
			this.emit();
			return true;
		}
		if (!key.ctrl && !key.meta && !key.option) {
			if (key.name === "n") {
				this.search.next();
				this.emit();
				return true;
			}
			if (key.name === "N" || (key.shift && key.name === "n")) {
				this.search.prev();
				this.emit();
				return true;
			}
		}
		const before = this.input.value;
		if (this.input.handleKey(key)) {
			const after = this.input.value;
			if (after !== before) this.search.search(after);
			this.emit();
			return true;
		}
		return false;
	}

	private emit(): void {
		this.onChange?.(this.state);
	}
}
