import assert from "node:assert/strict";
import test from "node:test";
import { compactToolDetails } from "../details.ts";
import { applyEvent, initialState } from "../reducer.ts";

test("details: trace/newText выкидываются, UI-поля и diff остаются", () => {
	const compact = compactToolDetails({
		trace: { units: Array.from({ length: 1000 }, (_, index) => ({ index, script: "x".repeat(1000) })) },
		newText: "x".repeat(100_000),
		oldText: "y".repeat(100_000),
		diff: "+1|added\n-2|removed",
		async: { jobId: "job-1" },
		phases: [{ name: "Demo", tasks: [{ content: "do it", status: "pending" }] }],
		exitCode: 0,
	}) as Record<string, unknown>;
	assert.equal(compact.trace, undefined);
	assert.equal(compact.newText, undefined);
	assert.equal(compact.oldText, undefined);
	assert.equal(compact.diff, "+1|added\n-2|removed");
	assert.deepEqual(compact.async, { jobId: "job-1" });
	assert.equal((compact.phases as Array<{ tasks: unknown[] }>)[0]?.tasks.length, 1);
	assert.equal(compact.exitCode, 0);
});

test("details: длинный diff обрезается, вложенные массивы ограничены", () => {
	const diff = "x".repeat(300 * 1024);
	const compact = compactToolDetails({
		diff,
		jobs: Array.from({ length: 500 }, (_, index) => ({ jobId: `j${index}` })),
	}) as Record<string, unknown>;
	assert.ok((compact.diff as string).length < diff.length);
	assert.match(compact.diff as string, /truncated/);
	assert.equal((compact.jobs as unknown[]).length, 200);
});

test("details: live tool_result сохраняется без trace", () => {
	let state = applyEvent(initialState(), { type: "tool_call", id: "t1", name: "bash", args: {} });
	state = applyEvent(state, {
		type: "tool_result",
		id: "t1",
		ok: true,
		output: "ok",
		details: { trace: { units: ["x".repeat(10000)] }, exitCode: 0, async: { jobId: "j" } },
		durationMs: 1,
	});
	const tool = state.blocks.find((block) => block.kind === "tool");
	assert.ok(tool && tool.kind === "tool");
	const details = tool.details as Record<string, unknown>;
	assert.equal(details.trace, undefined);
	assert.equal(details.exitCode, 0);
	assert.deepEqual(details.async, { jobId: "j" });
});
