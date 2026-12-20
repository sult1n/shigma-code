import assert from "node:assert/strict";
import test from "node:test";
import type { BtwHistoryRecord } from "../types.ts";
import {
	applyBtwDelta,
	btwStatusLabel,
	formatBtwConversation,
	getBtwAnswer,
	isBtwRecord,
	latestBtwTurn,
	replaceBtwRecord,
	shortBtwText,
} from "../services/btw.ts";

function record(overrides: Partial<BtwHistoryRecord> = {}): BtwHistoryRecord {
	return {
		id: "r1",
		question: "What is this?",
		answer: "An answer",
		status: "complete",
		createdAt: 1000,
		updatedAt: 1000,
		leafId: null,
		...overrides,
	};
}

test("latestBtwTurn returns the last follow-up or the base turn", () => {
	const base = record();
	assert.equal(latestBtwTurn(base), base);
	const followUp = { question: "more", answer: "detail", status: "running" };
	const withFollowUp = record({ followUps: [followUp] });
	assert.equal(latestBtwTurn(withFollowUp), followUp);
});

test("applyBtwDelta appends to latest follow-up immutably and keeps running", () => {
	const followUp = {
		question: "follow up",
		answer: "hel",
		status: "running",
		createdAt: 1500,
		updatedAt: 1500,
	};
	const base = record({ status: "complete", answer: "first", followUps: [followUp] });
	const next = applyBtwDelta(base, "lo", 2000);

	assert.notEqual(next, base);
	assert.notEqual(next.followUps, base.followUps);
	assert.notEqual(next.followUps?.[0], base.followUps?.[0]);
	assert.equal(base.followUps?.[0]?.answer, "hel");
	assert.equal(base.followUps?.[0]?.updatedAt, 1500);
	assert.equal(base.answer, "first");
	assert.equal(next.followUps?.[0]?.answer, "hello");
	assert.equal(next.followUps?.[0]?.updatedAt, 2000);
	assert.equal(next.followUps?.[0]?.status, "running");
	assert.equal(next.status, "complete");
});

test("applyBtwDelta appends to the base turn when there are no follow-ups", () => {
	const base = record({ answer: "Ab", status: "running", updatedAt: 1000 });
	const next = applyBtwDelta(base, "c", 1234);
	assert.notEqual(next, base);
	assert.equal(base.answer, "Ab");
	assert.equal(next.answer, "Abc");
	assert.equal(next.status, "running");
	assert.equal(next.updatedAt, 1234);
});

test("replaceBtwRecord upserts existing entries in place", () => {
	const a = record({ id: "a", createdAt: 300 });
	const b = record({ id: "b", createdAt: 200 });
	const c = record({ id: "c", createdAt: 100 });
	const updatedB = record({ id: "b", createdAt: 200, answer: "updated" });
	const next = replaceBtwRecord([a, b, c], updatedB);
	assert.deepEqual(
		next.map((entry) => [entry.id, entry.answer]),
		[
			["a", "An answer"],
			["b", "updated"],
			["c", "An answer"],
		],
	);
	assert.deepEqual(
		[a, b, c].map((entry) => entry.answer),
		["An answer", "An answer", "An answer"],
	);
});

test("replaceBtwRecord inserts new records newest-first by createdAt", () => {
	const older = record({ id: "old", createdAt: 100 });
	const newer = record({ id: "new", createdAt: 300 });
	const middle = record({ id: "mid", createdAt: 200 });
	const list = replaceBtwRecord([older], newer);
	assert.deepEqual(
		replaceBtwRecord(list, middle).map((entry) => entry.id),
		["new", "mid", "old"],
	);
});

test("replaceBtwRecord prepends new records when timestamps are unavailable", () => {
	const existing = record({ id: "old", createdAt: undefined });
	const fresh = record({ id: "new", createdAt: undefined });
	const next = replaceBtwRecord([existing], fresh);
	assert.deepEqual(
		next.map((entry) => entry.id),
		["new", "old"],
	);
});

test("getBtwAnswer prefers latest nonblank follow-up answer", () => {
	const base = record({ answer: "base answer" });
	assert.equal(getBtwAnswer(base), "base answer");
	const withFollowUps = record({
		answer: "base answer",
		followUps: [
			{ question: "q1", answer: "first follow", status: "complete" },
			{ question: "q2", answer: "  ", status: "complete" },
		],
	});
	assert.equal(getBtwAnswer(withFollowUps), "first follow");
});

test("getBtwAnswer falls back to latest turn answer when nothing is nonblank", () => {
	const base = record({ answer: "  base blank  " });
	assert.equal(getBtwAnswer(base), "  base blank  ");
	const withFollowUp = record({
		answer: "   ",
		followUps: [{ question: "q", answer: "  later blank  ", status: "running" }],
	});
	assert.equal(getBtwAnswer(withFollowUp), "  later blank  ");
});

test("formatBtwConversation formats only answered turns", () => {
	const base = record({
		question: "First question?",
		answer: " First answer. ",
		followUps: [
			{ question: "Second?", answer: "   ", status: "running" },
			{ question: "Third?", answer: "Third answer.", status: "complete" },
		],
	});
	assert.equal(
		formatBtwConversation(base),
		"Q: First question?\n\nA: First answer.\n\nQ: Third?\n\nA: Third answer.",
	);
	assert.equal(
		formatBtwConversation(record({ question: "Unanswered", answer: "", status: "running" })),
		"",
	);
});

test("isBtwRecord validates shape and follow-ups", () => {
	assert.equal(isBtwRecord(record()), true);
	assert.equal(isBtwRecord(record({ followUps: [{ question: "q", answer: "a", status: "complete" }] })), true);
	assert.equal(isBtwRecord(null), false);
	assert.equal(isBtwRecord("nope"), false);
	assert.equal(isBtwRecord({ id: "x", question: "q", answer: "a" }), false);
	assert.equal(isBtwRecord({ id: "x", question: "q", answer: "a", status: "complete", followUps: [{}] }), false);
});

test("btwStatusLabel and shortBtwText produce human text", () => {
	assert.equal(btwStatusLabel(record({ status: "running" })), "Running…");
	assert.equal(btwStatusLabel(record({ status: "complete" })), "Complete");
	assert.equal(btwStatusLabel(record({ status: "cancelled" })), "Cancelled");
	assert.equal(btwStatusLabel(record({ status: "interrupted" })), "Interrupted");
	assert.equal(btwStatusLabel(record({ status: "error" })), "Error");
	assert.equal(shortBtwText("  hello\n\n  world  "), "hello world");
	assert.equal(shortBtwText("abcdefghij", 6), "abcde…");
});
