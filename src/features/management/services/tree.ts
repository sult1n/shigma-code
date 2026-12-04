/**
 * Дерево диалога: построение из `get_tree` (или из плоских `get_entries`),
 * разворачивание в строки с рамками, прыжки и метки через `navigate_tree`.
 */
import {
	type NavigateTreeResult,
	type SessionEntry,
	type SessionTreePayload,
	type SessionTreeNode,
	RpcError,
} from "../types.ts";
import type { RpcActions } from "./rpc-actions.ts";

export type TreeRow = {
	entry: SessionEntry;
	depth: number;
	/** Находится на активной ветке (root → leaf). */
	active: boolean;
	/** Последний ребёнок своего родителя. */
	isLast: boolean;
	/** Для каждого уровня: был ли предок последним (нужно для `│`). */
	guides: boolean[];
	label?: string;
	kind: EntryKind;
	preview: string;
	hasChildren: boolean;
	childCount: number;
};

export type EntryKind = "user" | "assistant" | "tool" | "system" | "summary" | "model" | "thinking" | "label" | "custom" | "entry";

/** Построить дерево из плоского списка (fallback, если `get_tree` не поддержан). */
export function buildTreeFromEntries(entries: readonly SessionEntry[]): SessionTreeNode[] {
	const nodes = new Map<string, SessionTreeNode>();
	const roots: SessionTreeNode[] = [];
	for (const entry of entries) nodes.set(entry.id, { entry, children: [] });
	const orphaned: SessionTreeNode[] = [];
	for (const entry of entries) {
		const node = nodes.get(entry.id)!;
		if (!entry.parentId) {
			roots.push(node);
			continue;
		}
		const parent = nodes.get(entry.parentId);
		// Потерянный/самоссылочный родитель становится корнем — как в omp.
		if (!parent || entry.parentId === entry.id) orphaned.push(node);
		else parent.children.push(node);
	}
	const sortRecursive = (list: SessionTreeNode[]) => {
		list.sort((a, b) => a.entry.timestamp.localeCompare(b.entry.timestamp));
		for (const node of list) sortRecursive(node.children);
	};
	roots.push(...orphaned);
	sortRecursive(roots);
	return roots;
}

/** id всех предков leafId включительно. */
export function activePathIds(tree: readonly SessionTreeNode[], leafId: string | null): Set<string> {
	const active = new Set<string>();
	if (!leafId) return active;
	const find = (nodes: readonly SessionTreeNode[], path: string[]): string[] | undefined => {
		for (const node of nodes) {
			const next = [...path, node.entry.id];
			if (node.entry.id === leafId) return next;
			const deeper = find(node.children, next);
			if (deeper) return deeper;
		}
		return undefined;
	};
	const path = find(tree, []);
	for (const id of path ?? []) active.add(id);
	return active;
}

/**
 * Внутренние custom-узлы (session_activation, service_tier_change и т.п.)
 * не несут смысла для навигации: поднимаем их детей к родителю.
 */
function pruneInternalCustom(nodes: readonly SessionTreeNode[]): SessionTreeNode[] {
	const out: SessionTreeNode[] = [];
	for (const node of nodes) {
		const children = pruneInternalCustom(node.children);
		const internal = (entryKind(node.entry) === "custom" && !node.label) || node.entry.type === "service_tier_change";
		if (internal) out.push(...children);
		else out.push({ ...node, children });
	}
	return out;
}

/** Развернуть дерево в строки в порядке обхода (активная ветка сверху). */
export function flattenTree(tree: readonly SessionTreeNode[], leafId: string | null): TreeRow[] {
	const active = activePathIds(tree, leafId);
	const rows: TreeRow[] = [];
	const visible = pruneInternalCustom(tree);
	const walk = (nodes: readonly SessionTreeNode[], depth: number, guides: boolean[]) => {
		// Ветку с активным leaf ставим первой, остальные — по timestamp.
		const sorted = [...nodes].sort((a, b) => {
			const aActive = subtreeContains(a, active);
			const bActive = subtreeContains(b, active);
			if (aActive !== bActive) return aActive ? -1 : 1;
			return a.entry.timestamp.localeCompare(b.entry.timestamp);
		});
		sorted.forEach((node, index) => {
			const isLast = index === sorted.length - 1;
			const entry = node.entry;
			rows.push({
				entry,
				depth,
				active: active.has(entry.id),
				isLast,
				guides,
				label: node.label,
				kind: entryKind(entry),
				preview: entryPreview(entry),
				hasChildren: node.children.length > 0,
				childCount: node.children.length,
			});
			walk(node.children, depth + 1, [...guides, isLast]);
		});
	};
	walk(visible, 0, []);
	return rows;
}

function subtreeContains(node: SessionTreeNode, ids: ReadonlySet<string>): boolean {
	if (ids.has(node.entry.id)) return true;
	return node.children.some((child) => subtreeContains(child, ids));
}

/** Категория записи для отрисовки/фильтра. */
export function entryKind(entry: SessionEntry): EntryKind {
	if (entry.type === "message") {
		const role = entry.message?.role ?? "";
		if (role === "user") return "user";
		if (role === "assistant") return "assistant";
		if (role === "toolResult" || role === "tool" || role === "bashExecution") return "tool";
		if (role === "system") return "system";
		return "entry";
	}
	switch (entry.type) {
		case "compaction":
		case "branch_summary":
			return "summary";
		case "model_change":
			return "model";
		case "thinking_level_change":
			return "thinking";
		case "label":
			return "label";
		case "custom":
		case "custom_message":
			return "custom";
		default:
			return "entry";
	}
}

function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const record = block as Record<string, unknown>;
		if (typeof record.text === "string") parts.push(record.text);
	}
	return parts.join(" ");
}

/** Короткое описание записи (как строка /tree у omp). */
export function entryPreview(entry: SessionEntry, max = 80): string {
	let text = "";
	switch (entry.type) {
		case "message": {
			const role = entry.message?.role ?? "message";
			if (role === "bashExecution") {
				text = `! ${String((entry.message as Record<string, unknown>)?.command ?? "bash")}`;
			} else if (role === "toolResult" || role === "tool") {
				text = `${String((entry.message as Record<string, unknown>)?.toolName ?? "tool")}`;
			} else {
				text = contentText(entry.message?.content);
			}
			break;
		}
		case "compaction":
		case "branch_summary":
			text = String(entry.summary ?? "");
			break;
		case "model_change":
			text = String(entry.model ?? (entry.provider && entry.modelId ? `${entry.provider}/${entry.modelId}` : ""));
			break;
		case "thinking_level_change":
			text = String(entry.thinkingLevel ?? "");
			break;
		case "session_info":
			text = String(entry.name ?? "");
			break;
		case "custom":
		case "custom_message":
			text = String(entry.customType ?? entry.name ?? "custom");
			break;
		default:
			text = String(entry.type);
	}
	const clean = text.replace(/\s+/g, " ").trim();
	if (clean.length <= max) return clean;
	return `${clean.slice(0, max - 1)}…`;
}

/** Текстовый префикс рамки: `│  ├─ ` и т. п. */
export function treePrefix(row: TreeRow): string {
	let prefix = "";
	for (const ancestorIsLast of row.guides) prefix += ancestorIsLast ? "   " : "│  ";
	return `${prefix}${row.isLast ? "└─ " : "├─ "}`;
}

/** Одна строка дерева: `├─ • user: "Привет"`. */
export function formatTreeRow(row: TreeRow): string {
	const mark = row.active ? "• " : "";
	const label = row.label ? `[${row.label}] ` : "";
	const kind = row.kind === "entry" ? row.entry.type : row.kind;
	return `${treePrefix(row)}${mark}${label}${kind}: ${row.preview}`;
}

/** Полная текстовая отрисовка (для demo-harness/логов). */
export function treeLines(rows: readonly TreeRow[]): string[] {
	return rows.map(formatTreeRow);
}

/** Загрузить дерево: `get_tree`, при ошибке — `get_entries` + построение. */
export async function loadSessionTree(actions: Pick<RpcActions, "getTree" | "getEntries">): Promise<SessionTreePayload & { source: "get_tree" | "get_entries" }> {
	try {
		const payload = await actions.getTree();
		return { tree: payload.tree ?? [], leafId: payload.leafId ?? null, source: "get_tree" };
	} catch (error) {
		if (!(error instanceof RpcError) || error.code === "disposed" || error.code === "timeout") throw error;
		const { entries, leafId } = await actions.getEntries();
		return { tree: buildTreeFromEntries(entries), leafId, source: "get_entries" };
	}
}

export type TreeJumpOutcome =
	| { status: "moved"; editorText?: string }
	| { status: "cancelled"; aborted?: boolean }
	| { status: "busy"; error: string }
	| { status: "unsupported"; error: string }
	| { status: "failed"; error: string; code?: string };

/**
 * Обёртка `navigate_tree` с разбором кодов отказа:
 * `session_busy`, `ask_reanswer_unsupported`, `entry_not_found`.
 */
export class TreeController {
	private readonly actions: Pick<RpcActions, "getTree" | "getEntries" | "navigateTree" | "abortBranchSummary" | "setLabel">;

	constructor(actions: TreeController["actions"]) {
		this.actions = actions;
	}

	async load(): Promise<{ rows: TreeRow[]; leafId: string | null; source: "get_tree" | "get_entries" }> {
		const payload = await loadSessionTree(this.actions);
		return { rows: flattenTree(payload.tree, payload.leafId), leafId: payload.leafId, source: payload.source };
	}

	async jump(entryId: string, options: { summarize?: boolean; customInstructions?: string; timeoutMs?: number } = {}): Promise<TreeJumpOutcome> {
		try {
			const result: NavigateTreeResult = await this.actions.navigateTree(entryId, options);
			if (result.cancelled) return { status: "cancelled", aborted: result.aborted };
			return { status: "moved", editorText: result.editorText };
		} catch (error) {
			const code = error instanceof RpcError ? error.code : undefined;
			const message = error instanceof Error ? error.message : String(error);
			if (code === "session_busy") return { status: "busy", error: message };
			if (code === "ask_reanswer_unsupported") return { status: "unsupported", error: message };
			return { status: "failed", error: message, code };
		}
	}

	async setLabel(entryId: string, label?: string): Promise<void> {
		await this.actions.setLabel(entryId, label);
	}

	abortSummary(): void {
		this.actions.abortBranchSummary();
	}
}
