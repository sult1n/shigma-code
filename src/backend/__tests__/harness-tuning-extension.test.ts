import assert from "node:assert/strict";
import test from "node:test";
import harnessTuningExtension, {
	compactTaskDescription,
	NO_EMOJI_INSTRUCTION,
	sanitizeContextMessages,
	sanitizeGoalModeContent,
	sanitizeTodoBlock,
	stripMcpSection,
	transformProviderPayload,
} from "../harness-tuning-extension.ts";

const BASH_WITH_MCP = [
	"Persistent bash 5.3.",
	"Run finite commands directly.",
	"- `notify` (regex) sends matching lines.",
	"MCP servers (ephemeral, this session):",
	"- `o2ctl mcp mount <name> -- <cmd> [args]` (stdio; `--cwd`, `--env K=V`).",
	"- `o2ctl mcp mount <name>` connects a configured but disabled server.",
	"Non-`pty` commands still running after 60s return a job ID.",
	"Need a job's outcome? Use `wait`.",
].join("\n");

const TASK_WITH_MODELS = [
	"# Available Agents",
	"- `scout` (configured models: `@smol` = claude-haiku-5-5, else claude-haiku-5.5, else gpt-5.5; your model if none is usable) (read-only, no edits) (tools: read, find, grep, glob, ast_grep, web_search): Fast scout for exploratory codebase research",
	"- `task` (configured models: `@task` = opus-5, else gpt-5.5; your model if none is usable): General-purpose subagent",
].join("\n");

const GOAL_AND_TODO = [
	"<goal_context>",
	"Goal mode active. Objective: ship feature.",
	"</goal_context>",
	"",
	"<todo_context>",
	"Persisted todos: live progress state.",
	"",
	"Overall: 2/3 done, 1 open.",
	"",
	"- Done phase",
	"  - [completed] finished task",
	"- Active phase",
	"  - [in_progress] remaining task",
	"</todo_context>",
].join("\n");

type Handler = (event: unknown, ctx?: HandlerContext) => unknown;
type HandlerContext = {
	sessionManager?: { getEntries?: () => unknown[]; getBranch?: () => unknown[] };
};

function extensionApi(handlers: Map<string, Handler>) {
	return {
		on(name: string, handler: Handler) {
			handlers.set(name, handler);
		},
	};
}

function contentOf(value: unknown): unknown {
	if (value && typeof value === "object" && "content" in value) return value.content;
	return undefined;
}

test("harness tuning: убирает MCP-секцию из bash, но оставляет остальное описание", () => {
	const stripped = stripMcpSection(BASH_WITH_MCP);
	assert.ok(!stripped.includes("MCP servers"));
	assert.ok(!stripped.includes("o2ctl mcp mount"));
	assert.ok(stripped.includes("Use `wait`."));
	assert.ok(stripped.includes("Persistent bash 5.3."));
	assert.equal(stripMcpSection("no mcp here"), "no mcp here");
});

test("harness tuning: убирает fallback-цепочки моделей из task, сохраняя агентов и возможности", () => {
	const compact = compactTaskDescription(TASK_WITH_MODELS);
	assert.ok(!compact.includes("configured models"));
	assert.ok(!compact.includes("else claude-haiku"));
	assert.ok(compact.includes("- `scout`"));
	assert.ok(compact.includes("(read-only, no edits)"));
	assert.ok(compact.includes("(tools: read, find, grep, glob, ast_grep, web_search)"));
	assert.ok(compact.includes("Fast scout for exploratory codebase research"));
	assert.ok(compact.includes("- `task`"));
	assert.ok(compact.includes("General-purpose subagent"));
});

test("harness tuning: provider payload без MCP чистит bash и task, с MCP — оставляет MCP-блок", () => {
	const withoutMcp = {
		model: "m",
		messages: [],
		tools: [
			{ type: "function", function: { name: "bash", description: BASH_WITH_MCP } },
			{ type: "function", function: { name: "task", description: TASK_WITH_MODELS } },
		],
	};
	transformProviderPayload(withoutMcp);
	assert.ok(!withoutMcp.tools[0]!.function.description.includes("MCP servers"));
	assert.ok(!withoutMcp.tools[1]!.function.description.includes("configured models"));
	assert.ok(withoutMcp.tools[1]!.function.description.includes("`scout`"));

	const withMcp = {
		tools: [
			{ type: "function", function: { name: "bash", description: BASH_WITH_MCP } },
			{ type: "function", function: { name: "mcp__ida_decompile", description: "Decompile" } },
		],
	};
	transformProviderPayload(withMcp);
	assert.ok(withMcp.tools[0]!.function.description.includes("MCP servers (ephemeral, this session):"));
});

test("harness tuning: provider payload поддерживает Anthropic/Google/system text", () => {
	const anthropic = {
		system: [{ type: "text", text: `Intro\n${BASH_WITH_MCP}\n${TASK_WITH_MODELS}` }],
		tools: [
			{ name: "bash", description: BASH_WITH_MCP },
			{ name: "task", description: TASK_WITH_MODELS },
		],
	};
	transformProviderPayload(anthropic);
	assert.ok(!anthropic.tools[0]!.description.includes("MCP servers"));
	assert.ok(!anthropic.tools[1]!.description.includes("configured models"));
	assert.ok(!anthropic.system[0]!.text.includes("MCP servers"));
	assert.ok(!anthropic.system[0]!.text.includes("configured models"));

	const google = {
		tools: [
			{
				functionDeclarations: [
					{ name: "bash", description: BASH_WITH_MCP },
					{ name: "mcp__server_tool", description: "MCP" },
				],
			},
		],
	};
	transformProviderPayload(google);
	assert.ok(google.tools[0]!.functionDeclarations[0]!.description.includes("MCP servers"));
});

test("harness tuning: todo block очищает completed/abandoned и удаляется при отсутствии открытых", () => {
	const sanitized = sanitizeTodoBlock("<todo_context>\nOverall: 2/3 done, 1 open.\n- Done\n  - [completed] done\n- Wip\n  - [in_progress] work\n  - [abandoned] old\n</todo_context>");
	assert.ok(sanitized);
	assert.ok(!sanitized!.includes("[completed]"));
	assert.ok(!sanitized!.includes("[abandoned]"));
	assert.ok(!sanitized!.includes("- Done"));
	assert.ok(sanitized!.includes("- Wip"));
	assert.ok(sanitized!.includes("[in_progress] work"));
	assert.equal(sanitizeTodoBlock("<todo_context>\nOverall: 1/1 done, 0 open.\n- A\n  - [completed] done\n</todo_context>"), null);
});

test("harness tuning: goal context: завершённую цель убирает, активную оставляет, todo чистит", () => {
	const withGoal = sanitizeGoalModeContent(GOAL_AND_TODO, true);
	assert.ok(withGoal);
	assert.ok(withGoal!.includes("<goal_context>"));
	assert.ok(!withGoal!.includes("[completed]"));
	assert.ok(withGoal!.includes("[in_progress] remaining task"));

	const finished = sanitizeGoalModeContent(GOAL_AND_TODO, false);
	assert.ok(finished);
	assert.ok(!finished!.includes("<goal_context>"));
	assert.ok(finished!.includes("<todo_context>"));
	assert.ok(finished!.includes("remaining task"));

	const onlyDone = sanitizeGoalModeContent(
		"<goal_context>\nGoal mode active.\n</goal_context>\n\n<todo_context>\nOverall: 1/1 done, 0 open.\n- A\n  - [completed] x\n</todo_context>",
		false,
	);
	assert.equal(onlyDone, null);
});

test("harness tuning: context hook удаляет старые ephemeral-сообщения после agent_end, но не свежие", () => {
	let clock = 1_000;
	const handlers = new Map<string, Handler>();
	const pi = extensionApi(handlers);
	harnessTuningExtension(pi, { now: () => clock });
	const messages = [
		{ role: "user", content: "hi", timestamp: 900 },
		{ role: "custom", customType: "async-result", content: "old result", timestamp: 950 },
		{ role: "custom", customType: "date-cwd-reminder", content: "old reminder", timestamp: 960 },
		{ role: "custom", customType: "async-result", content: "new result", timestamp: 1_150 },
	];
	assert.equal(handlers.has("agent_end"), true);
	clock = 1_100;
	handlers.get("agent_end")!({ type: "agent_end", messages: [] });
	const filtered = handlers.get("context")!({ type: "context", messages }) as { messages: unknown[] };
	assert.equal(filtered.messages.length, 2);
	assert.deepEqual(
		filtered.messages.map(contentOf),
		["hi", "new result"],
	);
});

test("harness tuning: goal-mode-context в context hook зависит от mode_change, emoji-инструкция добавляется один раз", () => {
	let clock = 2_000;
	const handlers = new Map<string, Handler>();
	const pi = extensionApi(handlers);
	harnessTuningExtension(pi, { now: () => clock });
	const start = handlers.get("before_agent_start")!({
		type: "before_agent_start",
		systemPrompt: ["base prompt"],
	}) as { systemPrompt: string[] };
	assert.deepEqual(start.systemPrompt, ["base prompt", NO_EMOJI_INSTRUCTION]);
	assert.equal(
		handlers.get("before_agent_start")!({
			type: "before_agent_start",
			systemPrompt: ["base", NO_EMOJI_INSTRUCTION],
		}),
		undefined,
	);

	clock = 3_000;
	const noGoalCtx = {
		sessionManager: { getEntries: () => [{ type: "mode_change", mode: "none" }] },
	};
	const messages = [
		{ role: "custom", customType: "goal-mode-context", content: GOAL_AND_TODO, timestamp: 2_500 },
	];
	const filtered = handlers.get("context")!({ type: "context", messages }, noGoalCtx) as { messages: unknown[] };
	assert.equal(filtered.messages.length, 1);
	const content = String(contentOf(filtered.messages[0]));
	assert.ok(!content.includes("<goal_context>"));
	assert.ok(content.includes("<todo_context>"));

	const activeTimerCtx = {
		sessionManager: { getEntries: () => [{ type: "mode_change", mode: "goal" }] },
	};
	const kept = handlers.get("context")!(
		{ type: "context", messages: [{ role: "custom", customType: "goal-mode-context", content: GOAL_AND_TODO, timestamp: 2_500 }] },
		activeTimerCtx,
	) as { messages: unknown[] };
	assert.ok(String(contentOf(kept.messages[0])).includes("<goal_context>"));
});

test("harness tuning: sanitizeContextMessages пропускает обычные сообщения и свежие ephemeral", () => {
	const result = sanitizeContextMessages(
		[
			{ role: "assistant", content: [{ type: "text", text: "ok" }] },
			{ role: "custom", customType: "eval-state-context", content: "fresh", timestamp: 500 },
		],
		{ consumedBefore: 100 },
	);
	assert.equal(result.changed, false);
	assert.equal(result.messages.length, 2);
});
