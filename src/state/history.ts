import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface PromptHistoryIO {
	readFile(path: string): string | undefined;
	writeFile(path: string, data: string): void;
	mkdir(path: string): void;
}

export interface PromptHistoryOptions {
	limit?: number;
	path?: string;
	io?: PromptHistoryIO;
}

const DEFAULT_LIMIT = 200;

/** Файловые операции по умолчанию: ошибки чтения не считаются фатальными. */
const defaultIO: PromptHistoryIO = {
	readFile(path) {
		try {
			return readFileSync(path, "utf8");
		} catch {
			return undefined;
		}
	},
	writeFile(path, data) {
		writeFileSync(path, data, "utf8");
	},
	mkdir(path) {
		mkdirSync(path, { recursive: true });
	},
};

function parseItems(raw: string): unknown[] | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return undefined;
	}
	if (Array.isArray(parsed)) return parsed;
	if (parsed && typeof parsed === "object") {
		const record = parsed as { version?: unknown; items?: unknown };
		if (record.version === 1 && Array.isArray(record.items)) return record.items;
	}
	return undefined;
}

/** История отправленных промптов с сохранением черновика (↑/↓ в пустом инпуте). */
export class PromptHistory {
	private items: string[] = [];
	private index = 0;
	private draft = "";
	private readonly limit: number;
	private readonly path?: string;
	private readonly io: PromptHistoryIO;
	private loaded: boolean;

	constructor(options: PromptHistoryOptions = {}) {
		this.limit =
			typeof options.limit === "number" && Number.isFinite(options.limit)
				? Math.max(0, Math.floor(options.limit))
				: DEFAULT_LIMIT;
		this.path = options.path;
		this.io = options.io ?? defaultIO;
		this.loaded = !this.path;
	}

	/** Ленивая загрузка: файл читается при первом обращении к истории. */
	private ensureLoaded(): void {
		if (this.loaded) return;
		this.loaded = true;
		const path = this.path;
		if (!path) return;

		let raw: string | undefined;
		try {
			raw = this.io.readFile(path);
		} catch {
			return;
		}
		if (raw === undefined) return;

		const parsed = parseItems(raw);
		if (!parsed) return;

		const items: string[] = [];
		for (const entry of parsed) {
			if (typeof entry !== "string") continue;
			const value = entry.trim();
			if (!value) continue;
			if (items[items.length - 1] === value) continue;
			items.push(value);
		}
		this.items = this.limit === 0 ? [] : items.slice(-this.limit);
		this.index = this.items.length;
	}

	private trimToLimit(): void {
		if (this.items.length > this.limit) this.items.splice(0, this.items.length - this.limit);
	}

	/** Сохранение best-effort: ошибки записи (read-only и т.п.) проглатываются. */
	private persist(): void {
		const path = this.path;
		if (!path) return;
		const data = JSON.stringify({ version: 1, items: this.items });
		try {
			this.io.mkdir(dirname(path));
			this.io.writeFile(path, data);
		} catch {
			// История — не критичный ресурс.
		}
	}

	add(text: string): void {
		this.ensureLoaded();
		const value = text.trim();
		if (!value) return;
		if (this.items[this.items.length - 1] !== value) this.items.push(value);
		this.trimToLimit();
		this.index = this.items.length;
		this.draft = "";
		this.persist();
	}

	get size(): number {
		this.ensureLoaded();
		return this.items.length;
	}

	/** Возвращает true, если история что-то дала: текст надо подставить в инпут. */
	prev(current: string): string | undefined {
		this.ensureLoaded();
		if (this.items.length === 0) return undefined;
		if (this.index === this.items.length) this.draft = current;
		if (this.index === 0) return undefined;
		this.index -= 1;
		return this.items[this.index];
	}

	next(): string | undefined {
		this.ensureLoaded();
		if (this.items.length === 0) return undefined;
		if (this.index >= this.items.length) return undefined;
		this.index += 1;
		return this.index === this.items.length ? this.draft : this.items[this.index];
	}

	reset(): void {
		this.ensureLoaded();
		this.index = this.items.length;
		this.draft = "";
	}
}
