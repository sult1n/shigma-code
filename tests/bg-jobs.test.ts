import assert from "node:assert/strict";
import test from "node:test";
import { applyEvent, initialState } from "../src/state/reducer.ts";
import { dockLine, isRealBackgroundJob } from "../src/format/dock.ts";

test("task/субагент не считается bg job", () => {
	const state = applyEvent(initialState(), {
		type: "job_update",
		job: {
			id: "agent-1",
			command: "Audit rpc",
			status: "running",
			startedAt: Date.now(),
			agentId: "DemoScout2",
		},
	});
	const job = state.jobs[0]!;
	assert.equal(isRealBackgroundJob(job), false);
	assert.ok(!dockLine(state, Date.now()).segments.some((segment) => segment.includes("bg job")));
});

test("bg jobs считает только реальные bash-джобы", () => {
	let state = applyEvent(initialState(), {
		type: "job_update",
		job: { id: "bg_19", command: "timeout 240 ...", status: "running", startedAt: Date.now(), type: "bash" },
	});
	state = applyEvent(state, {
		type: "job_update",
		job: { id: "agent-1", command: "Audit rpc", status: "running", startedAt: Date.now(), type: "task", agentId: "a1" },
	});
	const line = dockLine(state, Date.now()).segments.join(" · ");
	assert.match(line, /⚙ 1 bg job/);
	assert.ok(!line.includes("Audit rpc"), line);
});
