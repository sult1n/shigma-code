import assert from "node:assert/strict";
import test from "node:test";
import {
	activePathIds,
	buildTreeFromEntries,
	entryKind,
	entryPreview,
	flattenTree,
	formatTreeRow,
	loadSessionTree,
	TreeController,
} from "../services/tree.ts";
import type { SessionEntry, SessionTreeNode } from "../types.ts";
import { RpcError } from "../types.ts";

function entry(id: string, parentId: string | null, role: string, text: string, timestamp: string): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp,
		message: { role, content: [{ type: "text", text }] },
	};
}

function treeFixture(): { tree: SessionTreeNode[]; entries: SessionEntry[] } {
	const u1 = entry("u1", null, "user", "Сделай фичу", "2026-12-01T10:00:00.000Z");
	const a1 = entry("a1", "u1", "assistant", "План", "2026-12-01T10:01:00.000Z");
	const u2 = entry("u2", "a1", "user", "Подход A", "2026-12-01T10:02:00.000Z");
	const a2 = entry("a2", "u2", "assistant", "A готово", "2026-12-01T10:03:00.000Z");
	const u3 = entry("u3", "a1", "user", "Подход B", "2026-12-01T10:04:00.000Z");
	const tree: SessionTreeNode[] = [
		{
			entry: u1,
			children: [
				{
					entry: a1,
					children: [
						{ entry: u2, children: [{ entry: a2, children: [] }], label: "milestone" },
						{ entry: u3, children: [] },
					],
				},
			],
		},
	];
	return { tree, entries: [u1, a1, u2, a2, u3] };
}

test("tree: buildTreeFromEntries сохраняет порядок и поднимает сирот в корни", () => {
	const { entries } = treeFixture();
	const tree = buildTreeFromEntries([...entries, entry("orphan", "missing", "user", "вне дерева", "2026-12-01T10:05:00.000Z")]);
	assert.equal(tree.length, 2);
	assert.equal(tree[0]?.entry.id, "u1");
	assert.equal(tree[1]?.entry.id, "orphan");
});

test("tree: активная ветка идёт первой, leaf помечен", () => {
	const { tree } = treeFixture();
	const active = activePathIds(tree, "a2");
	assert.deepEqual([...active].sort(), ["a1", "a2", "u1", "u2"]);
	const rows = flattenTree(tree, "a2");
	assert.deepEqual(rows.map((row) => row.entry.id), ["u1", "a1", "u2", "a2", "u3"]);
	assert.deepEqual(rows.map((row) => row.active), [true, true, true, true, false]);
	const line = formatTreeRow(rows[2]!);
	assert.match(line, /•/);
	assert.match(line, /\[milestone\]/);
	assert.match(line, /user: Подход A/);
});

test("tree: отрисовка рамок и отступов", () => {
	const { tree } = treeFixture();
	const rows = flattenTree(tree, "a2");
	const lines = rows.map(formatTreeRow);
	assert.equal(lines[0], "└─ • user: Сделай фичу");
	assert.equal(lines[1], "   └─ • assistant: План");
	assert.equal(lines[4], "      └─ user: Подход B");
	assert.equal(entryKind(rows[0]!.entry), "user");
	assert.equal(entryKind({ type: "compaction", id: "c", parentId: null, timestamp: "", summary: "s" }), "summary");
	assert.equal(entryPreview({ type: "model_change", id: "m", parentId: null, timestamp: "", model: "p/m" }), "p/m");
});

test("tree: loadSessionTree падает обратно на get_entries", async () => {
	const { entries } = treeFixture();
	const source = await loadSessionTree({
		getTree: async () => {
			throw new RpcError("get_tree", "unsupported", "unknown_command");
		},
		getEntries: async () => ({ entries, leafId: "a2" }),
	});
	assert.equal(source.source, "get_entries");
	assert.equal(source.leafId, "a2");
	assert.equal(source.tree.length, 1);
});

test("tree: TreeController разбирает отказы navigate_tree", async () => {
	const make = (behaviour: () => Promise<unknown>) =>
		new TreeController({
			getTree: async () => ({ tree: [], leafId: null }),
			getEntries: async () => ({ entries: [], leafId: null }),
			navigateTree: behaviour as never,
			abortBranchSummary: () => undefined,
			setLabel: async () => undefined,
		});
	const busy = await make(async () => {
		throw new RpcError("navigate_tree", "Session busy", "session_busy");
	}).jump("e");
	assert.equal(busy.status, "busy");

	const unsupported = await make(async () => {
		throw new RpcError("navigate_tree", "ask", "ask_reanswer_unsupported");
	}).jump("e");
	assert.equal(unsupported.status, "unsupported");

	const moved = await make(async () => ({ cancelled: false, editorText: "hello" })).jump("e", { summarize: true });
	assert.deepEqual(moved, { status: "moved", editorText: "hello" });

	const cancelled = await make(async () => ({ cancelled: true, aborted: true })).jump("e");
	assert.deepEqual(cancelled, { status: "cancelled", aborted: true });
});

test("tree: внутренние custom-узлы схлопываются без потери детей", () => {
	const u = entry("u1", null, "user", "hi", "2026-12-01T10:00:00.000Z");
	const c: SessionEntry = { type: "custom", id: "c1", parentId: "u1", timestamp: "2026-12-01T10:00:30.000Z", customType: "session_activation" };
	const a = entry("a1", "c1", "assistant", "ok", "2026-12-01T10:01:00.000Z");
	const tree: SessionTreeNode[] = [{ entry: u, children: [{ entry: c, children: [{ entry: a, children: [] }] }] }];
	const rows = flattenTree(tree, "a1");
	assert.deepEqual(rows.map((row) => row.entry.id), ["u1", "a1"]);
	assert.equal(rows[1]?.depth, 1);
});

test("tree: bashExecution показывает команду, service_tier_change скрыт", () => {
	const u = entry("u1", null, "user", "hi", "2026-12-01T10:00:00.000Z");
	const tier: SessionEntry = { type: "service_tier_change", id: "s1", parentId: "u1", timestamp: "2026-12-01T10:00:10.000Z" };
	const bash: SessionEntry = {
		type: "message",
		id: "b1",
		parentId: "s1",
		timestamp: "2026-12-01T10:00:20.000Z",
		message: { role: "bashExecution", command: "echo hi", content: [] },
	};
	const tree: SessionTreeNode[] = [{ entry: u, children: [{ entry: tier, children: [{ entry: bash, children: [] }] }] }];
	const rows = flattenTree(tree, "b1");
	assert.deepEqual(rows.map((row) => row.entry.id), ["u1", "b1"]);
	assert.equal(rows[1]?.kind, "tool");
	assert.equal(rows[1]?.preview, "! echo hi");
});
