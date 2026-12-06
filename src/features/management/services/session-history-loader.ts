/**
 * Загрузка истории сессии: сначала постранично (`get_messages_page`), затем
 * fallback на монолитный `get_messages` для старых omp. Ошибки/таймауты
 * пробрасываются наверх, чтобы main мог прочитать локальный `.jsonl`.
 */
import { RpcError } from "../types.ts";
import type { RpcActions, RpcMessagesPage } from "./rpc-actions.ts";

export type SessionHistorySource = "rpc-page" | "rpc-monolithic";

export type LoadedSessionHistory = {
	messages: unknown[];
	total: number;
	source: SessionHistorySource;
	pages: number;
	warnings: string[];
};

export type LoadSessionHistoryOptions = {
	/** Размер страницы, 1..500. */
	pageSize?: number;
	maxPages?: number;
	/** Таймаут одной страницы: не даём одному битому кадру висеть 60s. */
	pageTimeoutMs?: number;
	monolithTimeoutMs?: number;
	maxBusyRetries?: number;
	retryDelayMs?: number;
};

type HistoryActions = Pick<RpcActions, "getMessages" | "getMessagesPage">;

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 256;
const DEFAULT_MAX_PAGES = 1000;
const DEFAULT_PAGE_TIMEOUT_MS = 20_000;
const DEFAULT_MONOLITH_TIMEOUT_MS = 30_000;
const DEFAULT_BUSY_RETRIES = 4;

function clampInteger(value: number | undefined, min: number, max: number, fallback: number): number {
	if (!Number.isFinite(value)) return fallback;
	return Math.max(min, Math.min(max, Math.floor(value!)));
}

function delay(ms: number): Promise<void> {
	return ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));
}

function isUnsupportedPageError(error: unknown): boolean {
	if (!(error instanceof RpcError)) return false;
	if (error.code === "unsupported" || error.code === "unknown_command" || error.code === "not_supported" || error.code === "method_not_found") {
		return true;
	}
	// RpcError.message = `${command}: ${message}`, поэтому срезаем префикс,
	// иначе любая ошибка страницы выглядит как «unknown command».
	const message = error.message.replace(/^get_messages_page:\s*/i, "");
	return /unknown command|not supported|method not found|unrecognized command|invalid command/i.test(message);
}

async function loadPages(
	actions: HistoryActions,
	options: Required<Pick<LoadSessionHistoryOptions, "pageSize" | "maxPages" | "pageTimeoutMs" | "maxBusyRetries" | "retryDelayMs">>,
	warnings: string[],
): Promise<LoadedSessionHistory> {
	const seenCursors = new Set<string>();
	const messages: unknown[] = [];
	let cursor: string | undefined;
	let total: number | undefined;
	let pages = 0;
	let staleRestart = false;
	let busyRetries = 0;

	for (; pages < options.maxPages; ) {
		let page: RpcMessagesPage;
		try {
			page = await actions.getMessagesPage(cursor, options.pageSize, { timeoutMs: options.pageTimeoutMs });
		} catch (error) {
			if (error instanceof RpcError && error.code === "stale_cursor" && !staleRestart) {
				// Курсор устарел (сессия изменилась между страницами): начинаем заново.
				staleRestart = true;
				cursor = undefined;
				total = undefined;
				messages.length = 0;
				seenCursors.clear();
				warnings.push("history cursor became stale; restarted pagination");
				continue;
			}
			if (error instanceof RpcError && error.code === "session_busy" && busyRetries < options.maxBusyRetries) {
				busyRetries += 1;
				await delay(options.retryDelayMs);
				continue;
			}
			throw error;
		}

		if (!Array.isArray(page.messages)) throw new RpcError("get_messages_page", "invalid messages array", "invalid_response");
		if (typeof page.totalMessages === "number" && Number.isFinite(page.totalMessages)) {
			if (total === undefined) total = page.totalMessages;
			else if (total !== page.totalMessages) {
				throw new RpcError("get_messages_page", `inconsistent total: ${total} -> ${page.totalMessages}`, "inconsistent_total");
			}
		}
		messages.push(...page.messages);
		pages += 1;

		const next = typeof page.nextCursor === "string" && page.nextCursor ? page.nextCursor : undefined;
		if (!next) break;
		if (seenCursors.has(next)) throw new RpcError("get_messages_page", `repeated cursor ${next}`, "cursor_cycle");
		if (next === cursor) throw new RpcError("get_messages_page", "cursor did not advance", "cursor_cycle");
		seenCursors.add(next);
		cursor = next;
	}

	if (pages >= options.maxPages) {
		warnings.push(`history pagination stopped after ${options.maxPages} pages`);
	}
	if (total !== undefined && messages.length !== total) {
		throw new RpcError("get_messages_page", `incomplete history: ${messages.length}/${total} messages`, "incomplete");
	}
	return {
		messages,
		total: total ?? messages.length,
		source: "rpc-page",
		pages,
		warnings,
	};
}

export async function loadSessionHistory(
	actions: HistoryActions,
	options: LoadSessionHistoryOptions = {},
): Promise<LoadedSessionHistory> {
	const warnings: string[] = [];
	const pageOptions = {
		pageSize: clampInteger(options.pageSize, 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE),
		maxPages: clampInteger(options.maxPages, 1, 10_000, DEFAULT_MAX_PAGES),
		pageTimeoutMs: clampInteger(options.pageTimeoutMs, 1_000, 120_000, DEFAULT_PAGE_TIMEOUT_MS),
		maxBusyRetries: clampInteger(options.maxBusyRetries, 0, 20, DEFAULT_BUSY_RETRIES),
		retryDelayMs: clampInteger(options.retryDelayMs, 0, 10_000, 150),
	};

	try {
		return await loadPages(actions, pageOptions, warnings);
	} catch (error) {
		if (!isUnsupportedPageError(error)) throw error;
		warnings.push("get_messages_page is not supported; falling back to get_messages");
		const data = await actions.getMessages({
			timeoutMs: clampInteger(options.monolithTimeoutMs, 1_000, 120_000, DEFAULT_MONOLITH_TIMEOUT_MS),
		});
		if (!Array.isArray(data.messages)) throw new RpcError("get_messages", "invalid messages array", "invalid_response");
		return {
			messages: data.messages,
			total: data.messages.length,
			source: "rpc-monolithic",
			pages: 1,
			warnings,
		};
	}
}
