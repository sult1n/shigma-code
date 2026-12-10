import assert from "node:assert/strict";
import test from "node:test";
import { OmpRpcBackend } from "../src/backend/rpc.ts";
import type { BackendEvent } from "../src/state/types.ts";

function fakeBackend() {
	const backend = new OmpRpcBackend();
	const events: BackendEvent[] = [];
	const sent: Array<Record<string, unknown>> = [];
	backend.onEvent((event) => events.push(event));
	(backend as unknown as { send(frame: Record<string, unknown>): void }).send = (frame) => {
		sent.push(frame);
	};
	const dispatch = (frame: Record<string, unknown>) =>
		(backend as unknown as { handleFrame(frame: Record<string, unknown>): void }).handleFrame(frame);
	return { backend, events, sent, dispatch };
}

test("omp command_output: каждая строка становится notice", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({ type: "command_output", text: "line one\nline two\n" });
	const notices = events.filter((event) => event.type === "notice");
	assert.deepEqual(
		notices.map((event) => (event as Extract<BackendEvent, { type: "notice" }>).text),
		["line one", "line two"],
	);
});

test("omp prompt_result: локальное завершение превращается в command_result", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({ type: "prompt_result", id: "prompt-7", agentInvoked: false, status: "completed" });
	const result = events.find((event) => event.type === "command_result");
	assert.ok(result);
	assert.equal(result.id, "prompt-7");
	assert.equal(result.agentInvoked, false);
	assert.equal(result.status, "completed");
});

test("omp config_update: перезапрашивает get_state", () => {
	const { sent, dispatch } = fakeBackend();
	dispatch({ type: "config_update", model: { provider: "p", id: "m" } });
	assert.ok(sent.some((frame) => frame.type === "get_state"));
});

test("queuePrompt: follow_up-кадр без ожидания", () => {
	const { backend, sent } = fakeBackend();
	backend.queuePrompt("next task");
	const frame = sent.find((entry) => entry.type === "follow_up");
	assert.ok(frame);
	assert.equal(frame.message, "next task");
});

test("queue_update: liveSteered-записи не показываются", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({ type: "queue_update", steering: ["a", "b"], followUp: ["c"], liveSteered: 1 });
	const queue = events.find((event) => event.type === "queue") as Extract<BackendEvent, { type: "queue" }>;
	assert.ok(queue);
	assert.deepEqual(queue.steering, ["b"]);
	assert.deepEqual(queue.followUp, ["c"]);
});

test("runPrompt: резолвится ответом prompt с id и agentInvoked", async () => {
	const { backend, sent, dispatch } = fakeBackend();
	const promise = backend.runPrompt("/slow");
	const frame = sent.find((entry) => entry.type === "prompt");
	assert.ok(frame);
	assert.equal(frame.message, "/slow");
	dispatch({ id: frame.id, type: "response", command: "prompt", success: true, data: { agentInvoked: false } });
	const result = await promise;
	assert.equal(result.agentInvoked, false);
	assert.equal(result.id, frame.id);
});

test("omp prompt_result aborted: завершает локальную команду", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({ type: "prompt_result", id: "prompt-9", agentInvoked: true, status: "aborted" });
	const result = events.find((event) => event.type === "command_result");
	assert.ok(result);
	assert.equal(result.status, "aborted");
});

test("omp auto_retry + пустой content: ошибка не теряется и ход завершается", () => {
	const { events, dispatch } = fakeBackend();
	const assistant = () => ({
		role: "assistant",
		content: [],
		stopReason: "error",
		errorMessage: "Connection timeout",
		usage: { output: 0 },
	});
	dispatch({ type: "turn_start" });
	dispatch({
		type: "auto_retry_start",
		attempt: 1,
		maxAttempts: 3,
		delayMs: 5000,
		errorMessage: "Connection timeout",
	});
	dispatch({ type: "message_end", message: assistant() });
	dispatch({ type: "turn_end", message: assistant(), toolResults: [] });
	// Не терминальный agent_end (omp isTerminal:false / Pi willRetry:true).
	dispatch({ type: "agent_end", messages: [assistant()], isTerminal: false, yielded: false });
	assert.equal(events.filter((event) => event.type === "turn_metrics").length, 0);
	dispatch({ type: "auto_retry_end", success: false, attempt: 1, finalError: "Connection timeout" });
	dispatch({ type: "agent_end", messages: [assistant()], isTerminal: true, yielded: true });

	const retry = events.find((event) => event.type === "retry_start") as Extract<BackendEvent, { type: "retry_start" }>;
	assert.ok(retry);
	assert.equal(retry.attempt, 1);
	assert.equal(retry.maxAttempts, 3);
	assert.equal(retry.errorMessage, "Connection timeout");
	const retryEnd = events.find((event) => event.type === "retry_end") as Extract<BackendEvent, { type: "retry_end" }>;
	assert.ok(retryEnd);
	assert.equal(retryEnd.success, false);
	assert.equal(retryEnd.finalError, "Connection timeout");

	const errors = events.filter((event) => event.type === "turn_error") as Extract<BackendEvent, { type: "turn_error" }>[];
	assert.equal(errors[0]?.message, "Connection timeout");
	assert.equal(errors[0]?.stopReason, "error");
	assert.equal(errors[0]?.duplicate, false);
	const terminal = errors.find((event) => event.terminal);
	assert.ok(terminal, "ошибка должна завершать Gen Bar");
	assert.equal(terminal.duplicate, true, "повтор turn_end/agent_end не дублирует блок");
	assert.equal(events.filter((event) => event.type === "turn_metrics").length, 1);
});

test("omp aborted по Esc не показывается как Error", () => {
	const { backend, events, dispatch } = fakeBackend();
	backend.abort();
	dispatch({
		type: "message_end",
		message: { role: "assistant", content: [], stopReason: "aborted", errorMessage: "Request was aborted" },
	});
	dispatch({ type: "turn_end", message: { role: "assistant", content: [], stopReason: "aborted" }, toolResults: [] });
	assert.equal(events.filter((event) => event.type === "turn_error").length, 0);
});

test("omp retry_fallback_applied: событие доходит до UI", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({
		type: "retry_fallback_applied",
		from: "anthropic/claude-sonnet-4-5:high",
		to: "openai/gpt-4o-mini",
		role: "default",
		reason: "overloaded",
	});
	const fallback = events.find((event) => event.type === "retry_fallback") as Extract<BackendEvent, { type: "retry_fallback" }>;
	assert.ok(fallback);
	assert.equal(fallback.from, "anthropic/claude-sonnet-4-5:high");
	assert.equal(fallback.to, "openai/gpt-4o-mini");
	assert.equal(fallback.reason, "overloaded");
});

test("omp async job: startedAt не сбрасывается на каждом update", () => {
	const { events, dispatch } = fakeBackend();
	const partial = (text: string) => ({
		type: "tool_execution_update",
		toolCallId: "call-1",
		toolName: "bash",
		args: { command: "npm test -- --watch" },
		partialResult: {
			content: [{ type: "text", text }],
			details: { async: { state: "running", jobId: "job-1", type: "bash" } },
		},
	});
	dispatch(partial("one"));
	dispatch(partial("two"));
	const jobs = events.filter((event) => event.type === "job_update") as Extract<BackendEvent, { type: "job_update" }>[];
	assert.equal(jobs.length, 2);
	assert.equal(jobs[0]!.job.startedAt, jobs[1]!.job.startedAt);
	assert.equal(jobs[1]!.job.output, "two");
});

test("omp subagent_progress: recentTools с argsKey даёт реальный путь, а не `● read`", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({
		type: "subagent_progress",
		payload: {
			progress: {
				id: "DemoScout2",
				agent: "task",
				status: "running",
				currentTool: "read",
				currentToolArgs: "src/backend/rpc.ts",
				currentToolArgsKey: "path",
				recentTools: [
					{ tool: "read", args: "src/backend/rpc.ts", argsKey: "path" },
					{ tool: "grep", args: "set_model", argsKey: "pattern" },
				],
				toolCount: 2,
				durationMs: 65_000,
			},
		},
	});
	const update = events.find((event) => event.type === "subagent_update") as Extract<BackendEvent, { type: "subagent_update" }>;
	assert.ok(update);
	assert.equal(update.agent.id, "DemoScout2");
	assert.equal(update.agent.name, "DemoScout2", "id, not the generic agent type");
	assert.ok(update.agent.action?.includes("Read src/backend/rpc.ts"), update.agent.action);
	assert.ok(update.agent.logs?.some((line) => line === "● Read src/backend/rpc.ts"), JSON.stringify(update.agent.logs));
	assert.ok(update.agent.logs?.some((line) => line === "● Searched 'set_model'"), JSON.stringify(update.agent.logs));
	assert.ok(!update.agent.logs?.includes("● read"), JSON.stringify(update.agent.logs));
});

test("omp subagent_event: tool_execution_start форматирует path/offset через общий форматтер", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({
		type: "subagent_event",
		payload: {
			id: "DemoScout2",
			event: { type: "tool_execution_start", toolName: "read", args: { path: "src/state/reducer.ts", offset: 10, limit: 5 } },
		},
	});
	const update = events.find((event) => event.type === "subagent_update") as Extract<BackendEvent, { type: "subagent_update" }>;
	assert.ok(update?.agent.logs?.includes("● Read src/state/reducer.ts (lines 10–14)"), JSON.stringify(update?.agent.logs));
});

test("omp todo_execution_end: details.phases сразу обновляют state.todos", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({
		type: "tool_execution_end",
		toolCallId: "todo-1",
		toolName: "todo",
		result: {
			details: {
				op: "init",
				phases: [{ name: "Демо 2", tasks: [
					{ content: "Inspect", status: "pending" },
					{ content: "Wire", status: "pending" },
					{ content: "Verify", status: "pending" },
				] }],
			},
		},
	});
	const update = events.find((event) => event.type === "todos_update") as Extract<BackendEvent, { type: "todos_update" }>;
	assert.ok(update);
	assert.equal(update.phases[0]?.name, "Демо 2");
	assert.equal(update.phases[0]?.tasks.length, 3);
	assert.equal(update.phases[0]?.tasks[0]?.status, "pending");
});

test("omp todo_reminder: плоский todos оборачивается в фазу, todo_auto_clear очищает", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({ type: "todo_reminder", todos: [{ content: "a", status: "pending" }], attempt: 1, maxAttempts: 2 });
	const update = events.find((event) => event.type === "todos_update") as Extract<BackendEvent, { type: "todos_update" }>;
	assert.ok(update);
	assert.equal(update.phases[0]?.name, "Todos");
	assert.equal(update.phases[0]?.tasks[0]?.content, "a");
	events.length = 0;
	dispatch({ type: "todo_auto_clear" });
	const cleared = events.find((event) => event.type === "todos_update") as Extract<BackendEvent, { type: "todos_update" }>;
	assert.ok(cleared);
	assert.deepEqual(cleared.phases, []);
});
