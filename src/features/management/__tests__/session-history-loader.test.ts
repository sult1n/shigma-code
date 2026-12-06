import assert from "node:assert/strict";
import test from "node:test";
import { RpcError } from "../types.ts";
import { loadSessionHistory } from "../services/session-history-loader.ts";

function page(messages: unknown[], total: number, next?: string) {
	return { messages, totalMessages: total, ...(next ? { nextCursor: next } : {}) };
}

test("history loader: обходит все страницы по nextCursor", async () => {
	const calls: Array<string | undefined> = [];
	const all = Array.from({ length: 350 }, (_, index) => ({ role: "user", content: [{ type: "text", text: `m${index}` }] }));
	const actions = {
		async getMessagesPage(cursor?: string, limit = 100) {
			calls.push(cursor);
			const start = cursor ? Number(cursor) : 0;
			const end = Math.min(all.length, start + limit);
			return page(all.slice(start, end), all.length, end < all.length ? String(end) : undefined);
		},
		async getMessages() {
			throw new Error("must not call monolithic");
		},
	};
	const loaded = await loadSessionHistory(actions, { pageSize: 100, retryDelayMs: 0 });
	assert.equal(loaded.messages.length, 350);
	assert.equal(loaded.pages, 4);
	assert.equal(loaded.source, "rpc-page");
	assert.deepEqual(calls, [undefined, "100", "200", "300"]);
});

test("history loader: повторяет session_busy и начинает заново после stale_cursor", async () => {
	let busy = 0;
	let stale = false;
	let calls = 0;
	const actions = {
		async getMessagesPage(cursor?: string) {
			calls += 1;
			if (busy < 2) {
				busy += 1;
				throw new RpcError("get_messages_page", "busy", "session_busy");
			}
			if (!stale && cursor === "100") {
				stale = true;
				throw new RpcError("get_messages_page", "stale", "stale_cursor");
			}
			if (!cursor) return page([{ n: 1 }], 2, "100");
			return page([{ n: 2 }], 2);
		},
		async getMessages() {
			throw new Error("no");
		},
	};
	const loaded = await loadSessionHistory(actions, { retryDelayMs: 0 });
	assert.equal(loaded.messages.length, 2);
	assert.equal(calls, 6); // 2 busy + первая страница + stale + рестарт + две успешные
	assert.ok(loaded.warnings.some((warning) => warning.includes("stale")));
});

test("history loader: fallback на get_messages для старого omp", async () => {
	let mono = 0;
	const actions = {
		async getMessagesPage() {
			throw new RpcError("get_messages_page", "unknown command: get_messages_page", "unsupported");
		},
		async getMessages() {
			mono += 1;
			return { messages: [{ role: "user" }, { role: "assistant" }] };
		},
	};
	const loaded = await loadSessionHistory(actions, { retryDelayMs: 0 });
	assert.equal(mono, 1);
	assert.equal(loaded.source, "rpc-monolithic");
	assert.equal(loaded.messages.length, 2);
});

test("history loader: цикл курсоров отклоняется", async () => {
	const actions = {
		async getMessagesPage() {
			return page([{ n: 1 }], 10, "same");
		},
		async getMessages() {
			return { messages: [] };
		},
	};
	await assert.rejects(() => loadSessionHistory(actions, { retryDelayMs: 0 }), /repeated cursor/);
});
