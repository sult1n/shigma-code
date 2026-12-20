import assert from "node:assert/strict";
import test from "node:test";
import { RpcActions } from "../services/rpc-actions.ts";
import { RpcError } from "../types.ts";
import { FakeTransport, autoRespond } from "./fakes.ts";

function setup(data: Record<string, unknown> = {}, fail?: Record<string, string>) {
	const transport = new FakeTransport();
	autoRespond(transport, data, { fail });
	const actions = new RpcActions(transport, { timeoutMs: 200, sessionTimeoutMs: 200 });
	return { transport, actions };
}

test("RPC: ready, negotiate v2 и waitForReady", async () => {
	const transport = new FakeTransport();
	autoRespond(transport);
	const actions = new RpcActions(transport);
	const ready = await actions.waitForReady(1000);
	assert.equal(ready.type, "ready");
	const negotiate = transport.framesFor("negotiate_protocol")[0];
	assert.equal(negotiate?.protocolVersion, 2);
	assert.equal(actions.isReady, true);
	actions.dispose();
});

test("RPC: get_model_picker payload и результат", async () => {
	const result = {
		rows: [{ provider: "p", id: "m", name: "M", current: true, thinking: ["off", "high"], thinkingLevel: "high" }],
		recent: 1,
		total: 1,
	};
	const { transport, actions } = setup({ get_model_picker: result });
	const rows = await actions.getModelPicker("query", 25);
	const sent = transport.last("get_model_picker")!;
	assert.deepEqual({ type: sent.type, query: sent.query, limit: sent.limit }, { type: "get_model_picker", query: "query", limit: 25 });
	assert.equal(typeof sent.id, "string");
	assert.equal(rows.rows[0]?.id, "m");
	actions.dispose();
});

test("RPC: set_model передаёт provider/modelId/thinkingLevel/role", async () => {
	const { transport, actions } = setup({ set_model: { provider: "p", id: "m" } });
	await actions.setModel("p", "m", "high", "main");
	const sent = transport.last("set_model")!;
	assert.deepEqual(
		{ type: sent.type, provider: sent.provider, modelId: sent.modelId, thinkingLevel: sent.thinkingLevel, role: sent.role },
		{ type: "set_model", provider: "p", modelId: "m", thinkingLevel: "high", role: "main" },
	);
	actions.dispose();
});

test("RPC: thinking, cycle и available payloads", async () => {
	const { transport, actions } = setup({
		cycle_model: { model: { id: "m" }, thinkingLevel: "low", isScoped: false },
		cycle_thinking_level: { level: "low" },
		get_available_thinking_levels: { levels: ["off", "low", "high"] },
	});
	await actions.setThinkingLevel("auto");
	await actions.cycleModel();
	await actions.cycleThinkingLevel();
	const levels = await actions.getAvailableThinkingLevels();
	assert.equal(transport.last("set_thinking_level")?.level, "auto");
	assert.equal(transport.last("cycle_model")?.type, "cycle_model");
	assert.equal(transport.last("cycle_thinking_level")?.type, "cycle_thinking_level");
	assert.deepEqual(levels.levels, ["off", "low", "high"]);
	actions.dispose();
});

test("RPC: сессии/ветки — точные имена команд и поля", async () => {
	const { transport, actions } = setup({
		new_session: { cancelled: false },
		open_session: { cancelled: false, resumed: true, sessionId: "s", sessionFile: "/tmp/s.jsonl" },
		switch_session: { cancelled: true },
		fork: { cancelled: false },
		navigate_tree: { cancelled: false, editorText: "hello" },
		handoff: { savedPath: "/tmp/h.jsonl" },
		compact: { tokensBefore: 1, tokensAfter: 2 },
		export_html: { path: "/tmp/x.html" },
		clear_context: { droppedCount: 3 },
		get_messages: { messages: [1] },
		get_messages_page: { messages: [2], totalMessages: 10, nextCursor: "c2" },
		get_available_commands: { commands: [{ name: "deploy", source: "skill" }] },
		get_tree: { tree: [], leafId: null },
		get_entries: { entries: [], leafId: null },
		set_label: undefined,
	});
	await actions.newSession("parent");
	await actions.openSession("/sessions/x", "p", "m");
	await actions.switchSession("/tmp/s.jsonl");
	await actions.fork("entry");
	const nav = await actions.navigateTree("entry", { summarize: true, customInstructions: "keep decisions" });
	await actions.handoff("instructions");
	await actions.compact("compress");
	await actions.exportHtml("/tmp/x.html");
	await actions.clearContext();
	await actions.getMessages();
	const page = await actions.getMessagesPage("cursor", 50);
	const { commands } = await actions.getAvailableCommands();
	await actions.getTree();
	await actions.getEntries("since");
	await actions.setLabel("entry", undefined);

	assert.equal(transport.last("new_session")?.parentSession, "parent");
	assert.deepEqual(
		{ dir: transport.last("open_session")?.sessionDir, provider: transport.last("open_session")?.provider, modelId: transport.last("open_session")?.modelId },
		{ dir: "/sessions/x", provider: "p", modelId: "m" },
	);
	assert.equal(transport.last("switch_session")?.sessionPath, "/tmp/s.jsonl");
	assert.equal(transport.last("fork")?.entryId, "entry");
	assert.deepEqual(
		{ id: transport.last("navigate_tree")?.entryId, summarize: transport.last("navigate_tree")?.summarize, custom: transport.last("navigate_tree")?.customInstructions },
		{ id: "entry", summarize: true, custom: "keep decisions" },
	);
	assert.equal(nav.editorText, "hello");
	assert.equal(transport.last("handoff")?.customInstructions, "instructions");
	assert.equal(transport.last("compact")?.customInstructions, "compress");
	assert.equal(transport.last("export_html")?.outputPath, "/tmp/x.html");
	assert.equal(page.nextCursor, "c2");
	assert.equal(commands[0]?.name, "deploy");
	assert.equal(transport.last("get_entries")?.since, "since");
	assert.equal(transport.last("set_label")?.label, undefined);
	actions.dispose();
});

test("RPC: abort_branch_summary отправляется без ожидания ответа", () => {
	const { transport, actions } = setup();
	actions.abortBranchSummary();
	assert.equal(transport.last("abort_branch_summary")?.type, "abort_branch_summary");
	actions.dispose();
});

test("RPC: ошибка команды превращается в RpcError с code", async () => {
	const transport = new FakeTransport();
	autoRespond(transport, {}, { fail: { navigate_tree: "Session busy" } });
	const actions = new RpcActions(transport);
	await actions.waitForReady(100);
	await assert.rejects(
		() => actions.navigateTree("e"),
		(error: unknown) => error instanceof RpcError && error.message.includes("Session busy") && error.command === "navigate_tree",
	);
	actions.dispose();
});

test("RPC: таймаут команды", async () => {
	const transport = new FakeTransport();
	transport.emit({ type: "ready" });
	const actions = new RpcActions(transport, { timeoutMs: 30 });
	await assert.rejects(
		() => actions.getState(),
		(error: unknown) => error instanceof RpcError && error.code === "timeout",
	);
	actions.dispose();
});

test("RPC: error без id сразу реджектит pending get_messages", async () => {
	const transport = new FakeTransport();
	const actions = new RpcActions(transport, { timeoutMs: 5_000, sessionTimeoutMs: 5_000 });
	try {
		const pending = actions.getMessages();
		transport.emit({ type: "error", code: "rpc_chunk", message: "broken chunk" });
		await assert.rejects(pending, (error: unknown) => error instanceof RpcError && error.code === "rpc_chunk" && /broken chunk/.test(error.message));

		const pending2 = actions.getMessages();
		transport.emit({ type: "response", command: "get_messages", success: false, error: "no id", code: "overflow" });
		await assert.rejects(pending2, (error: unknown) => error instanceof RpcError && error.code === "overflow" && /no id/.test(error.message));
	} finally {
		actions.dispose();
	}
});

test("RPC: goal и /btw команды", async () => {
	const { transport, actions } = setup({
		goal: { goal: { objective: "x" }, state: null },
		btw: { record: { id: "r1", question: "q", answer: "a", status: "complete" } },
		btw_cancel: { cancelled: true },
		get_btw_history: { records: [] },
	});
	await actions.goal("create", { objective: "x", tokenBudget: 50 });
	const goal = transport.last("goal")!;
	assert.deepEqual(
		{ type: goal.type, op: goal.op, objective: goal.objective, budget: goal.token_budget },
		{ type: "goal", op: "create", objective: "x", budget: 50 },
	);
	const record = await actions.btw("question", "topic", true);
	assert.deepEqual(record, { id: "r1", question: "q", answer: "a", status: "complete" });
	const btw = transport.last("btw")!;
	assert.deepEqual(
		{ question: btw.question, recordId: btw.recordId, inject: btw.inject },
		{ question: "question", recordId: "topic", inject: true },
	);
	assert.equal(await actions.btwCancel("topic"), true);
	assert.deepEqual(
		{ type: transport.last("btw_cancel")?.type, recordId: transport.last("btw_cancel")?.recordId },
		{ type: "btw_cancel", recordId: "topic" },
	);
	assert.deepEqual(await actions.getBtwHistory(), []);
	assert.equal(transport.last("get_btw_history")?.type, "get_btw_history");
	actions.dispose();
});

test("RPC: extension_ui_request, notice и respondUi", async () => {
	const { transport, actions } = setup();
	const requests: string[] = [];
	const notices: string[] = [];
	actions.onUiRequest((frame) => requests.push(String(frame.method)));
	actions.onNotice((notice) => notices.push(notice.message));
	transport.emit({ type: "extension_ui_request", id: "u1", method: "confirm", title: "Q" });
	transport.emit({ type: "notice", level: "warn", message: "careful" });
	actions.respondUi({ type: "extension_ui_response", id: "u1", confirmed: true });
	assert.deepEqual(requests, ["confirm"]);
	assert.deepEqual(notices, ["careful"]);
	assert.deepEqual(transport.last("extension_ui_response"), {
		type: "extension_ui_response",
		id: "u1",
		confirmed: true,
	});
	actions.dispose();
});
