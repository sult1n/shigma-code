import type { ToolDisplayVariant } from "../format/tool-display.ts";

/** Вложение-картинка, отправляемое модели вместе с prompt. */
export type PromptImage = {
	type: "image";
	/** Base64-данные без data: префикса. */
	data: string;
	mimeType: string;
	detail?: "auto" | "low" | "high" | "original";
	/** Клиентские метаданные для UI; в RPC не отправляются. */
	name?: string;
	width?: number;
	height?: number;
	size?: number;
};

/** Внутренняя модель: события бэкенда и блоки транскрипта. */
export type BackendEvent =
	| { type: "user_message"; id: string; text: string; images?: string[] }
	| { type: "thinking_start"; id: string; at: number }
	| { type: "thinking_delta"; id: string; delta: string; at: number }
	| { type: "thinking_end"; id: string; at: number }
	| { type: "assistant_start"; id: string; at: number }
	| { type: "assistant_text"; id: string; delta: string }
	| { type: "assistant_end"; id: string; at: number }
	| { type: "tool_call"; id: string; name: string; args: unknown }
	| {
			/** Снимок стримящихся аргументов tool call (до tool_execution_start). */
			type: "tool_call_stream";
			id: string;
			/** Прежний provisional id, если на toolcall_end он уточнился. */
			previousId?: string;
			name: string;
			rawArgs: string;
			at: number;
	  }
	| {
			/** Валидная активность провайдера без отображаемого блока. */
			type: "stream_activity";
			at: number;
	  }
	| {
			type: "tool_result";
			id: string;
			ok: boolean;
			output: string;
			details?: unknown;
			durationMs?: number;
	  }
	| {
			type: "turn_metrics";
			/** К какому ответу прикрепить футер; без него — отдельный блок. */
			assistantId?: string;
			/** Имя агента для футера: основной «shigma code» или активный субагент. */
			agent?: string;
			mode: string;
			model: string;
			/** Полное wall-clock время хода: prompt → agent_end. */
			durationMs: number;
			/** Активное время стриминга LLM (без bash/wait): знаменатель tok/s. */
			streamMs?: number;
			outputTokens: number;
			contextUsed: number;
			contextLimit: number;
	  }
	| { type: "state_update"; state: SessionState }
	| {
			type: "commands_update";
			commands: { name: string; source?: string; aliases?: string[]; description?: string }[];
	  }
	| {
			type: "compaction_start";
			id: string;
			mode: "manual" | "auto";
			/** Метод omp (`/compact <mode>`): soft, remote, handoff, ... */
			method?: string;
			reason?: string;
			action?: string;
			at: number;
	  }
	| {
			type: "compaction_end";
			id: string;
			mode: "manual" | "auto";
			method?: string;
			tokensBefore?: number;
			tokensAfter?: number;
			summary?: string;
			aborted?: boolean;
			skipped?: boolean;
			error?: string;
			at: number;
	  }
	| { type: "todos_update"; phases: TodoPhase[] }
	| { type: "subagent_update"; agent: SubagentInfo }
	| { type: "job_update"; job: JobInfo }
	| {
			/** Компактная однострочная активность в ленте (todos/agents/jobs). */
			type: "activity";
			id: string;
			label: string;
			detail?: string;
			tone: "running" | "success" | "warn" | "muted";
			at: number;
	  }
	| { type: "shell_result"; id: string; ok: boolean; output: string; durationMs?: number; exitCode?: number }
	| { type: "queue"; steering: string[]; followUp: string[] }
	| { type: "session_settled"; at: number }
	| { type: "extension_error"; extensionPath?: string; event?: string; error: string }
	| {
			type: "command_result";
			id?: string;
			agentInvoked?: boolean;
			status?: string;
			error?: string;
			sessionSettled?: boolean;
	  }
	| {
			/** Началась автоматическая пауза перед повтором хода. */
			type: "retry_start";
			attempt: number;
			maxAttempts: number;
			delayMs: number;
			errorMessage: string;
			at: number;
	  }
	| { type: "retry_end"; success: boolean; attempt?: number; finalError?: string; at: number }
	| {
			/** Провайдер переключился на fallback-модель. */
			type: "retry_fallback";
			from?: string;
			to?: string;
			role?: string;
			reason?: string;
			at: number;
	  }
	| {
			/** Ошибка/abort хода, которую нельзя терять даже при пустом content. */
			type: "turn_error";
			message: string;
			stopReason?: string;
			/** true — после этого события ход точно завершён. */
			terminal: boolean;
			/** Та же ошибка уже была показана в этом ходе. */
			duplicate?: boolean;
			at: number;
	  }
	| { type: "turn_started"; at: number }
	| { type: "notice"; level: "info" | "warn" | "error"; text: string };

/** Реальное состояние сессии из `get_state` / usage сообщений. */
export type SessionState = {
	model?: string;
	thinkingLevel?: string;
	contextUsed?: number;
	contextWindow?: number;
	autoCompaction?: boolean;
	/** Доля prompt-кэша: cacheRead / (input + cacheRead). */
	cachePercent?: number;
	/** Накопленная стоимость сессии в долларах. */
	cost?: number;
	mcpServers?: number;
	cwd?: string;
	branch?: string;
	/** `hasPendingAsyncWork` из get_state: false — фоновых джоб/агентов больше нет. */
	pendingAsyncWork?: boolean;
	sessionName?: string;
	sessionId?: string;
	/** `get_state.isSettled` / `session_settled`: сессия полностью простаивает. */
	isSettled?: boolean;
	/** `get_state.isCompacting`: контекст компактится прямо сейчас. */
	isCompacting?: boolean;
	/** `get_state.planModeEnabled` (нативный plan mode omp >= 19.8.3). */
	planModeEnabled?: boolean;
	goal?: {
		objective?: string;
		/** Legacy alias статуса цели (`status` или старое поле `state`). */
		state?: string;
		status?: string;
		enabled?: boolean;
		mode?: string;
		tokenBudget?: number;
		tokensUsed?: number;
		timeUsedSeconds?: number;
	} | null;
	fastModeEnabled?: boolean;
	fastModeActive?: boolean;
	slowModeSupported?: boolean;
	slowModeEnabled?: boolean;
	usageLimit?: {
		stage?: string;
		resetsAtSec?: number;
		allowanceLeftPercent?: number;
		extraUsage?: boolean;
	} | null;
	continueShortcuts?: boolean;
	tokensPerSecond?: number;
};

export type UserBlock = { kind: "user"; id: string; text: string; images?: string[] };

export type ThinkingBlock = {
	kind: "thinking";
	id: string;
	text: string;
	startedAt: number;
	endedAt?: number;
	/** Явная длительность; 0 — «неизвестно», не рисовать 1ms. */
	durationMs?: number;
	expanded: boolean;
};

export type TodoTask = { content: string; status: string };
export type TodoPhase = { name: string; tasks: TodoTask[] };

export type SubagentInfo = {
	id: string;
	name: string;
	role?: string;
	status: "running" | "done" | "error" | "aborted";
	action?: string;
	tools?: number;
	startedAt: number;
	/** Последний шаг/строка из subagent_event для инспектора. */
	logs?: string[];
	updatedAt?: number;
	finishedAt?: number;
};

export type JobInfo = {
	id: string;
	command: string;
	status: "running" | "done" | "error";
	startedAt: number;
	/** Последняя строка асинхронного вывода, если omp её прислал. */
	output?: string;
	/** bash / eval / task — из details.async.type. */
	type?: string;
	/** ID субагента: такие записи не являются bg bash-джобами. */
	agentId?: string;
	/** Есть ли RPC-путь отмены (abort_bash). */
	cancellable?: boolean;
	updatedAt?: number;
	finishedAt?: number;
};

export type ToolBlock = {
	kind: "tool";
	id: string;
	name: string;
	args: unknown;
	/** Момент появления вызова: для `(running 65s)` у task/wait. */
	startedAt?: number;
	status: "pending" | "ok" | "error";
	output: string;
	details?: unknown;
	durationMs?: number;
	expanded: boolean;
	/** Аргументы ещё стримятся: блок в состоянии composing. */
	streaming?: { rawArgs: string };
	/** Прямой шелл из `!` / `!!`: рисуется как `● ! cmd`. */
	shell?: { excludeFromContext: boolean };
};

export type AssistantBlock = {
	kind: "assistant";
	id: string;
	text: string;
	startedAt: number;
	endedAt?: number;
	outputTokens?: number;
	/** Футер хода под этим ответом. */
	metrics?: {
		mode: string;
		agent?: string;
		model: string;
		durationMs: number;
		streamMs?: number;
		outputTokens: number;
		contextUsed: number;
		contextLimit: number;
	};
};

export type MetricsBlock = {
	kind: "metrics";
	id: string;
	mode: string;
	model: string;
	durationMs: number;
	streamMs?: number;
	outputTokens: number;
	contextUsed: number;
	contextLimit: number;
};

export type NoticeBlock = { kind: "notice"; id: string; level: "info" | "warn" | "error"; text: string };

/** Одна строка вида `● Updated todos  2/4 completed`. */
export type ActivityBlock = {
	kind: "activity";
	id: string;
	label: string;
	detail?: string;
	tone: "running" | "success" | "warn" | "muted";
};

/** Свёрнутая серия промежуточных шагов одного хода. */
export type TurnGroupBlock = {
	kind: "turnGroup";
	id: string;
	steps: Block[];
	expanded: boolean;
};

export type Block =
	| UserBlock
	| ThinkingBlock
	| ToolBlock
	| AssistantBlock
	| MetricsBlock
	| NoticeBlock
	| ActivityBlock
	| TurnGroupBlock;

export type UiState = {
	blocks: Block[];
	session: SessionState;
	todos: TodoPhase[];
	subagents: SubagentInfo[];
	jobs: JobInfo[];
	/** Dock раскрыт (Ctrl+D или клик). */
	dockExpanded: boolean;
	/** Ctrl+O: глобальный дефолт раскрытия тулзов и ризонинга. */
	defaultToolsExpanded: boolean;
	/** Ctrl+T: глобальный дефолт отображения тела ризонинга. */
	defaultThinkingExpanded: boolean;
	/** `/settings → Collapse long turns`; undefined = включено. */
	collapseLongTurns?: boolean;
	/** Вариант отображения стримящихся tool call: 1..4 (по умолчанию 2). */
	toolDisplayVariant?: ToolDisplayVariant;
	steering: string[];
	followUp: string[];
};
