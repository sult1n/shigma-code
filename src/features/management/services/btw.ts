/**
 * Pure helpers for `/btw` side-question topics: streaming updates, record
 * ordering, copy text, formatting and small display utilities.
 */
import type { BtwHistoryRecord, BtwHistoryTurn } from "../types.ts";

/** Latest turn of a topic: last follow-up, or the base turn when there are none. */
export function latestBtwTurn(record: BtwHistoryRecord): BtwHistoryTurn {
	const followUps = record.followUps;
	return followUps && followUps.length > 0 ? followUps[followUps.length - 1]! : record;
}

/**
 * Append a streaming delta to the latest turn's answer. Returns a new record
 * (and a new followUps array when the latest turn is a follow-up); status is
 * left untouched so a running turn stays running.
 */
export function applyBtwDelta(record: BtwHistoryRecord, delta: string, now = Date.now()): BtwHistoryRecord {
	const followUps = record.followUps;
	if (followUps && followUps.length > 0) {
		const index = followUps.length - 1;
		const latest = followUps[index]!;
		const updated: BtwHistoryTurn = {
			...latest,
			answer: (latest.answer ?? "") + delta,
			updatedAt: now,
			status: latest.status,
		};
		const nextFollowUps = followUps.slice();
		nextFollowUps[index] = updated;
		return { ...record, followUps: nextFollowUps, updatedAt: now };
	}
	return {
		...record,
		answer: (record.answer ?? "") + delta,
		updatedAt: now,
		status: record.status,
	};
}

/**
 * Upsert a record by id. Existing entries keep their slot; a new entry is
 * placed to preserve newest-first order (sorted by createdAt desc when every
 * record carries a timestamp, prepended otherwise).
 */
export function replaceBtwRecord(
	records: readonly BtwHistoryRecord[],
	record: BtwHistoryRecord,
): BtwHistoryRecord[] {
	const index = records.findIndex((entry) => entry.id === record.id);
	const next = records.slice();
	if (index >= 0) {
		next[index] = record;
		return next;
	}
	if (typeof record.createdAt === "number" && next.every((entry) => typeof entry.createdAt === "number")) {
		next.push(record);
		next.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
		return next;
	}
	next.unshift(record);
	return next;
}

/**
 * Latest nonblank answer (for copying), preserving its whitespace. Falls back
 * to the latest turn's answer when no turn has visible text yet.
 */
export function getBtwAnswer(record: BtwHistoryRecord): string {
	const followUps = record.followUps;
	if (followUps) {
		for (let index = followUps.length - 1; index >= 0; index -= 1) {
			const answer = followUps[index]!.answer ?? "";
			if (answer.trim()) return answer;
		}
	}
	if ((record.answer ?? "").trim()) return record.answer;
	return latestBtwTurn(record).answer ?? "";
}

/** Human-readable status for the latest turn. */
export function btwStatusLabel(record: BtwHistoryRecord): string {
	const status = latestBtwTurn(record).status;
	switch (status) {
		case "running":
			return "Running…";
		case "complete":
			return "Complete";
		case "cancelled":
			return "Cancelled";
		case "interrupted":
			return "Interrupted";
		case "error":
			return "Error";
		default:
			return status ? status.charAt(0).toUpperCase() + status.slice(1) : "Unknown";
	}
}

/** One-line snippet for lists: collapses whitespace and truncates. */
export function shortBtwText(text: string | undefined, limit = 72): string {
	const compact = (text ?? "").replace(/\s+/g, " ").trim();
	if (limit <= 0) return "";
	if (compact.length <= limit) return compact;
	if (limit === 1) return "…";
	return `${compact.slice(0, limit - 1)}…`;
}

/**
 * A topic's answered turns as plain text: a `Q:` paragraph over its `A:`
 * answer, turn by turn. Empty while no turn has an answer.
 */
export function formatBtwConversation(record: BtwHistoryRecord): string {
	const blocks: string[] = [];
	[record, ...(record.followUps ?? [])].forEach((turn, index) => {
		const answer = (turn.answer ?? "").trim();
		if (!answer) return;
		const question = (turn.question ?? "").trim() || (index === 0 ? (record.title ?? "").trim() : "");
		blocks.push(`Q: ${question}\n\nA: ${answer}`);
	});
	return blocks.join("\n\n");
}

/** Structural guard for raw `btw_record` frames and RPC payloads. */
export function isBtwRecord(value: unknown): value is BtwHistoryRecord {
	if (!value || typeof value !== "object") return false;
	const record = value as Record<string, unknown>;
	if (typeof record.id !== "string" || record.id.length === 0) return false;
	if (typeof record.question !== "string") return false;
	if (typeof record.answer !== "string") return false;
	if (typeof record.status !== "string") return false;
	if (record.followUps !== undefined) {
		if (!Array.isArray(record.followUps)) return false;
		for (const turn of record.followUps) {
			if (!turn || typeof turn !== "object") return false;
			const entry = turn as Record<string, unknown>;
			if (typeof entry.question !== "string") return false;
			if (typeof entry.answer !== "string") return false;
			if (typeof entry.status !== "string") return false;
		}
	}
	return true;
}
