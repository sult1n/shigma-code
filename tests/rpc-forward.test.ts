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

test("sendPrompt/queuePrompt/steerPrompt: images уходят в RPC без клиентских метаданных", () => {
	const { backend, sent } = fakeBackend();
	const image = {
		type: "image" as const,
		data: "AAAA",
		mimeType: "image/png",
		detail: "high" as const,
		name: "shot.png",
		width: 640,
		height: 480,
		size: 3,
	};
	backend.sendPrompt("look", [image]);
	backend.queuePrompt("later", [image]);
	backend.steerPrompt("now", [image]);
	for (const type of ["prompt", "follow_up", "steer"]) {
		const frame = sent.find((entry) => entry.type === type);
		assert.ok(frame, type);
		assert.deepEqual(frame.images, [{ type: "image", data: "AAAA", mimeType: "image/png", detail: "high" }]);
		const sentImage = (frame.images as Array<Record<string, unknown>>)[0]!;
		assert.equal(Object.hasOwn(sentImage, "name"), false);
	}
});

test("message_end с картинкой: user_message получает mime и не теряет image-only prompt", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({
		type: "message_end",
		messageId: "msg-img-1",
		message: {
			role: "user",
			content: [
				{ type: "text", text: "что на скрине?" },
				{ type: "image", data: "AAAA", mimeType: "image/webp" },
			],
		},
	});
	let user = events.find((event) => event.type === "user_message") as Extract<BackendEvent, { type: "user_message" }>;
	assert.ok(user);
	assert.equal(user.text, "что на скрине?");
	assert.deepEqual(user.images, ["image/webp"]);

	dispatch({
		type: "message_end",
		messageId: "msg-img-2",
		message: { role: "user", content: [{ type: "text", text: "" }, { type: "image", data: "AAAA", mimeType: "image/png" }] },
	});
	user = events.filter((event) => event.type === "user_message").at(-1) as Extract<BackendEvent, { type: "user_message" }>;
	assert.equal(user.text, "");
	assert.deepEqual(user.images, ["image/png"]);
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

test("omp wait: details.jobs закрывает Background bash и фиксирует длительность", () => {
	const { events, dispatch } = fakeBackend();
	const startedAt = Date.now() - 3_000;
	dispatch({
		type: "tool_execution_update",
		toolCallId: "wait-1",
		toolName: "wait",
		args: {},
		partialResult: { details: { op: "wait", jobs: [{ id: "job-1", label: "timeout 240 ...", status: "running", durationMs: 2_900 }] } },
	});
	dispatch({
		type: "tool_execution_end",
		toolCallId: "wait-1",
		toolName: "wait",
		result: {
			content: [{ type: "text", text: "## Completed (1)" }],
			details: {
				op: "wait",
				jobs: [{ id: "job-1", label: "timeout 240 ...", status: "completed", durationMs: 3_000, settledAtMs: startedAt + 3_000 }],
			},
		},
	});
	const jobs = events.filter((event) => event.type === "job_update") as Extract<BackendEvent, { type: "job_update" }>[];
	assert.equal(jobs.length, 2);
	assert.equal(jobs[0]!.job.status, "running");
	assert.equal(jobs[1]!.job.status, "done");
	assert.equal(jobs[1]!.job.finishedAt, startedAt + 3_000);
	assert.equal(jobs[1]!.job.command, "timeout 240 ...");
	assert.equal(jobs[0]!.job.startedAt, jobs[1]!.job.startedAt, "старт не сбрасывается");
});

test("omp wait: snapshot субагента не превращается в bg bash", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({
		type: "tool_execution_end",
		toolCallId: "wait-task",
		toolName: "wait",
		result: {
			content: [{ type: "text", text: "## Still Running (1)" }],
			details: { op: "wait", jobs: [{ agentId: "DemoScout2", label: "Audit rpc", status: "running", durationMs: 30_400 }] },
		},
	});
	const job = (events.find((event) => event.type === "job_update") as Extract<BackendEvent, { type: "job_update" }>).job;
	assert.equal(job.id, "DemoScout2");
	assert.equal(job.type, "task", "субагент живёт во вкладке agents, а не bg job");
});

test("omp Esc: терминальный agent_end сохраняет реальное время, без 0ms", (t) => {
	t.mock.timers.enable({ apis: ["Date"] });
	const { backend, events, dispatch } = fakeBackend();
	const assistant = { role: "assistant", model: "demo/model", content: [], usage: { output: 10, totalTokens: 1_000 } };
	t.mock.timers.setTime(1_000);
	backend.sendPrompt("stop me");
	dispatch({ type: "message_start", message: { role: "assistant" } });
	t.mock.timers.setTime(1_200);
	backend.abort();
	t.mock.timers.setTime(1_800);
	dispatch({ type: "agent_end", messages: [assistant], isTerminal: true, yielded: true });
	const metrics = events.find((event) => event.type === "turn_metrics") as Extract<BackendEvent, { type: "turn_metrics" }>;
	assert.ok(metrics);
	assert.equal(metrics.durationMs, 800, "prompt → abort, не 0");
	// Повторный terminal agent_end не перезаписывает футер нулём.
	dispatch({ type: "agent_end", messages: [assistant], isTerminal: true, yielded: true });
	assert.equal(events.filter((event) => event.type === "turn_metrics").length, 1);
});

test("omp async-result: автодоставка закрывает джобу", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({
		type: "tool_execution_update",
		toolCallId: "bash-1",
		toolName: "bash",
		args: { command: "timeout 240 ..." },
		partialResult: { details: { async: { state: "running", jobId: "job-9", type: "bash" } } },
	});
	dispatch({
		type: "message_end",
		message: {
			role: "custom",
			customType: "async-result",
			details: { jobs: [{ jobId: "job-9", status: "completed", durationMs: 12_000 }] },
		},
	});
	const jobs = events.filter((event) => event.type === "job_update") as Extract<BackendEvent, { type: "job_update" }>[];
	const last = jobs.at(-1)!;
	assert.equal(last.job.id, "job-9");
	assert.equal(last.job.status, "done");
});

test("omp get_state hasPendingAsyncWork=false закрывает оставшиеся running-джобы", () => {
	const { events, sent, dispatch } = fakeBackend();
	dispatch({
		type: "tool_execution_update",
		toolCallId: "bash-1",
		toolName: "bash",
		args: { command: "timeout 240 ..." },
		partialResult: { details: { async: { state: "running", jobId: "job-9", type: "bash" } } },
	});
	// get_state после терминального agent_end — именно там omp отдаёт
	// hasPendingAsyncWork=false при завершившейся фоновой работе.
	dispatch({ type: "turn_start", turnIndex: 0 });
	dispatch({ type: "agent_end", messages: [], isTerminal: true, yielded: true });
	const request = sent.findLast((frame) => frame.type === "get_state");
	assert.ok(request, "agent_end запрашивает get_state");
	dispatch({
		id: request.id,
		type: "response",
		command: "get_state",
		success: true,
		data: { hasPendingAsyncWork: false, contextUsage: { tokens: 9_200, contextWindow: 1_049_000 } },
	});
	const jobs = events.filter((event) => event.type === "job_update") as Extract<BackendEvent, { type: "job_update" }>[];
	assert.equal(jobs.at(-1)!.job.status, "done");
	const state = events.filter((event) => event.type === "state_update").at(-1) as Extract<BackendEvent, { type: "state_update" }>;
	assert.equal(state.state.pendingAsyncWork, false);
});

test("omp agent_end не публикует устаревший hasPendingAsyncWork=false", () => {
	const { events, dispatch } = fakeBackend();
	// Ранний get_state: на тот момент фоновой работы не было.
	dispatch({ id: "state-0", type: "response", command: "get_state", success: true, data: { hasPendingAsyncWork: false } });
	dispatch({
		type: "tool_execution_update",
		toolCallId: "bash-1",
		toolName: "bash",
		args: { command: "timeout 240 ..." },
		partialResult: { details: { async: { state: "running", jobId: "job-live", type: "bash" } } },
	});
	dispatch({ type: "turn_start", turnIndex: 0 });
	dispatch({ type: "agent_end", messages: [], isTerminal: true, yielded: true });
	const states = events.filter((event) => event.type === "state_update") as Extract<BackendEvent, { type: "state_update" }>[];
	assert.equal(
		states.filter((event) => event.state.pendingAsyncWork === false).length,
		0,
		"pendingAsyncWork публикуется только свежим get_state после agent_end",
	);
	const jobs = events.filter((event) => event.type === "job_update") as Extract<BackendEvent, { type: "job_update" }>[];
	assert.equal(jobs.at(-1)!.job.status, "running", "живая джоба не закрыта устаревшим state");
});

test("omp ход: футер получает полное wall-clock время, tok/s — время стриминга", (t) => {
	t.mock.timers.enable({ apis: ["Date"] });
	const { events, dispatch } = fakeBackend();
	const assistant = (usage: Record<string, unknown>) => ({ role: "assistant", model: "demo/model", content: [], usage });
	t.mock.timers.setTime(1_000);
	dispatch({ type: "turn_start", turnIndex: 0 });
	dispatch({ type: "message_start", message: { role: "assistant" } });
	t.mock.timers.setTime(1_025);
	dispatch({ type: "message_end", message: assistant({ input: 100, cacheRead: 8_000, output: 50, totalTokens: 9_000, duration: 25 }) });
	dispatch({ type: "turn_end", message: assistant({ output: 50 }), toolResults: [] });
	// 2s `wait` между LLM-вызовами: входит в полное время, но не в tok/s.
	t.mock.timers.setTime(3_000);
	dispatch({ type: "turn_start", turnIndex: 1 });
	dispatch({ type: "message_start", message: { role: "assistant" } });
	t.mock.timers.setTime(3_025);
	dispatch({ type: "message_end", message: assistant({ input: 120, cacheRead: 9_000, output: 20, totalTokens: 9_200, duration: 25 }) });
	t.mock.timers.setTime(3_050);
	dispatch({
		type: "agent_end",
		messages: [assistant({ input: 120, cacheRead: 9_000, output: 20, totalTokens: 9_200, duration: 25 })],
		isTerminal: true,
		yielded: true,
	});
	const metrics = events.find((event) => event.type === "turn_metrics") as Extract<BackendEvent, { type: "turn_metrics" }>;
	assert.ok(metrics);
	assert.equal(metrics.durationMs, 2_050, "полный wall-clock ход: 0.025s Thinking + 2s wait + 0.025s ответ");
	assert.equal(metrics.streamMs, 50, "tok/s только по активному стримингу");
	assert.equal(metrics.outputTokens, 70, "output суммируется по всем ответам хода");
	assert.equal(metrics.contextUsed, 9_200, "контекст последнего ответа, а не старый state");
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

test("omp prompt_result: error и sessionSettled доходят до command_result", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({
		type: "prompt_result",
		id: "p-err",
		agentInvoked: true,
		status: "error",
		sessionSettled: false,
		error: { message: "overloaded", provider: "p", model: "m", retryable: true, code: "cost_cap" },
	});
	const result = events.find((event) => event.type === "command_result") as Extract<BackendEvent, { type: "command_result" }>;
	assert.ok(result);
	assert.equal(result.status, "error");
	assert.equal(result.error, "overloaded");
	assert.equal(result.sessionSettled, false);
});

test("omp session_settled: событие и сброс фоновой работы", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({ type: "session_settled" });
	const settled = events.find((event) => event.type === "session_settled");
	assert.ok(settled);
	const state = events.findLast((event) => event.type === "state_update") as Extract<BackendEvent, { type: "state_update" }>;
	assert.ok(state);
	assert.equal(state.state.isSettled, true);
	assert.equal(state.state.pendingAsyncWork, false);
});

test("omp extension_error, rpc_frame_error, ttsr, goal и смена модели", () => {
	const { events, sent, dispatch } = fakeBackend();
	dispatch({ type: "extension_error", extensionPath: "/x/ext.ts", event: "tool_call", error: "boom" });
	const ext = events.find((event) => event.type === "extension_error") as Extract<BackendEvent, { type: "extension_error" }>;
	assert.equal(ext.error, "boom");
	assert.equal(ext.extensionPath, "/x/ext.ts");
	dispatch({ type: "rpc_frame_error", message: "too large" });
	dispatch({ type: "ttsr_triggered", rules: [{ name: "no-leak" }] });
	const notices = events.filter((event) => event.type === "notice").map((event) => (event as Extract<BackendEvent, { type: "notice" }>).text);
	assert.ok(notices.some((text) => text.includes("too large")));
	assert.ok(notices.some((text) => text.includes("no-leak")));
	dispatch({ type: "model_changed", model: { provider: "p", id: "m" } });
	assert.ok(sent.some((frame) => frame.type === "get_state"));
	dispatch({ type: "goal_updated", goal: { objective: "finish", state: "active", tokenBudget: 100, tokensUsed: 3 } });
	const state = events.findLast((event) => event.type === "state_update") as Extract<BackendEvent, { type: "state_update" }>;
	assert.equal(state.state.goal?.objective, "finish");
	assert.equal(state.state.goal?.state, "active");
});

test("omp get_state: новые поля сессии доходят до state_update", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({
		id: "s1",
		type: "response",
		command: "get_state",
		success: true,
		data: {
			sessionName: "Demo",
			sessionId: "id-1",
			isSettled: false,
			tokensPerSecond: 42,
			continueShortcuts: true,
			fastModeEnabled: true,
			fastModeActive: false,
			slowModeSupported: true,
			slowModeEnabled: true,
			usageLimit: { stage: "wrap_up", resetsAtSec: 100, allowanceLeftPercent: 5, extraUsage: true },
		},
	});
	const state = events.findLast((event) => event.type === "state_update") as Extract<BackendEvent, { type: "state_update" }>;
	assert.ok(state);
	assert.equal(state.state.sessionName, "Demo");
	assert.equal(state.state.sessionId, "id-1");
	assert.equal(state.state.isSettled, false);
	assert.equal(state.state.tokensPerSecond, 42);
	assert.equal(state.state.continueShortcuts, true);
	assert.equal(state.state.fastModeEnabled, true);
	assert.equal(state.state.fastModeActive, false);
	assert.equal(state.state.slowModeSupported, true);
	assert.equal(state.state.slowModeEnabled, true);
	assert.equal(state.state.usageLimit?.stage, "wrap_up");
});

test("omp ready: подписывается на субагентов и delta message_update", () => {
	const { sent, dispatch } = fakeBackend();
	dispatch({ type: "ready", protocolVersion: 1, supportedProtocolVersions: [1, 2] });
	assert.ok(sent.some((frame) => frame.type === "set_subagent_subscription" && frame.level === "events"));
	const filter = sent.find((frame) => frame.type === "set_event_filter");
	assert.ok(filter);
	assert.equal(filter.events, null);
	assert.equal(filter.messageUpdates, "delta");
});

test("omp message_update toolcall: стрим аргументов даёт stream_activity, но не tool_call", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({ type: "message_start", messageId: "m1", message: { role: "assistant", content: [] } });
	dispatch({
		type: "message_update",
		messageId: "m1",
		assistantMessageEvent: { type: "toolcall_start", contentIndex: 0, block: {} },
	});
	dispatch({
		type: "message_update",
		messageId: "m1",
		assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, delta: '{"command":' },
	});
	dispatch({
		type: "message_update",
		messageId: "m1",
		assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, delta: '"echo hi"}' },
	});
	dispatch({
		type: "message_update",
		messageId: "m1",
		assistantMessageEvent: {
			type: "toolcall_end",
			contentIndex: 0,
			toolCall: { id: "tc-1", name: "bash", arguments: { command: "echo hi" } },
		},
	});
	// Partial-кадр без assistantMessageEvent (старый/упрощённый формат).
	dispatch({ type: "message_update", messageId: "m1", message: { role: "assistant", content: [] } });
	const activity = events.filter((event) => event.type === "stream_activity");
	assert.equal(activity.length, 6, "message_start + start/2 delta/end + partial");
	assert.equal(events.filter((event) => event.type === "tool_call").length, 0, "tool_call только из tool_execution_start");
	assert.equal(events.filter((event) => event.type === "assistant_text").length, 0);
	const streams = events.filter((event) => event.type === "tool_call_stream") as Extract<
		BackendEvent,
		{ type: "tool_call_stream" }
	>[];
	assert.equal(streams.length, 4, "start + 2 delta + end снимка");
	assert.equal(streams[0]?.id, "m1:tc:0");
	assert.equal(streams[0]?.rawArgs, "");
	assert.equal(streams[1]?.rawArgs, '{"command":');
	assert.equal(streams[2]?.rawArgs, '{"command":"echo hi"}');
	assert.equal(streams[3]?.id, "tc-1");
	assert.equal(streams[3]?.previousId, "m1:tc:0");
	assert.equal(streams[3]?.name, "bash");
	assert.equal(streams[3]?.rawArgs, '{"command":"echo hi"}');
});

test("omp message_update toolcall partial: id/name из partial и накопленные rawArgs", () => {
	const { events, dispatch } = fakeBackend();
	const partial = (name: string, id: string) => ({
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "plan" },
			{ type: "text", text: "" },
			{ type: "toolCall", id, name, arguments: {} },
		],
	});
	dispatch({ type: "message_start", messageId: "m2", message: { role: "assistant", content: [] } });
	dispatch({
		type: "message_update",
		messageId: "m2",
		assistantMessageEvent: { type: "toolcall_start", contentIndex: 2, partial: partial("write", "tc-write") },
	});
	dispatch({
		type: "message_update",
		messageId: "m2",
		assistantMessageEvent: {
			type: "toolcall_delta",
			contentIndex: 2,
			delta: '{"path":"src/a.ts"',
			partial: partial("write", "tc-write"),
		},
	});
	dispatch({
		type: "message_update",
		messageId: "m2",
		assistantMessageEvent: {
			type: "toolcall_delta",
			contentIndex: 2,
			delta: ',"content":"hello"}',
			partial: partial("write", "tc-write"),
		},
	});
	const streams = events.filter((event) => event.type === "tool_call_stream") as Extract<
		BackendEvent,
		{ type: "tool_call_stream" }
	>[];
	assert.equal(streams.length, 3);
	assert.equal(streams[0]?.id, "tc-write");
	assert.equal(streams[0]?.name, "write");
	assert.equal(streams.at(-1)?.rawArgs, '{"path":"src/a.ts","content":"hello"}');
	assert.equal(events.filter((event) => event.type === "tool_call").length, 0);
});

test("omp message_update delta: стриминг работает без partial", () => {
	const { events, dispatch } = fakeBackend();
	dispatch({ type: "message_update", messageId: "m1", message: { role: "assistant" }, assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
	dispatch({ type: "message_update", messageId: "m1", message: { role: "assistant" }, assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hello" } });
	dispatch({ type: "message_update", messageId: "m1", message: { role: "assistant" }, assistantMessageEvent: { type: "text_end", contentIndex: 0 } });
	const text = events.filter((event) => event.type === "assistant_text").map((event) => (event as Extract<BackendEvent, { type: "assistant_text" }>).delta).join("");
	assert.equal(text, "hello");
	assert.ok(events.some((event) => event.type === "assistant_end"));
});
