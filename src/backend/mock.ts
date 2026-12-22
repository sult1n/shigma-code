/**
 * MockBackend: детерминированно проигрывает тестовую сессию для --mock.
 * Никакой сети и модели — только события в том же формате, что даёт RPC.
 */
import { appendFileSync } from "node:fs";
import type { BackendEvent, PromptImage } from "../state/types.ts";
import type { Backend } from "./types.ts";

type Step = { delay: number; event: BackendEvent };

const TABLE = ["| Tool | What it does |", "| --- | --- |", "| `read` | reads a file |", "| `bash` | runs a command |"].join("\n");
const CODE = ["alias claudex='CLAUDE_CODE_SUBAGENT_MODEL=gpt-5.6-sol \\", "  claude --model gpt-5.6-sol'"].join("\n");

const MOCK_FORM_HTML = [
	"<form>",
	"<fieldset><legend>Which database should the new service use?</legend>",
	'<label><input type="radio" name="db" value="MongoDB"> MongoDB: document store</label>',
	'<label><input type="radio" name="db" value="Postgres" checked> Postgres: relational, JSONB</label>',
	'<label><input type="radio" name="db" value="SQLite"> SQLite: embedded, zero-ops</label>',
	"</fieldset>",
	"</form>",
].join("");

/** Форма для проверки семантики omp: lone checkbox, select без Other, группа с Other-опцией. */
const MOCK_FORM_BUG_HTML = [
	"<form>",
	"<fieldset><legend>Confirm the recovery plan</legend>",
	'<label><input type="checkbox" name="manual_done" value="yes"> Manual download finished</label>',
	"</fieldset>",
	"<fieldset><legend>What is the download status?</legend>",
	'<label>Status: <select name="status"><option value="downloaded">Downloaded</option><option value="retry">Retry gdown</option></select></label>',
	"</fieldset>",
	"<fieldset><legend>Which checks should run?</legend>",
	'<label><input type="checkbox" name="checks" value="hash"> Verify checksum</label>',
	'<label><input type="checkbox" name="checks" value="smoke" checked> Run smoke test</label>',
	"</fieldset>",
	"<fieldset><legend>Where is the checkpoint?</legend>",
	'<label><input type="radio" name="where" value="local" checked> Local checkpoint</label>',
	'<label><input type="radio" name="where" value="other"> Other (specify path)</label>',
	"</fieldset>",
	"</form>",
].join("");

/** Тестовые `extension_ui_request` для PTY-сценариев `SHIGMA_MOCK_ASK`. */
function mockAskFrame(mode: string): Record<string, unknown> | undefined {
	const single = [
		{
			id: "auth",
			header: "Auth",
			question: "Which auth strategy should we use for shigma-code RPC?",
			recommended: 0,
			options: [
				{
					label: "HttpOnly Cookie + Short JWT",
					description: "15m access JWT + rotating refresh cookie on the same origin.",
					preview: "Set-Cookie: sid=...; HttpOnly; SameSite=Lax\nAccess TTL: 15m · Refresh TTL: 7d",
					reason: "Prevents XSS token theft while staying stateless across worker restarts.",
				},
				{
					label: "Bearer API Token in Header",
					description: "Simple Authorization: Bearer <token> passed on every request.",
					preview: "Authorization: Bearer sk_live_...\nBest for pure CLI-to-CLI headless calls",
				},
				{
					label: "Local UNIX Socket (no auth)",
					description: "Bind to ~/.omp/run/shigma.sock with 0600 file permissions.",
					preview: "unix:///home/sandbox/.omp/run/shigma.sock\nchmod 0600",
				},
			],
		},
	];
	const multi = [
		{
			id: "checks",
			header: "Checks",
			question: "Which checks should run automatically after each Edit?",
			multi: true,
			recommended: 0,
			options: [
				{ label: "Typecheck (tsc --noEmit)", recommended: true, description: "Fastest signal that catches broken RPC types." },
				{ label: "Unit tests (node --test)", description: "Verifies reducer, diff parser, and selection math." },
				{ label: "Full PTY suite", description: "Spawns virtual terminals at 80x24 and 120x36." },
			],
		},
	];
	const flow = [
		{
			id: "storage",
			header: "Storage",
			question: "Where should shigma-code save prompt history?",
			recommended: 0,
			options: [
				{ label: "~/.config/shigma-code/history.json", description: "Respects XDG_CONFIG_HOME and keeps the repo clean." },
				{ label: "Inside ~/.omp/agent/sessions/", description: "Reuse omp session JSONL files directly." },
			],
		},
		{
			id: "scope",
			header: "Scope",
			question: "Which menus should get Split Preview on wide terminals?",
			multi: true,
			recommended: 0,
			options: [
				{ label: "/models & /resume", recommended: true, description: "Long URLs and full prompt text need a preview column." },
				{ label: "/mcp & /logs", description: "Shows full command args, tool counts, and RPC health." },
			],
		},
	];
	switch (mode) {
		case "single":
			return { type: "extension_ui_request", id: "mock-ask-single", method: "ask", questions: single };
		case "multi":
			return { type: "extension_ui_request", id: "mock-ask-multi", method: "ask", questions: multi };
		case "flow":
			return { type: "extension_ui_request", id: "mock-ask-flow", method: "ask", questions: flow };
		case "form":
			return { type: "extension_ui_request", id: "mock-ask-form", method: "form", html: MOCK_FORM_HTML };
		case "form-bug":
			return { type: "extension_ui_request", id: "mock-ask-form-bug", method: "form", html: MOCK_FORM_BUG_HTML };
		case "tool":
			return { type: "extension_ui_request", id: "mock-ask-tool", method: "form", html: MOCK_FORM_HTML };
		case "select":
			return {
				type: "extension_ui_request",
				id: "mock-select",
				method: "select",
				title: "Pick environment",
				options: ["development", "staging", "production"],
				optionDetails: [{ description: "local" }, { description: "pre-production" }, { description: "live" }],
			};
		case "approval":
			return {
				type: "extension_ui_request",
				id: "mock-plan-approval",
				method: "select",
				approval: true,
				planFilePath: "/tmp/live-plan-work/PLAN.md",
				title: [
					'Approve plan "Refactor auth" and start implementation?',
					"",
					"# Plan",
					"1. Read the session store",
					"2. Switch plan mode to native omp",
					"…",
				].join("\n"),
				options: ["Approve and execute", "Refine plan"],
				initialIndex: 1,
			};
		case "confirm":
			return { type: "extension_ui_request", id: "mock-confirm", method: "confirm", title: "Deploy now?", message: "Start the deployment?" };
		case "input":
			return {
				type: "extension_ui_request",
				id: "mock-input",
				method: "input",
				title: "Service name",
				placeholder: "e.g. api",
			};
		case "editor":
			return { type: "extension_ui_request", id: "mock-editor", method: "editor", title: "Release notes", prefill: "notes" };
		default:
			return undefined;
	}
}

/** Детерминированный сценарий ошибки/ретрая для PTY-теста (без сети). */
function retryFailureScript(): Step[] {
	// Фиксированные миллисекунды (не масштабируются): статус Retrying должен
	// успеть попасть в кадр PTY-теста.
	return [
		{ delay: 0, event: { type: "user_message", id: "retry-user", text: "retry-fail" } },
		{ delay: 0, event: { type: "turn_started", at: Date.now() } },
		{ delay: 30, event: { type: "thinking_start", id: "retry-th", at: Date.now() } },
		{
			delay: 150,
			event: {
				type: "retry_start",
				attempt: 1,
				maxAttempts: 3,
				delayMs: 5000,
				errorMessage: "Connection timeout",
				at: Date.now(),
			},
		},
		{
			delay: 3500,
			event: { type: "retry_end", success: false, attempt: 1, finalError: "Connection timeout", at: Date.now() },
		},
		{
			delay: 3550,
			event: {
				type: "turn_error",
				message: "Connection timeout",
				stopReason: "error",
				terminal: true,
				at: Date.now(),
			},
		},
		{
			delay: 3600,
			event: {
				type: "turn_metrics",
				agent: "shigma code",
				mode: "build",
				model: "deepseek/deepseek-v4.1-flash-1017-free",
				durationMs: 3600,
				outputTokens: 0,
				contextUsed: 1200,
				contextLimit: 128_000,
			},
		},
	];
}

type MockTodoTask = { content: string; status: "completed" | "in_progress" | "pending" };

function activityTodoTasks(): MockTodoTask[] {
	if (process.env.SHIGMA_MOCK_MANY_TODOS === "1") {
		return Array.from({ length: 20 }, (_, index) => ({
			content: `Todo item ${String(index + 1).padStart(2, "0")}`,
			status: index < 2 ? "completed" : index < 4 ? "in_progress" : "pending",
		}));
	}
	return [
		{ content: "Inspect rpc-types.ts & agent-session-events.ts", status: "completed" },
		{ content: "Wire set_subagent_subscription in rpc.ts", status: "completed" },
		{ content: "Implement queue strips + subagent activity UI", status: "in_progress" },
		{ content: "Verify PTY frames via tui-test", status: "pending" },
	];
}

/** Долгий сценарий для визуального инспектора: 2 агента, job, todos, очередь. */
function activityScript(): Step[] {
	const steps: Step[] = [
		{
			delay: 0,
			event: {
				type: "state_update",
				state: {
					model: "deepseek/deepseek-v4.1-flash-1017-free",
					thinkingLevel: "high",
					contextUsed: 18_400,
					contextWindow: 1_049_000,
					autoCompaction: true,
					cachePercent: 89,
					cost: 0.0042,
					mcpServers: 2,
					cwd: process.cwd(),
				},
			},
		},
		{
			delay: 0,
			event: {
				type: "todos_update",
				phases: [{ name: "Todos", tasks: activityTodoTasks() }],
			},
		},
		{
			delay: 0,
			event: {
				type: "subagent_update",
				agent: {
					id: "a1",
					name: "explore",
					role: "explore",
					status: "running",
					action: 'Grep "subagent_progress" in src/backend/rpc.ts',
					tools: 6,
					startedAt: Date.now() - 14_000,
					logs: ["● Read src/backend/rpc.ts (lines 1–120)", '● Grep "subagent_progress" in src/backend/rpc.ts'],
				},
			},
		},
		{
			delay: 20,
			event: {
				type: "subagent_update",
				agent: {
					id: "a2",
					name: "coder",
					role: "coder",
					status: "running",
					action: "Editing tests/subagents.test.ts (+18 -2)",
					tools: 4,
					startedAt: Date.now() - 9_000,
					logs: ["● Read tests/subagents.test.ts", "● Edited tests/subagents.test.ts (+18 -2)"],
				},
			},
		},
		...(process.env.SHIGMA_MOCK_3AGENTS === "1"
			? [{
				delay: 30,
				event: {
					type: "subagent_update" as const,
					agent: {
						id: "a3",
						name: "ModelUiPath",
						role: "ui",
						status: "running" as const,
						action: "Reading src/features/management/ui/modal-picker.ts",
						tools: 2,
						startedAt: Date.now() - 4_000,
						logs: ["● Read src/features/management/ui/modal-picker.ts", '● Grep "set_model" in src'],
					},
				},
			}]
			: []),
		...(process.env.SHIGMA_MOCK_5AGENTS === "1"
			? ["a4", "a5"].map((id, index) => ({
				delay: 34 + index * 2,
				event: {
					type: "subagent_update" as const,
					agent: {
						id,
						name: id === "a4" ? "tests" : "review",
						role: id === "a4" ? "tests" : "review",
						status: "running" as const,
						action: index === 0 ? "Running npm test" : "Reviewing src/ui/app.ts",
						tools: 3,
						startedAt: Date.now() - 5_000,
						logs: ["● Read tests/pty.test.ts", "● Ran npm test", "● Reviewed diff"],
					},
				},
			}))
			: []),
		{
			delay: 40,
			event: {
				type: "job_update",
				job: {
					id: "job-1",
					command: "npm test -- --watch",
					status: "running",
					startedAt: Date.now() - 24_000,
					type: "bash",
					cancellable: true,
					output: "132 passed, 0 failed (watching...)",
				},
			},
		},
		{ delay: 120, event: { type: "thinking_start", id: "th-audit", at: Date.now() } },
		{ delay: 180, event: { type: "thinking_delta", id: "th-audit", at: Date.now(), delta: "Split investigation between explore and coder subagents, track todos, and leave test watcher running in background." } },
		{ delay: 240, event: { type: "thinking_end", id: "th-audit", at: Date.now() } },
		{ delay: 300, event: { type: "tool_call", id: "t-audit", name: "read", args: { path: "src/backend/rpc.ts", limit: 120 } } },
		{ delay: 380, event: { type: "tool_result", id: "t-audit", ok: true, output: "subagent_progress…", durationMs: 18 } },
	];
	const actions = [
		"Reading src/state/reducer.ts…",
		"Grep todoPhases in src",
		"Editing src/ui/app.ts (+42 -8)",
		"Running npm test",
		"Checking 80x24 layout",
	];
	if (process.env.SHIGMA_MOCK_LONG_ACTION === "1") {
		actions[0] = "Reading src/state/reducer.ts and all subagent progress paths in the split panel";
	}
	for (let index = 0; index < 10; index += 1) {
		steps.push({
			delay: 1_000 + index * 1_000,
			event: {
				type: "subagent_update",
				agent: {
					id: index % 2 === 0 ? "a1" : "a2",
					name: index % 2 === 0 ? "explore" : "coder",
					role: index % 2 === 0 ? "explore" : "coder",
					status: "running",
					action: actions[index % actions.length]!,
					tools: 6 + Math.floor(index / 2),
					startedAt: Date.now() - (index % 2 === 0 ? 14_000 : 9_000),
					logs: [actions[index % actions.length]!],
				},
			},
		});
	}
	steps.push(
		{
			delay: 4_500,
			event: {
				type: "todos_update",
				phases: [{ name: "Todos", tasks: activityTodoTasks() }],
			},
		},
		{
			delay: 8_000,
			event: {
				type: "job_update",
				job: {
					id: "job-1",
					command: "npm test -- --watch",
					status: "running",
					startedAt: Date.now() - 32_000,
					type: "bash",
					cancellable: true,
					output: "186 passed, 0 failed (watching...)",
				},
			},
		},
		{ delay: 10_500, event: { type: "subagent_update", agent: { id: "a1", name: "explore", role: "explore", status: "done", action: "finished", tools: 9, startedAt: Date.now() - 24_000, logs: ["✓ subagent audit complete"] } } },
		{ delay: 11_000, event: { type: "subagent_update", agent: { id: "a2", name: "coder", role: "coder", status: "done", action: "finished", tools: 7, startedAt: Date.now() - 19_000, logs: ["✓ tests updated"] } } },
		...(process.env.SHIGMA_MOCK_3AGENTS === "1"
			? [{ delay: 11_200, event: { type: "subagent_update" as const, agent: { id: "a3", name: "ModelUiPath", role: "ui", status: "done" as const, action: "finished", tools: 3, startedAt: Date.now() - 14_000, logs: ["✓ picker checked"] } } }]
			: []),
		...(process.env.SHIGMA_MOCK_5AGENTS === "1"
			? ["a4", "a5"].map((id, index) => ({
				delay: 11_250 + index * 50,
				event: {
					type: "subagent_update" as const,
					agent: {
						id,
						name: id === "a4" ? "tests" : "review",
						role: id === "a4" ? "tests" : "review",
						status: "done" as const,
						action: "finished",
						tools: 4,
						startedAt: Date.now() - 8_000,
						logs: ["✓ done"],
					},
				},
			}))
			: []),
		{ delay: 11_500, event: { type: "job_update", job: { id: "job-1", command: "npm test -- --watch", status: "done", startedAt: Date.now() - 32_000, type: "bash", cancellable: false, output: "all green" } } },
		{ delay: 12_000, event: { type: "assistant_start", id: "a-audit", at: Date.now() } },
		{ delay: 12_100, event: { type: "assistant_text", id: "a-audit", delta: "Subagents finished. Queue strips and the tabbed inspector are ready." } },
		{ delay: 12_150, event: { type: "assistant_end", id: "a-audit", at: Date.now() } },
		{
			delay: 12_200,
			event: {
				type: "turn_metrics",
				assistantId: "a-audit",
				agent: "shigma code",
				mode: "build",
				model: "deepseek/deepseek-v4.1-flash-1017-free",
				durationMs: 12_200,
				outputTokens: 420,
				contextUsed: 18_400,
				contextLimit: 1_049_000,
			},
		},
	);
	return steps;
}


/**
 * Сценарий для проверки четырёх вариантов отображения tool call:
 * write/edit/bash стримятся через `tool_call_stream` (partial JSON), затем
 * исполняются. `SHIGMA_MOCK_DELAY_SCALE` ускоряет/замедляет шаги.
 */
function toolStreamScript(): Step[] {
	const raw = Number(process.env.SHIGMA_MOCK_DELAY_SCALE ?? 1);
	const scale = Number.isFinite(raw) && raw >= 0 ? raw : 1;
	const at = (ms: number) => Math.round(ms * scale);
	const base = Date.now();
	const steps: Step[] = [];
	let elapsed = 0;
	const push = (delay: number, event: BackendEvent) => {
		elapsed += at(delay);
		steps.push({ delay: elapsed, event });
	};
	const stream = (
		id: string,
		name: string,
		args: Record<string, unknown>,
		output: string,
		details: Record<string, unknown> = {},
	) => {
		const full = JSON.stringify(args);
		const chunk = 18;
		push(120, { type: "tool_call_stream", id, name, rawArgs: "", at: base });
		let value = "";
		for (let index = 0; index < full.length; index += chunk) {
			value += full.slice(index, index + chunk);
			push(45, { type: "tool_call_stream", id, name, rawArgs: value, at: base });
		}
		// Небольшая пауза с полностью пришедшими аргументами: auto-tail удобно
		// читать и проверять до перехода в executing.
		push(300, { type: "tool_call", id, name, args });
		push(260, { type: "tool_result", id, ok: true, output, details, durationMs: 260 });
		push(260, {
			type: "stream_activity",
			at: Date.now(),
		});
	};

	stream(
		"stream-write",
		"write",
		{
			path: "src/backend/partial-json.ts",
			content: [
				"export interface PartialToolPreview {",
				"  path?: string;",
				"  command?: string;",
				"  content?: string;",
				"}",
				"",
				"export function extractJsonString(raw: string, key: string): string | undefined {",
				"  return raw.match(new RegExp(`\"\${key}\"\\\\s*:\\\\s*\"(.*)`))?.[1];",
				"}",
			].join("\n"),
		},
		"Wrote src/backend/partial-json.ts",
		{ diff: "+1|export interface PartialToolPreview {\n+2|  path?: string;\n+3|  command?: string;\n+4|  content?: string;\n+5|}\n+6|\n+7|export function extractJsonString(raw: string, key: string): string | undefined {\n+8|  return raw.match(new RegExp(`\"${key}\"\\\\s*:\\\\s*\"(.*)`))?.[1];\n+9|}" },
	);
	stream(
		"stream-edit",
		"edit",
		{
			path: "src/ui/app.ts",
			old_string: "case \"tool_execution_start\":\n  this.addToolBlock(event);",
			new_string: "case \"toolcall_delta\":\n  this.updateComposingTool(event);\n  break;\ncase \"tool_execution_start\":\n  this.attachToolExecution(event);",
		},
		"Edited src/ui/app.ts",
		{
			diff: " 142| switch (event.type) {\n-143|   case \"tool_execution_start\": this.addToolBlock(event);\n+143|   case \"toolcall_delta\": this.updateComposingTool(event); break;\n+144|   case \"tool_execution_start\": this.attachToolExecution(event);\n 145| }",
		},
	);
	stream(
		"stream-bash",
		"bash",
		{ command: "node --experimental-strip-types --test tests/tool-display.test.ts && npm run typecheck" },
		"✔ extracts partial path and content\nℹ tests 3 · pass 3 · fail 0\n(exit 0)",
	);
	push(120, { type: "assistant_start", id: "stream-answer", at: base });
	push(60, { type: "assistant_text", id: "stream-answer", delta: "Streaming tool display complete." });
	push(40, { type: "assistant_end", id: "stream-answer", at: Date.now() });
	push(40, {
		type: "turn_metrics",
		assistantId: "stream-answer",
		agent: "shigma code",
		mode: "build",
		model: "deepseek/deepseek-v4.1-flash-1017-free",
		durationMs: elapsed,
		streamMs: 900,
		outputTokens: 21,
		contextUsed: 2_400,
		contextLimit: 128_000,
	});
	return steps;
}

/** 5 промежуточных шагов для проверки свёрнутой серии хода. */
function stepsScript(): Step[] {
	const raw = Number(process.env.SHIGMA_MOCK_DELAY_SCALE ?? 1);
	const scale = Number.isFinite(raw) && raw >= 0 ? raw : 1;
	const at = (ms: number) => Math.round(ms * scale);
	const base = Date.now();
	return [
		{ delay: 0, event: { type: "user_message", id: "steps-user", text: "steps" } },
		{
			delay: 0,
			event: {
				type: "state_update",
				state: {
					model: "deepseek/deepseek-v4.1-flash-1017-free",
					thinkingLevel: "high",
					contextUsed: 4_200,
					contextWindow: 1_049_000,
					mcpServers: 0,
				},
			},
		},
		{ delay: at(20), event: { type: "thinking_start", id: "steps-th", at: base } },
		{ delay: at(30), event: { type: "thinking_delta", id: "steps-th", at: base, delta: "Plan the five steps." } },
		{ delay: at(120), event: { type: "thinking_end", id: "steps-th", at: base + 100 } },
		{ delay: at(150), event: { type: "tool_call", id: "steps-read", name: "read", args: { path: "src/a.ts" } } },
		{ delay: at(250), event: { type: "tool_result", id: "steps-read", ok: true, output: "file A content", durationMs: 20 } },
		{ delay: at(300), event: { type: "tool_call", id: "steps-grep", name: "grep", args: { pattern: "SECRET_HIDDEN_PATTERN" } } },
		{ delay: at(380), event: { type: "tool_result", id: "steps-grep", ok: true, output: "SECRET_HIDDEN_PATTERN in src/b.ts", durationMs: 12 } },
		{ delay: at(430), event: { type: "tool_call", id: "steps-bash", name: "bash", args: { command: "printf ok" } } },
		{ delay: at(520), event: { type: "tool_result", id: "steps-bash", ok: true, output: "ok", durationMs: 9 } },
		{ delay: at(570), event: { type: "tool_call", id: "steps-edit", name: "edit", args: { path: "src/a.ts" } } },
		{ delay: at(660), event: { type: "tool_result", id: "steps-edit", ok: true, output: "", durationMs: 8, details: { diff: "-a\n+b" } } },
		{ delay: at(700), event: { type: "assistant_start", id: "steps-answer", at: base + 690 } },
		{ delay: at(750), event: { type: "assistant_text", id: "steps-answer", delta: "All five steps are done." } },
		{ delay: at(820), event: { type: "assistant_end", id: "steps-answer", at: base + 800 } },
		{
			delay: at(850),
			event: {
				type: "turn_metrics",
				assistantId: "steps-answer",
				agent: "shigma code",
				mode: "build",
				model: "deepseek/deepseek-v4.1-flash-1017-free",
				durationMs: 850,
				streamMs: 300,
				outputTokens: 10,
				contextUsed: 4_200,
				contextLimit: 1_049_000,
			},
		},
	];
}

/**
 * Длинный multi-step ход: Thinking → wait с фоновой джобой → Thinking → ответ.
 * Футер показывает полное время хода (5.0s), tok/s — по генерации (20 tok/s),
 * контекст совпадает с инфобаром, завершённый Background bash зелёный без вкладки.
 */
function longTurnScript(): Step[] {
	const raw = Number(process.env.SHIGMA_MOCK_DELAY_SCALE ?? 1);
	const scale = Number.isFinite(raw) && raw >= 0 ? raw : 1;
	const base = Date.now();
	const at = (ms: number) => Math.round(ms * scale);
	const command = "timeout 240 bash -c 'sleep 240'";
	return [
		{ delay: 0, event: { type: "user_message", id: "long-user", text: "long turn" } },
		{
			delay: 0,
			event: {
				type: "state_update",
				state: {
					model: "deepseek/deepseek-v4.1-flash-1017-free",
					thinkingLevel: "high",
					contextUsed: 9_200,
					contextWindow: 1_049_000,
					mcpServers: 0,
					cwd: process.cwd(),
				},
			},
		},
		{
			delay: at(10),
			event: {
				type: "job_update",
				job: { id: "job-long", command, status: "running", startedAt: base, type: "bash", cancellable: true },
			},
		},
		{ delay: at(20), event: { type: "thinking_start", id: "long-th1", at: base } },
		{ delay: at(400), event: { type: "thinking_delta", id: "long-th1", at: base, delta: "Start a long background job and wait for it. " } },
		{ delay: at(920), event: { type: "thinking_end", id: "long-th1", at: base + 900 } },
		{ delay: at(1_000), event: { type: "tool_call", id: "long-wait", name: "wait", args: {} } },
		{
			delay: at(4_000),
			event: {
				type: "tool_result",
				id: "long-wait",
				ok: true,
				output: "## Completed (1)\n### job-long [bash] — completed",
				details: {
					op: "wait",
					jobs: [{ id: "job-long", label: command, status: "completed", durationMs: 3_000, settledAtMs: base + 3_000 }],
				},
			},
		},
		{
			delay: at(4_000),
			event: {
				type: "job_update",
				job: { id: "job-long", command, status: "done", startedAt: base, finishedAt: base + 3_000, type: "bash", cancellable: false },
			},
		},
		{ delay: at(4_050), event: { type: "thinking_start", id: "long-th2", at: base + 4_000 } },
		{ delay: at(4_500), event: { type: "thinking_delta", id: "long-th2", at: base + 4_000, delta: "The job finished; summarize the result." } },
		{ delay: at(5_200), event: { type: "thinking_end", id: "long-th2", at: base + 5_200 } },
		{ delay: at(5_250), event: { type: "assistant_start", id: "long-a1", at: base + 5_200 } },
		{ delay: at(5_600), event: { type: "assistant_text", id: "long-a1", delta: "Background job completed; context is consistent." } },
		{ delay: at(6_200), event: { type: "assistant_end", id: "long-a1", at: base + 6_200 } },
		{
			delay: at(6_300),
			event: { type: "state_update", state: { contextUsed: 9_200, contextWindow: 1_049_000, pendingAsyncWork: false } },
		},
		{
			delay: at(6_300),
			event: {
				type: "turn_metrics",
				assistantId: "long-a1",
				agent: "shigma code",
				mode: "build",
				model: "deepseek/deepseek-v4.1-flash-1017-free",
				durationMs: 5_000,
				streamMs: 1_900,
				outputTokens: 38,
				contextUsed: 9_200,
				contextLimit: 1_049_000,
			},
		},
	];
}

/** Сценарий для живой проверки todo + task + wait без реальной модели. */
function todoTaskScript(): Step[] {
	const startedAt = Date.now() - 65_000;
	const phases = [
		{
			name: "Демо 2",
			tasks: [
				{ content: "Inspect rpc-types.ts", status: "pending" },
				{ content: "Wire subagent progress", status: "pending" },
				{ content: "Verify wait output", status: "pending" },
			],
		},
	];
	return [
		{
			delay: 0,
			event: {
				type: "state_update",
				state: {
					model: "deepseek/deepseek-v4.1-flash-1017-free",
					thinkingLevel: "high",
					contextUsed: 4_200,
					contextWindow: 128_000,
					mcpServers: 0,
					cwd: process.cwd(),
				},
			},
		},
		{
			delay: 0,
			event: {
				type: "state_update",
				state: {
					model: "deepseek/deepseek-v4.1-flash-1017-free",
					thinkingLevel: "high",
					contextUsed: 4_200,
					contextWindow: 128_000,
					mcpServers: 0,
					cwd: process.cwd(),
				},
			},
		},
		{
			delay: 20,
			event: { type: "tool_call", id: "todo-1", name: "todo", args: { op: "init", list: phases } },
		},
		{
			delay: 60,
			event: {
				type: "tool_result",
				id: "todo-1",
				ok: true,
				output: "Todos updated.",
				details: { op: "init", phases },
			},
		},
		{ delay: 70, event: { type: "todos_update", phases: phases as never } },
		{
			delay: 100,
			event: {
				type: "subagent_update",
				agent: {
					id: "DemoScout2",
					name: "DemoScout2",
					role: "task",
					status: "running",
					action: "Read src/backend/rpc.ts (lines 1–120)",
					tools: 2,
					startedAt,
					logs: ["● Read src/backend/rpc.ts (lines 1–120)", '● Grep "subagent_progress" in src/backend/rpc.ts'],
				},
			},
		},
		{
			delay: 130,
			event: { type: "tool_call", id: "task-1", name: "task", args: { agent: "DemoScout2", task: "Audit rpc" } },
		},
		{
			delay: 180,
			event: {
				type: "tool_result",
				id: "task-1",
				ok: true,
				output: "Spawned agent `DemoScout2`...",
				details: { progress: [{ id: "DemoScout2", status: "running", durationMs: 60_000, task: "Audit rpc" }] },
			},
		},
		{ delay: 230, event: { type: "tool_call", id: "wait-1", name: "wait", args: {} } },
		{
			delay: 900,
			event: {
				type: "tool_result",
				id: "wait-1",
				ok: true,
				output: "## Still Running (1)\n- DemoScout2 — Audit rpc",
				details: { op: "wait", jobs: [{ agentId: "DemoScout2", label: "Audit rpc", status: "running", durationMs: 30_400 }] },
			},
		},
	];
}

function stallScript(): Step[] {
	return [
		{ delay: 0, event: { type: "state_update", state: { model: "demo/demo-model", contextUsed: 1200, contextWindow: 128_000, mcpServers: 0 } } },
		{ delay: 0, event: { type: "thinking_start", id: "stall-th", at: Date.now() } },
		{ delay: 30, event: { type: "thinking_delta", id: "stall-th", delta: "started but then provider went silent", at: Date.now() } },
	];
}

function stallToolScript(): Step[] {
	return [
		{ delay: 0, event: { type: "state_update", state: { model: "demo/demo-model", contextUsed: 1200, contextWindow: 128_000, mcpServers: 0 } } },
		{
			delay: 0,
			event: { type: "tool_call", id: "stall-bash", name: "bash", args: { command: "sleep 300" } },
		},
	];
}

function stallWaitScript(): Step[] {
	return [
		{ delay: 0, event: { type: "state_update", state: { model: "demo/demo-model", contextUsed: 1200, contextWindow: 128_000, mcpServers: 0 } } },
		{
			delay: 0,
			event: {
				type: "tool_call",
				id: "stall-wait",
				name: "wait",
				args: {},
			},
		},
	];
}

export const LONG_THINKING_TEXT =
	"The user asks about greeting and presentation and implementation details that should wrap across several lines without breaking any individual word such as greeting or presentation or implementation into meaningless fragments.";

/** Много мелких дельт + два Thinking-блока: проверка синхронизации токенов. */
function tokenSyncScript(): Step[] {
	const steps: Step[] = [
		{ delay: 0, event: { type: "user_message", id: "token-sync-user", text: "token sync" } },
		{
			delay: 0,
			event: {
				type: "state_update",
				state: {
					model: "deepseek/deepseek-v4.1-flash-1017-free",
					thinkingLevel: "high",
					contextUsed: 1200,
					contextWindow: 128_000,
					mcpServers: 0,
				},
			},
		},
	];
	let t = 5;
	steps.push({ delay: t, event: { type: "thinking_start", id: "sync-th-1", at: Date.now() } });
	for (let index = 0; index < 60; index += 1) {
		t += 8;
		steps.push({ delay: t, event: { type: "thinking_delta", id: "sync-th-1", at: Date.now(), delta: "ab" } });
	}
	t += 500;
	steps.push({ delay: t, event: { type: "thinking_end", id: "sync-th-1", at: Date.now() } });
	t += 30;
	steps.push({ delay: t, event: { type: "thinking_start", id: "sync-th-2", at: Date.now() } });
	for (let index = 0; index < 30; index += 1) {
		t += 8;
		steps.push({ delay: t, event: { type: "thinking_delta", id: "sync-th-2", at: Date.now(), delta: "cd" } });
	}
	t += 1500;
	steps.push({ delay: t, event: { type: "thinking_end", id: "sync-th-2", at: Date.now() } });
	t += 30;
	steps.push({
		delay: t,
		event: {
			type: "turn_metrics",
			agent: "shigma code",
			mode: "build",
			model: "deepseek/deepseek-v4.1-flash-1017-free",
			durationMs: t,
			outputTokens: 45,
			contextUsed: 1200,
			contextLimit: 128_000,
		},
	});
	return steps;
}

/** Короткий ответ: Thinking → assistant с blockquote (проверка отступов). */
function thinkingReplyScript(): Step[] {
	const raw = Number(process.env.SHIGMA_MOCK_DELAY_SCALE ?? 1);
	const scale = Number.isFinite(raw) && raw >= 0 ? raw : 1;
	const at = (ms: number) => Math.round(ms * scale);
	const base = Date.now();
	return [
		{
			delay: 0,
			event: {
				type: "state_update",
				state: {
					model: "deepseek/deepseek-v4.1-flash-1017-free",
					thinkingLevel: "high",
					contextUsed: 1200,
					contextWindow: 128_000,
					mcpServers: 0,
				},
			},
		},
		{ delay: at(20), event: { type: "thinking_start", id: "reply-th", at: base } },
		{
			delay: at(30),
			event: {
				type: "thinking_delta",
				id: "reply-th",
				at: base,
				delta: "The user wants a short joke. Reply with two quote lines and a punchline.",
			},
		},
		{ delay: at(120), event: { type: "thinking_end", id: "reply-th", at: base + 100 } },
		{ delay: at(150), event: { type: "assistant_start", id: "reply-a", at: base + 140 } },
		{
			delay: at(180),
			event: {
				type: "assistant_text",
				id: "reply-a",
				delta: "Держи:\n\n> Лучший код — тот, который ты не написал.\n> Второй по силе — тот, который написал другой человек, и ты его понял.\n\nА если серьёзно: это просто шутка.",
			},
		},
		{ delay: at(240), event: { type: "assistant_end", id: "reply-a", at: base + 230 } },
		{
			delay: at(260),
			event: {
				type: "turn_metrics",
				assistantId: "reply-a",
				agent: "shigma code",
				mode: "build",
				model: "deepseek/deepseek-v4.1-flash-1017-free",
				durationMs: 5000,
				streamMs: 1000,
				outputTokens: 80,
				contextUsed: 1200,
				contextLimit: 128_000,
			},
		},
	];
}

function script(): Step[] {
	const longThinking = process.env.SHIGMA_MOCK_LONG_THINKING === "1" ? LONG_THINKING_TEXT : undefined;
	let t = 0;
	const scale = (() => {
		const raw = Number(process.env.SHIGMA_MOCK_DELAY_SCALE ?? 1);
		return Number.isFinite(raw) && raw >= 0 ? raw : 1;
	})();
	const at = (delay: number) => (t += Math.max(0, Math.round(delay * scale)));
	return [
		{
			delay: 0,
			event: {
				type: "state_update",
				state: {
					model: "deepseek/deepseek-v4.1-flash-1017-free",
					thinkingLevel: "high",
					contextUsed: 1200,
					contextWindow: 128_000,
					autoCompaction: true,
					cachePercent: 89,
					cost: 0.0042,
					mcpServers: 0,
					cwd: process.cwd(),
				},
			},
		},
		{
			delay: 0,
			event: {
				type: "commands_update",
				commands: [
					{ name: "deploy", source: "skill", description: "deploy the service" },
					{ name: "review", source: "mcp", description: "MCP prompt for review" },
				],
			},
		},
		{
			delay: 0,
			event: {
				type: "todos_update",
				phases: [
					{
						name: "Todos",
						tasks: [
							{ content: "Inspect ~/.zshrc", status: "completed" },
							{ content: "Understand what claudex does", status: "completed" },
							{ content: "Explain to the user", status: "in_progress" },
							{ content: "Review the diffs", status: "pending" },
						],
					},
				],
			},
		},
		{
			delay: 0,
			event: {
				type: "subagent_update",
				agent: { id: "sa-1", name: "explore", role: "explore", status: "running", action: "reading ~/.zshrc", tools: 3, startedAt: Date.now() },
			},
		},
		{
			delay: 0,
			event: {
				type: "job_update",
				job: { id: "job-1", command: "bun test --watch", status: "running", startedAt: Date.now(), type: "bash", cancellable: true, output: "watching for changes..." },
			},
		},
		{ delay: 0, event: { type: "user_message", id: "u1", text: "What is claudex and how does it work?" } },

		{ delay: at(80), event: { type: "thinking_start", id: "th1", at: 1000 } },
		{
			delay: at(60),
			event: {
				type: "thinking_delta",
				id: "th1",
				at: 1000,
				delta: longThinking ?? "The user asks about `claudex`, a wrapper around Claude Code.\n",
			},
		},
		{
			delay: at(60),
			event: {
				type: "thinking_delta",
				id: "th1",
				at: 2000,
				delta: longThinking ? "" : "I should read ~/.zshrc and find the alias.",
			},
		},
		{ delay: at(80), event: { type: "thinking_end", id: "th1", at: 5800 } },

		{ delay: at(60), event: { type: "tool_call", id: "t1", name: "read", args: { path: "/home/sandbox/.zshrc", offset: 110, limit: 9 } } },
		{ delay: at(120), event: { type: "tool_result", id: "t1", ok: true, output: "110: # Wrapper\n111: alias claudex=...", durationMs: 24 } },

		{ delay: at(60), event: { type: "tool_call", id: "t2", name: "grep", args: { pattern: "claudex", path: "/home/sandbox/.zshrc" } } },
		{ delay: at(100), event: { type: "tool_result", id: "t2", ok: true, output: "111: alias claudex='...'", durationMs: 31 } },

		{ delay: at(60), event: { type: "tool_call", id: "t3", name: "bash", args: { command: "zsh -ic 'whence -v claudex'" } } },
		{ delay: at(140), event: { type: "tool_result", id: "t3", ok: true, output: "claudex is an alias", durationMs: 74 } },

		{
			delay: at(60),
			event: {
				type: "tool_call",
				id: "t4",
				name: "edit",
				args: { path: "/home/sandbox/.zshrc" },
			},
		},
		{
			delay: at(130),
			event: {
				type: "tool_result",
				id: "t4",
				ok: true,
				output: "",
				durationMs: 44,
				details: {
					op: "update",
					path: "/home/sandbox/.zshrc",
					firstChangedLine: 113,
					diff: " 112|  CLAUDE_CODE_ALWAYS_ENABLE_EFFORT=1 \\\n-113|  CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY=3 \\\n+113|  CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY=2 \\\n 114|  ENABLE_TOOL_SEARCH=false \\",
				},
			},
		},

		{ delay: at(80), event: { type: "assistant_start", id: "a1", at: 6000 } },
		{ delay: at(70), event: { type: "assistant_text", id: "a1", delta: "`claudex` launches **Claude Code** with GPT-5.6 Sol:\n\n" } },
		{ delay: at(70), event: { type: "assistant_text", id: "a1", delta: `\`\`\`sh\n${CODE}\n\`\`\`\n\n` } },
		{ delay: at(70), event: { type: "assistant_text", id: "a1", delta: "The variables apply only to this invocation.\n\n" } },
		{ delay: at(70), event: { type: "assistant_text", id: "a1", delta: `${TABLE}\n\n` } },
		{ delay: at(70), event: { type: "assistant_text", id: "a1", delta: "In short: an alias for `claude --model gpt-5.6-sol`." } },
		{ delay: at(80), event: { type: "assistant_end", id: "a1", at: 9800 } },

		{
			delay: at(40),
			event: {
				type: "job_update",
				job: { id: "job-1", command: "bun test --watch", status: "done", startedAt: Date.now() - 4000, type: "bash", cancellable: false, output: "all tests passed" },
			},
		},
		{
			delay: at(10),
			event: {
				type: "subagent_update",
				agent: { id: "sa-1", name: "explore", role: "explore", status: "done", action: "done", tools: 5, startedAt: Date.now() - 5000 },
			},
		},
		{
			delay: at(40),
			event: {
				type: "turn_metrics",
				assistantId: "a1",
				agent: "shigma code",
				mode: "build",
				model: "deepseek/deepseek-v4.1-flash-1017-free",
				durationMs: 8800,
				outputTokens: 184,
				contextUsed: 1200,
				contextLimit: 128_000,
			},
		},
	];
}

export class MockBackend implements Backend {
	readonly name = "mock";
	private listeners = new Set<(event: BackendEvent) => void>();
	private timers: Array<ReturnType<typeof setTimeout>> = [];
	private started = false;
	private shellCounter = 0;
	private aborted = false;
	private compactingId?: string;
	/** Промпты, ожидающие конца текущего хода (omp `follow_up`). */
	private queued: Array<{ text: string; images: PromptImage[] }> = [];
	/** Сообщения, вклиниваемые в текущий ход (omp `steer`). */
	private steering: Array<{ text: string; images: PromptImage[] }> = [];
	private streaming = false;
	private turnCounter = 0;
	private lastPrompt = "";
	/** Сколько первых `resume` промолчать (тест бесконечных stall-ретраев). */
	private stallResumeCount = 0;

	start(): void {
		this.started = true;
	}

	onEvent(listener: (event: BackendEvent) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private emit(event: BackendEvent): void {
		for (const listener of this.listeners) listener(event);
	}

	sendPrompt(text: string, images: readonly PromptImage[] = []): void {
		if (!this.started) this.start();
		if (text.trim()) this.lastPrompt = text.trim();
		const promptImages = [...images];
		this.aborted = false;
		this.stallResumeCount = 0;
		this.streaming = true;
		this.clearTimers();
		const steps =
			text.trim() === "retry-fail"
				? retryFailureScript()
				: process.env.SHIGMA_MOCK_TOOL_STREAM === "1" && text.trim()
					? toolStreamScript()
					: process.env.SHIGMA_MOCK_STEPS === "1" && text.trim()
						? stepsScript()
					: process.env.SHIGMA_MOCK_THINKING_REPLY === "1" && text.trim()
						? thinkingReplyScript()
						: process.env.SHIGMA_MOCK_LONG_TURN === "1" && text.trim()
							? longTurnScript()
							: process.env.SHIGMA_MOCK_STALL === "1" && text.trim()
								? stallScript()
								: process.env.SHIGMA_MOCK_TOKEN_SYNC === "1" && text.trim()
									? tokenSyncScript()
									: process.env.SHIGMA_MOCK_STALL_TOOL === "1" && text.trim()
										? stallToolScript()
										: process.env.SHIGMA_MOCK_STALL_WAIT === "1" && text.trim()
											? stallWaitScript()
											: process.env.SHIGMA_MOCK_TODO_TASK === "1"
												? todoTaskScript()
												: process.env.SHIGMA_MOCK_ACTIVITY === "1" && text.trim()
													? activityScript()
													: script();
		if ((text.trim() || promptImages.length > 0) && steps[0]) {
			steps[0] = {
				delay: 0,
				event: {
					type: "user_message",
					id: `u${++this.turnCounter}`,
					text: text.trim(),
					...(promptImages.length > 0 ? { images: promptImages.map((image) => image.mimeType) } : {}),
				},
			};
			// Startup-демо (`sendPrompt("")`) не считается активным ходом:
			// первый пользовательский промпт должен заменять его, а не вставать в очередь.
			if (text.trim() !== "retry-fail") {
				steps.unshift({ delay: 0, event: { type: "turn_started", at: Date.now() } });
			}
		}
		let elapsed = 0;
		for (const step of steps) {
			elapsed = step.delay; // delay уже накопительный
			this.timers.push(
				setTimeout(() => {
					if (this.aborted) return;
					this.emit(step.event);
				}, elapsed),
			);
		}
		// Конец хода: сразу отдаём модели первый промпт из очереди.
		this.timers.push(
			setTimeout(() => {
				if (this.aborted) return;
				this.streaming = false;
				this.deliverQueued();
			}, elapsed + 1),
		);
	}

	/** `follow_up`: копим до конца текущего хода, затем стартуем следующий. */
	queuePrompt(text: string, images: readonly PromptImage[] = []): void {
		if (!text.trim() && images.length === 0) return;
		if (!this.started) this.start();
		this.queued.push({ text: text.trim(), images: [...images] });
		this.emitQueue();
		if (!this.streaming) this.deliverQueued();
	}

	/** `steer`: mock доставляет в начале следующего шага текущего хода. */
	steerPrompt(text: string, images: readonly PromptImage[] = []): void {
		if (!text.trim() && images.length === 0) return;
		if (!this.started) this.start();
		this.steering.push({ text: text.trim(), images: [...images] });
		this.emitQueue();
	}

	removeQueued(text: string, queue: "steering" | "followUp"): void {
		if (queue === "steering") {
			const index = this.steering.findIndex((item) => item.text === text);
			if (index >= 0) this.steering.splice(index, 1);
		} else {
			const index = this.queued.findIndex((item) => item.text === text);
			if (index >= 0) this.queued.splice(index, 1);
		}
		this.emitQueue();
	}

	promoteQueued(text: string): void {
		const index = this.queued.findIndex((item) => item.text === text);
		if (index < 0) return;
		const [item] = this.queued.splice(index, 1);
		if (item) this.steering.push(item);
		this.emitQueue();
	}

	private emitQueue(): void {
		this.emit({ type: "queue", steering: this.steering.map((item) => item.text), followUp: this.queued.map((item) => item.text) });
	}

	private deliverQueued(): void {
		const next = this.steering.shift() ?? this.queued.shift();
		if (next === undefined) return;
		this.emitQueue();
		this.sendPrompt(next.text, next.images);
	}

	abort(): void {
		this.aborted = true;
		this.streaming = false;
		this.stallResumeCount = 0;
		this.clearTimers();
		const id = this.compactingId;
		this.compactingId = undefined;
		if (id) {
			this.emit({ type: "compaction_end", id, mode: "manual", aborted: true, at: Date.now() });
		}
	}

	/** Перегенерация после stall: старый поток закрываем и отдаём свежий ответ. */
	resume(): Promise<void> {
		this.clearTimers();
		this.aborted = false;
		this.streaming = true;
		this.stallResumeCount += 1;
		const silentAttempts = Number(process.env.SHIGMA_MOCK_STALL_SILENT_ATTEMPTS ?? "0");
		if (Number.isFinite(silentAttempts) && this.stallResumeCount <= silentAttempts) {
			return Promise.resolve();
		}
		const base = Date.now();
		const answer = `Regenerated response${this.lastPrompt ? ` for: ${this.lastPrompt}` : ""}.`;
		const emitAfter = (delay: number, event: BackendEvent): void => {
			this.timers.push(
				setTimeout(() => {
					if (!this.aborted) this.emit(event);
				}, delay),
			);
		};
		emitAfter(0, { type: "thinking_end", id: "stall-th", at: base });
		emitAfter(40, { type: "turn_started", at: base });
		emitAfter(180, { type: "thinking_start", id: "stall-retry-th", at: base });
		emitAfter(220, { type: "thinking_delta", id: "stall-retry-th", delta: "Regenerating the response after a silent stream. ", at: Date.now() });
		emitAfter(260, { type: "thinking_end", id: "stall-retry-th", at: Date.now() });
		emitAfter(270, { type: "assistant_start", id: "stall-retry-a", at: Date.now() });
		emitAfter(300, { type: "assistant_text", id: "stall-retry-a", delta: answer });
		emitAfter(340, { type: "assistant_end", id: "stall-retry-a", at: Date.now() });
		emitAfter(360, {
			type: "turn_metrics",
			assistantId: "stall-retry-a",
			agent: "shigma code",
			mode: "build",
			model: "deepseek/deepseek-v4.1-flash-1017-free",
			durationMs: 360,
			streamMs: 120,
			outputTokens: 10,
			contextUsed: 1200,
			contextLimit: 128_000,
		});
		emitAfter(370, { type: "state_update", state: { pendingAsyncWork: false } });
		this.timers.push(
			setTimeout(() => {
				if (this.aborted) return;
				this.streaming = false;
				this.deliverQueued();
			}, 375),
		);
		return Promise.resolve();
	}

	/** `!cmd` в mock: тулз-строка + детерминированный результат. */
	shell(command: string, options: { excludeFromContext: boolean }): void {
		const id = `shell-${++this.shellCounter}`;
		this.emit({ type: "tool_call", id, name: "bash", args: { command, shell: true, excludeFromContext: options.excludeFromContext } });
		this.timers.push(
			setTimeout(() => {
				this.emit({ type: "shell_result", id, ok: true, output: `${command}: ok`, durationMs: 12, exitCode: 0 });
			}, 200),
		);
	}

	/** Транспорт для RpcActions в mock-режиме: отвечает на команды модалок. */
	readonly transport = (() => {
		const backend = this;
		const listeners = new Set<(frame: Record<string, unknown>) => void>();
		let fresh = false;
		let mockContextUsed = 1200;
		let mockThinking = "high";
		let currentModel = {
			provider: "demo",
			id: "demo-model",
			name: "Demo Model",
			contextWindow: 128_000,
		};
		let compactCounter = 0;
		type MockGoal = {
			id: string;
			objective: string;
			status: string;
			tokenBudget?: number;
			tokensUsed: number;
			timeUsedSeconds: number;
			createdAt: number;
			updatedAt: number;
		};
		type MockGoalState = { enabled: boolean; mode: string; goal: MockGoal };
		type MockBtwTurn = {
			question: string;
			answer: string;
			status: string;
			createdAt: number;
			updatedAt: number;
			error?: string;
		};
		type MockBtwRecord = MockBtwTurn & { id: string; leafId: null; followUps?: MockBtwTurn[] };
		let mockGoalState: MockGoalState | undefined;
		let mockGoalCounter = 0;
		const mockBtwRecords: MockBtwRecord[] = [];
		let mockBtwCounter = 0;
		const cloneFrame = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
		const goalResult = () => ({
			goal: mockGoalState?.goal ?? null,
			state: mockGoalState ?? null,
		});
		const publishGoal = (): void => {
			const goal = mockGoalState?.goal;
			backend.emit({
				type: "state_update",
				state: {
					goal:
						goal && mockGoalState
							? {
									objective: goal.objective,
									status: goal.status,
									state: goal.status,
									enabled: mockGoalState.enabled,
									mode: mockGoalState.mode,
									tokenBudget: goal.tokenBudget,
									tokensUsed: goal.tokensUsed,
									timeUsedSeconds: goal.timeUsedSeconds,
								}
							: null,
				},
			});
		};
		const emitGoalUpdated = (): void => {
			emit({ type: "goal_updated", ...goalResult() });
			publishGoal();
		};
		const btwLatestTurn = (record: MockBtwRecord): MockBtwTurn => record.followUps?.at(-1) ?? record;
		const emitBtwRecord = (record: MockBtwRecord): void => {
			emit({ type: "btw_record", record: cloneFrame(record) });
		};
		const findRunningBtw = (): MockBtwRecord | undefined =>
			mockBtwRecords.find((record) => btwLatestTurn(record).status === "running");
		const runMockBtw = (record: MockBtwRecord, turn: MockBtwTurn): void => {
			const chunks = [
				`Side answer about "${turn.question}".\n\n`,
				"This is an offline mock /btw reply: it does not touch the main conversation. ",
				"Use `f` to follow up, `c` to copy, and Esc to close.",
			];
			let index = 0;
			const tick = (): void => {
				if (turn.status !== "running") return;
				const chunk = chunks[index++];
				if (chunk === undefined) {
					turn.status = "complete";
					turn.updatedAt = Date.now();
					emitBtwRecord(record);
					return;
				}
				turn.answer += chunk;
				turn.updatedAt = Date.now();
				emit({ type: "btw_delta", recordId: record.id, delta: chunk });
				setTimeout(tick, 60);
			};
			setTimeout(tick, 90);
		};
		const emit = (frame: Record<string, unknown>) => {
			for (const listener of listeners) listener(frame);
		};
		const mockSubagents: Array<Record<string, unknown>> = [
			{
				id: "ScoutDemo",
				index: 0,
				agent: "task",
				agentSource: "builtin",
				status: "running",
				task: "Inspect repository",
				sessionFile: "/tmp/mock-subagent-scout.jsonl",
				lastUpdate: Date.now(),
				progress: {
					id: "ScoutDemo",
					status: "running",
					currentTool: "read",
					currentToolArgs: "src/main.ts",
					currentToolArgsKey: "path",
					toolCount: 2,
					recentOutput: ["Reading entry point", "Found RPC wiring"],
				},
			},
			{
				id: "WorkerDemo",
				index: 1,
				agent: "task",
				agentSource: "builtin",
				status: "completed",
				task: "Update tests",
				sessionFile: "/tmp/mock-subagent-worker.jsonl",
				lastUpdate: Date.now() - 5_000,
				progress: { id: "WorkerDemo", status: "completed", toolCount: 1, recentOutput: ["Tests updated"] },
			},
		];
		const mockSubagentMessages = new Map<string, Array<Record<string, unknown>>>([
			[
				"ScoutDemo",
				[
					{ role: "user", content: [{ type: "text", text: "Inspect repository" }] },
					{ role: "assistant", content: [{ type: "thinking", thinking: "Check RPC wiring" }, { type: "toolCall", id: "c1", name: "read", arguments: { path: "src/main.ts" } }] },
					{ role: "toolResult", toolName: "read", content: [{ type: "text", text: "src/main.ts loaded" }], isError: false },
					{ role: "assistant", content: [{ type: "text", text: "RPC wiring looks good." }] },
				],
			],
			["WorkerDemo", [{ role: "user", content: [{ type: "text", text: "Update tests" }] }, { role: "assistant", content: [{ type: "text", text: "Tests updated." }] }]],
		]);
		const respond = (command: Record<string, unknown>): void => {
			const id = String(command.id ?? "");
			const type = String(command.type ?? "");
			const reply = (data: unknown) => emit({ id, type: "response", command: type, success: true, data });
			const replyError = (message: string, code: string) =>
				emit({ id, type: "response", command: type, success: false, error: { message }, code });
			switch (type) {
				case "get_model_picker":
					reply({
						rows: [
							{
								provider: "demo",
								id: "demo-model",
								name: "Demo Model",
								current: currentModel.id === "demo-model",
								thinking: ["off", "low", "high"],
								contextWindow: 128000,
								source: "built-in catalog",
								endpoint: "https://api.demo.dev/v1",
							},
							{
								provider: "demo",
								id: "alt-model",
								name: "Alt Model",
								current: currentModel.id === "alt-model",
								thinking: ["off", "medium"],
								contextWindow: 256000,
								source: "~/.omp/agent/models.yml",
								endpoint: "https://alt.demo.dev/v1",
							},
						],
						recent: 0,
						total: 2,
					});
					return;
				case "get_state":
					reply({
						model: {
							provider: currentModel.provider,
							id: currentModel.id,
							name: currentModel.name,
							contextWindow: currentModel.contextWindow,
						},
						thinkingLevel: mockThinking,
						thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max", "auto"],
						contextUsage: { tokens: mockContextUsed, contextWindow: currentModel.contextWindow },
						autoCompactionEnabled: true,
						sessionId: fresh ? "mock-new-session" : "mock-demo-session",
						sessionFile: fresh
							? "/tmp/mock-new-session.jsonl"
							: (process.env.SHIGMA_MOCK_SESSION_FILE ?? "/tmp/mock-demo-session.jsonl"),
						goal: mockGoalState ? cloneFrame(mockGoalState) : null,
					});
					return;
				case "get_messages": {
					if (process.env.SHIGMA_MOCK_HISTORY_FAIL) {
						replyError("mock history failure", "timeout");
						return;
					}
					reply({
						messages: fresh
							? []
							: [
									{ role: "user", timestamp: "2026-12-02T10:00:00.000Z", content: [{ type: "text", text: "Loaded session history" }] },
									{ role: "assistant", timestamp: "2026-12-02T10:00:01.000Z", model: "demo/demo-model", content: [{ type: "text", text: "History reply" }] },
								],
					});
					return;
				}
				case "get_messages_page": {
					if (process.env.SHIGMA_MOCK_HISTORY_FAIL) {
						replyError("mock history failure", "timeout");
						return;
					}
					const all = fresh
						? []
						: [
								{ role: "user", timestamp: "2026-12-02T10:00:00.000Z", content: [{ type: "text", text: "Loaded session history" }] },
								{ role: "assistant", timestamp: "2026-12-02T10:00:01.000Z", model: "demo/demo-model", content: [{ type: "text", text: "History reply" }] },
							];
					const limit = Math.max(1, Math.min(500, Number(command.limit ?? 100) || 100));
					const start = Math.max(0, Number(command.cursor ?? 0) || 0);
					const end = Math.min(all.length, start + limit);
					reply({
						messages: all.slice(start, end),
						totalMessages: all.length,
						...(end < all.length ? { nextCursor: String(end) } : {}),
					});
					return;
				}
				case "get_available_commands":
					reply({
						commands: [
							{ name: "changelog", source: "builtin", description: "show changelog" },
							{ name: "browser", source: "builtin", description: "open browser" },
							{ name: "dirs", source: "builtin", description: "manage dirs" },
							{ name: "deploy", source: "skill", description: "deploy the service" },
							{ name: "review", source: "mcp", description: "MCP prompt for review" },
						],
					});
					return;
				case "cycle_thinking_level":
					reply({ level: "high" });
					return;
				case "export_html":
					reply({ path: "/tmp/shigma-export.html" });
					return;
				case "handoff":
					reply({ savedPath: "/tmp/shigma-handoff.jsonl" });
					return;
				case "compact": {
					const id = `compact-mock-${++compactCounter}`;
					const summary = "Compacted mock conversation: earlier turns were summarized.";
					mockContextUsed = 12_300;
					reply({ summary, tokensBefore: 12_300, tokensAfter: 4_100 });
					// `SHIGMA_MOCK_COMPACT=1` — сценарий для PTY: живая строка и
					// тул-блок компакции без запуска omp.
					if (process.env.SHIGMA_MOCK_COMPACT) {
						backend.compactingId = id;
						backend.timers.push(
							setTimeout(() => {
								backend.emit({ type: "compaction_start", id, mode: "manual", at: Date.now() });
							}, 50),
							setTimeout(() => {
								backend.compactingId = undefined;
								mockContextUsed = 4_100;
								backend.emit({
									type: "compaction_end",
									id,
									mode: "manual",
									tokensBefore: 12_300,
									tokensAfter: 4_100,
									summary,
									at: Date.now(),
								});
								backend.emit({ type: "state_update", state: { contextUsed: 4_100, contextWindow: 128_000 } });
							}, 400),
						);
					}
					return;
				}
				case "clear_context":
					reply({ droppedCount: mockContextUsed > 0 ? 1 : 0 });
					mockContextUsed = 0;
					backend.emit({ type: "state_update", state: { contextUsed: 0, contextWindow: 128_000 } });
					return;
				case "new_session":
					fresh = true;
					reply({ sessionId: "mock-new-session", sessionFile: "/tmp/mock-new-session.jsonl" });
					return;
				case "open_session":
				case "switch_session":
					fresh = false;
					if (process.env.SHIGMA_MOCK_EXTENSION_ON_SWITCH === "1") {
						emit({
							type: "extension_ui_request",
							id: "mock-switch-status",
							method: "notify",
							message: "session switched",
						});
					}
					reply({});
					return;
				case "set_thinking_level": {
					if (typeof command.level === "string") mockThinking = command.level;
					reply({});
					backend.emit({ type: "state_update", state: { thinkingLevel: mockThinking } });
					return;
				}
				case "set_model": {
					const provider = typeof command.provider === "string" ? command.provider : currentModel.provider;
					const id = typeof command.modelId === "string" ? command.modelId : currentModel.id;
					const seekingAlt = provider === "demo" && id === "alt-model";
					currentModel = {
						provider,
						id,
						name: seekingAlt ? "Alt Model" : id,
						contextWindow: seekingAlt ? 256_000 : 128_000,
					};
					if (typeof command.thinkingLevel === "string") mockThinking = command.thinkingLevel;
					reply({});
					backend.emit({
						type: "state_update",
						state: {
							model: `${provider}/${id}`,
							thinkingLevel: mockThinking,
							contextUsed: mockContextUsed,
							contextWindow: currentModel.contextWindow,
						},
					});
					return;
				}
				case "fork":
					reply({});
					return;
				case "get_subagents":
					reply({ subagents: mockSubagents });
					return;
				case "get_subagent_messages": {
					const id = String(command.subagentId ?? "");
					const messages = mockSubagentMessages.get(id) ?? [];
					reply({
						sessionFile: String(mockSubagents.find((agent) => agent.id === id)?.sessionFile ?? ""),
						fromByte: 0,
						nextByte: JSON.stringify(messages).length,
						reset: false,
						entries: [],
						messages,
					});
					return;
				}
				case "cancel_subagent": {
					const id = String(command.subagentId ?? "");
					const agent = mockSubagents.find((entry) => entry.id === id);
					if (agent && String(agent.status) === "running") {
						agent.status = "aborted";
						if (agent.progress && typeof agent.progress === "object") {
							(agent.progress as Record<string, unknown>).status = "aborted";
						}
						reply({ cancelled: true });
					} else {
						reply({ cancelled: false });
					}
					return;
				}
				case "steer_subagent": {
					const id = String(command.subagentId ?? "");
					const message = String(command.message ?? "");
					const list = mockSubagentMessages.get(id) ?? [];
					list.push({ role: "user", content: [{ type: "text", text: message }] });
					mockSubagentMessages.set(id, list);
					const agent = mockSubagents.find((entry) => entry.id === id);
					if (agent && agent.progress && typeof agent.progress === "object") {
						(agent.progress as Record<string, unknown>).lastIntent = `steer: ${message}`;
					}
					backend.emit({ type: "notice", level: "info", text: `Steer sent to ${id}` });
					reply({});
					return;
				}
				case "remove_queued_message": {
					const message = String(command.message ?? "");
					const queue = command.queue === "steering" ? "steering" : "followUp";
					backend.removeQueued(message, queue);
					reply({ removed: true });
					return;
				}
				case "promote_queued_message": {
					backend.promoteQueued(String(command.message ?? ""));
					reply({ promoted: true });
					return;
				}
				case "goal": {
					const op = String(command.op ?? "get");
					if (op === "get") {
						reply(goalResult());
						return;
					}
					if (op === "create") {
						const objective = String(command.objective ?? "").trim();
						if (!objective) {
							replyError("objective is required when op=create", "goal");
							return;
						}
						if (mockGoalState?.enabled) {
							replyError("A goal is already active. Drop it before creating another.", "goal_active");
							return;
						}
						if (mockGoalState?.goal.status === "paused") {
							replyError("Resume or drop the paused goal before creating another.", "goal_paused");
							return;
						}
						const tokenBudget =
							typeof command.token_budget === "number" && Number.isInteger(command.token_budget) && command.token_budget > 0
								? command.token_budget
								: undefined;
						const now = Date.now();
						mockGoalState = {
							enabled: true,
							mode: "active",
							goal: {
								id: `goal-${++mockGoalCounter}`,
								objective,
								status: "active",
								...(tokenBudget !== undefined ? { tokenBudget } : {}),
								tokensUsed: 0,
								timeUsedSeconds: 0,
								createdAt: now,
								updatedAt: now,
							},
						};
						reply(goalResult());
						emitGoalUpdated();
						return;
					}
					if (op === "pause") {
						if (mockGoalState?.goal) {
							mockGoalState.enabled = false;
							mockGoalState.goal.status = "paused";
							mockGoalState.goal.updatedAt = Date.now();
						}
						reply(goalResult());
						emitGoalUpdated();
						return;
					}
					if (op === "resume") {
						if (!mockGoalState?.goal || mockGoalState.goal.status !== "paused") {
							replyError("No paused goal to resume.", "goal_paused");
							return;
						}
						mockGoalState.enabled = true;
						mockGoalState.mode = "active";
						mockGoalState.goal.status = "active";
						mockGoalState.goal.updatedAt = Date.now();
						reply(goalResult());
						emitGoalUpdated();
						return;
					}
					if (op === "drop") {
						if (mockGoalState?.goal) {
							mockGoalState = undefined;
							reply({ goal: null, state: null });
							emitGoalUpdated();
							return;
						}
						reply({ goal: null, state: null });
						return;
					}
					replyError(`Unknown goal op: ${op}`, "goal_op");
					return;
				}
				case "btw": {
					const question = String(command.question ?? "").trim();
					if (!question) {
						replyError("btw requires a non-empty question", "btw");
						return;
					}
					if (findRunningBtw()) {
						replyError("A /btw question is still running; cancel it first", "btw_busy");
						return;
					}
					const now = Date.now();
					const recordId = typeof command.recordId === "string" ? command.recordId : undefined;
					let record: MockBtwRecord;
					let turn: MockBtwTurn;
					if (recordId !== undefined) {
						const index = mockBtwRecords.findIndex((entry) => entry.id === recordId);
						if (index < 0) {
							replyError(`Unknown /btw topic: ${recordId}`, "btw_topic");
							return;
						}
						const previous = mockBtwRecords[index]!;
						turn = { question, answer: "", status: "running", createdAt: now, updatedAt: now };
						record = { ...previous, followUps: [...(previous.followUps ?? []), turn] };
						mockBtwRecords[index] = record;
					} else {
						turn = { question, answer: "", status: "running", createdAt: now, updatedAt: now };
						record = { ...turn, id: `btw-${++mockBtwCounter}`, leafId: null };
						// Новый топик хранит первый ход в собственных полях record, а не в followUps.
						turn = record;
						mockBtwRecords.push(record);
					}
					emitBtwRecord(record);
					reply({ record: cloneFrame(record) });
					runMockBtw(record, turn);
					return;
				}
				case "btw_cancel": {
					const recordId = typeof command.recordId === "string" ? command.recordId : undefined;
					const record = findRunningBtw();
					if (!record || (recordId !== undefined && record.id !== recordId)) {
						reply({ cancelled: false });
						return;
					}
					const turn = btwLatestTurn(record);
					turn.status = "cancelled";
					turn.updatedAt = Date.now();
					emitBtwRecord(record);
					reply({ cancelled: true });
					return;
				}
				case "get_btw_history":
					reply({
						records: cloneFrame(
							[...mockBtwRecords].sort(
								(a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || b.id.localeCompare(a.id),
							),
						),
					});
					return;
				default:
					reply({});
			}
		};
		setTimeout(() => emit({ type: "ready", protocolVersion: 2, supportedProtocolVersions: [1, 2] }), 0);
		const readyFrame = { type: "ready", protocolVersion: 2, supportedProtocolVersions: [1, 2] };
		const askMode = process.env.SHIGMA_MOCK_ASK;
		return {
			subscribe(listener: (frame: Record<string, unknown>) => void) {
				listeners.add(listener);
				// RpcActions подписывается уже после старта mock: отдаём ready каждому.
				setTimeout(() => listener(readyFrame), 0);
				if (askMode) {
					const frame = mockAskFrame(askMode);
					if (askMode === "tool") {
						setTimeout(
							() =>
								backend.emit({
									type: "tool_call",
									id: "mock-ask-tool-call",
									name: "ask",
									args: { html: MOCK_FORM_HTML },
								}),
							300,
						);
					}
					if (frame) setTimeout(() => listener(frame), 350);
				}
				return () => listeners.delete(listener);
			},
			send(command: Record<string, unknown>) {
				setTimeout(() => {
					if (command.type === "extension_ui_response") {
						const payload = JSON.stringify(command);
						if (process.env.SHIGMA_MOCK_ASK_LOG) {
							appendFileSync(process.env.SHIGMA_MOCK_ASK_LOG, `${payload}\n`);
						}
						if (askMode === "tool") {
							const data = (command.data ?? {}) as Record<string, unknown>;
							const answers = Object.entries(data).map(([name, value]) => ({
								name,
								question: "Which database should the new service use?",
								answer: Array.isArray(value) ? value.join(", ") : String(value),
							}));
							backend.emit({
								type: "tool_result",
								id: "mock-ask-tool-call",
								ok: true,
								output: "",
								details: command.cancelled === true ? { cancelled: true } : { answers },
							});
						}
						emit({ type: "notice", level: "info", message: `ASK_RESPONSE ${payload}` });
						return;
					}
					respond(command);
				}, 0);
			},
		};
	})();

	/** В mock режимы хранятся в main; методы нужны для единого контракта с RPC. */
	setPlanMode(_enabled: boolean): Promise<void> {
		return Promise.resolve();
	}

	setVibeMode(_enabled: boolean): Promise<void> {
		return Promise.resolve();
	}

	setPreciseMode(_enabled: boolean): Promise<void> {
		return Promise.resolve();
	}

	/** Mock guided-goal interview: один детерминированный вопрос ассистента. */
	startGuidedGoal(initial: string): Promise<void> {
		if (!this.started) this.start();
		this.aborted = false;
		this.clearTimers();
		this.streaming = true;
		const objective = initial.trim();
		const id = `guided-goal-${++this.turnCounter}`;
		const question = objective
			? `Before I set up goal mode for "${objective.length > 60 ? `${objective.slice(0, 59)}…` : objective}": what exact command proves success, and what should stay out of scope?`
			: "What do you want to achieve with goal mode? Tell me how I should verify success and what to avoid touching.";
		const now = Date.now();
		this.emit({ type: "turn_started", at: now });
		this.emit({ type: "assistant_start", id, at: now });
		this.timers.push(
			setTimeout(() => {
				if (this.aborted) return;
				this.emit({ type: "assistant_text", id, delta: question });
			}, 40),
			setTimeout(() => {
				if (this.aborted) return;
				this.emit({ type: "assistant_end", id, at: Date.now() });
			}, 60),
			setTimeout(() => {
				if (this.aborted) return;
				this.streaming = false;
				this.emit({
					type: "turn_metrics",
					assistantId: id,
					agent: "shigma code",
					mode: "build",
					model: "demo/demo-model",
					durationMs: 60,
					streamMs: 20,
					outputTokens: Math.max(1, Math.round(question.length / 4)),
					contextUsed: 1200,
					contextLimit: 128_000,
				});
				this.emit({ type: "session_settled", at: Date.now() });
			}, 80),
		);
		return Promise.resolve();
	}

	async restoreQueue(): Promise<{ steering: string[]; followUp: string[] } | undefined> {
		const steering = this.steering.map((item) => item.text);
		const followUp = this.queued.map((item) => item.text);
		this.steering = [];
		this.queued = [];
		this.emitQueue();
		return { steering, followUp };
	}

	async rewind(entryId: string): Promise<string | undefined> {
		return `prompt ${entryId}`;
	}

	dispose(): void {
		this.clearTimers();
		this.listeners.clear();
	}

	private clearTimers(): void {
		for (const timer of this.timers) clearTimeout(timer);
		this.timers = [];
	}
}
