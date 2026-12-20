/**
 * Общие типы модуля управления shigma.
 *
 * Ничего не импортируется из основного приложения: модуль должен подключаться
 * к `App` одним шагом и не ломаться от правок в других директориях.
 */

/**
 * Токены темы — структурно совместимы с `ThemeColors` из `src/themes/builtin.ts`.
 * Передавайте `theme.colors` напрямую.
 */
export type ThemeTokens = {
	bg: string;
	fg: string;
	muted: string;
	dim: string;
	thinking: string;
	userBg: string;
	rule: string;
	accent: string;
	success: string;
	inlineCode: string;
	codeBlock: string;
	warn: string;
	modeEdit: string;
	modePlan: string;
	surface: string;
};

/** Тема по умолчанию — копия `claude-dark`, чтобы demo-harness жил без App. */
export const DEFAULT_THEME_TOKENS: ThemeTokens = {
	bg: "#111111",
	fg: "#fafbf8",
	muted: "#8b8b87",
	dim: "#5c5c58",
	thinking: "#9898a6",
	userBg: "#3e3e3e",
	rule: "#343432",
	accent: "#e07557",
	success: "#5cdb7a",
	inlineCode: "#717bac",
	codeBlock: "#d5b1ad",
	warn: "#ce7f87",
	modeEdit: "#7aa2f7",
	modePlan: "#5cdb7a",
	surface: "#171718",
};

/** Значения thinking, которые принимает omp. */
export type ThinkingLevel = "inherit" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
/** `set_thinking_level` принимает ещё и `auto`. */
export type ConfiguredThinkingLevel = ThinkingLevel | "auto";

/** Минимальный контракт транспорта: отправка кадра + подписка на все входящие кадры. */
export interface RpcTransport {
	send(command: RpcCommand): void;
	subscribe(listener: (frame: RpcFrame) => void): () => void;
}

/** Snapshot записи субагента из `get_subagents`. */
export type RpcSubagentSnapshot = {
	id: string;
	index?: number;
	agent?: string;
	agentSource?: string;
	description?: string;
	status?: string;
	task?: string;
	assignment?: string;
	sessionFile?: string;
	lastUpdate?: number;
	parentToolCallId?: string;
	progress?: {
		id?: string;
		status?: string;
		currentTool?: string;
		currentToolArgs?: unknown;
		currentToolArgsKey?: string;
		currentToolIntent?: string;
		lastIntent?: string;
		stage?: string;
		toolCount?: number;
		requests?: number;
		recentOutput?: string[];
		recentTools?: Array<{ tool?: string; name?: string; args?: unknown; argsKey?: string; isError?: boolean }>;
		durationMs?: number;
		[key: string]: unknown;
	};
	[key: string]: unknown;
};

export type RpcSubagentMessagesResult = {
	sessionFile?: string;
	fromByte?: number;
	nextByte?: number;
	reset?: boolean;
	entries?: unknown[];
	messages?: unknown[];
};

/** Команда stdin. Конкретные формы описаны в `services/rpc-actions.ts`. */
export type RpcCommand = {
	id?: string;
	type: string;
	[key: string]: unknown;
};

/** Любой кадр stdout (ready / response / событие / extension_ui_request). */
export type RpcFrame = {
	type: string;
	id?: string;
	command?: string;
	success?: boolean;
	data?: unknown;
	error?: unknown;
	code?: string;
	[key: string]: unknown;
};

/** Ошибка команды omp: текст + машиночитаемый `code` (`session_busy`, `stale_cursor`, …). */
export class RpcError extends Error {
	readonly command: string;
	readonly code?: string;
	readonly payload?: unknown;
	constructor(command: string, message: string, code?: string, payload?: unknown) {
		super(`${command}: ${message}`);
		this.name = "RpcError";
		this.command = command;
		this.code = code;
		this.payload = payload;
	}
}

export type ModelPickerRole = { role: string; label: string; auto?: boolean };

/** Строка `get_model_picker`. */
export type ModelPickerRow = {
	provider: string;
	id: string;
	name: string;
	role?: string;
	roles?: ModelPickerRole[];
	thinking?: ConfiguredThinkingLevel[];
	thinkingLevel?: ConfiguredThinkingLevel;
	overContext?: boolean;
	current?: boolean;
	/** Метаданные для split-preview. */
	source?: string;
	endpoint?: string;
	contextWindow?: number;
};

export type ModelPickerResult = { rows: ModelPickerRow[]; recent: number; total: number };

/** `get_state` — только поля, которые нужны управлению. */
export type OmpSessionState = {
	model?: { provider?: string; id?: string; name?: string; contextWindow?: number } | string;
	thinkingLevel?: ThinkingLevel;
	configuredThinkingLevel?: ConfiguredThinkingLevel;
	thinkingLevels?: ThinkingLevel[];
	isStreaming?: boolean;
	isCompacting?: boolean;
	sessionFile?: string;
	sessionId?: string;
	sessionName?: string;
	autoCompactionEnabled?: boolean;
	autoRetryEnabled?: boolean;
	messageCount?: number;
	contextUsage?: { tokens?: number; contextWindow?: number; percent?: number };
	cwd?: string;
	[key: string]: unknown;
};

/** Каталог слэш-команд из `get_available_commands`. */
export type SlashCommandInfo = {
	name: string;
	source: string;
	aliases?: string[];
	description?: string;
	input?: { hint?: string };
	subcommands?: Array<{ name: string; description?: string }>;
};

/** Goal record из RPC `goal` / `get_state` / `goal_updated` (omp 19.6+). */
export type OmpGoalStatus = "active" | "paused" | "budget-limited" | "complete" | "dropped";

export type OmpGoal = {
	id?: string;
	objective?: string;
	status?: OmpGoalStatus | string;
	tokenBudget?: number;
	tokensUsed?: number;
	timeUsedSeconds?: number;
	createdAt?: number;
	updatedAt?: number;
};

/** GoalModeState: обёртка omp вокруг Goal с флагом enabled/mode. */
export type OmpGoalModeState = {
	enabled?: boolean;
	mode?: "active" | "exiting" | string;
	reason?: string;
	goal?: OmpGoal;
};

/** Ответ RPC-команды `goal` (`get`/`create`/`resume`/`pause`/`drop`). */
export type OmpGoalResult = {
	goal?: OmpGoal | null;
	state?: OmpGoalModeState | null;
};

/** Один ход side-вопроса `/btw` из RPC. */
export type BtwHistoryTurn = {
	question: string;
	answer: string;
	status: "running" | "complete" | "cancelled" | "error" | "interrupted" | string;
	createdAt?: number;
	updatedAt?: number;
	error?: string;
};

/** Топик `/btw`: первый вопрос/ответ и follow-up ходы. */
export type BtwHistoryRecord = BtwHistoryTurn & {
	id: string;
	leafId?: string | null;
	title?: string;
	followUps?: BtwHistoryTurn[];
};

/** Запись сессии (общая структурная часть; omp добавляет свои типы). */
export type SessionEntry = {
	type: string;
	id: string;
	parentId: string | null;
	timestamp: string;
	message?: {
		role?: string;
		content?: unknown;
		model?: string;
		provider?: string;
		thinkingLevel?: string;
		stopReason?: string;
		command?: string;
		output?: string;
		exitCode?: number;
	};
	model?: string;
	provider?: string;
	modelId?: string;
	label?: string;
	targetId?: string;
	summary?: string;
	name?: string;
	thinkingLevel?: string;
	[key: string]: unknown;
};

/** Узел `get_tree`. */
export type SessionTreeNode = {
	entry: SessionEntry;
	children: SessionTreeNode[];
	label?: string;
};

export type SessionTreePayload = { tree: SessionTreeNode[]; leafId: string | null };

/** Ответ `navigate_tree`. */
export type NavigateTreeResult = {
	cancelled: boolean;
	aborted?: boolean;
	editorText?: string;
};

/** Опция одного вопроса `ask` (RPC `AskOption`). */
export type AskOption = {
	/** Точное значение ответа; по нему omp матчит `selectedOptions`. */
	label: string;
	description?: string;
	preview?: string;
	/** Дополнительные поля диалектов (`reason` и т.п.) не теряем. */
	reason?: string;
	[key: string]: unknown;
};

/** Один вопрос `ask` (RPC `AskQuestion`). */
export type AskQuestion = {
	id: string;
	question: string;
	header?: string;
	options: AskOption[];
	multi?: boolean;
	/** Индекс рекомендованной опции; при таймауте omp берёт её. */
	recommended?: number;
};

/** Ответ на один вопрос `ask` (RPC `AskAnswer`). */
export type AskAnswer = {
	id: string;
	selectedOptions: string[];
	customInput?: string;
};

/** Нормализованный запрос extension UI. */
export type ExtensionUiRequest = {
	id: string;
	method: string;
	title: string;
	message?: string;
	options?: string[];
	optionDetails?: Array<{ description?: string }>;
	initialIndex?: number;
	selectionMarker?: "radio" | "checkbox";
	checkedIndices?: number[];
	markableCount?: number;
	timeout?: number;
	secret?: boolean;
	level?: string;
	url?: string;
	targetId?: string;
	questions?: AskQuestion[];
	html?: string;
	/** omp помечает select как approval (например, подтверждение плана). */
	approval?: boolean;
	/** Абсолютный путь plan-файла в approval-запросе. */
	planFilePath?: string;
	[key: string]: unknown;
};

/** Что вернуть omp на extension UI. */
export type ExtensionUiResponse =
	| { type: "extension_ui_response"; id: string; value: string }
	| { type: "extension_ui_response"; id: string; confirmed: boolean }
	| { type: "extension_ui_response"; id: string; cancelled: true; timedOut?: boolean }
	| { type: "extension_ui_response"; id: string; answers: Array<{ id: string; selectedOptions: string[]; customInput?: string }> }
	| { type: "extension_ui_response"; id: string; data: Record<string, string | number | string[] | boolean> };

/** Пункт любого пикера. */
export type PickerItem = {
	id: string;
	title: string;
	description?: string;
	badge?: string;
	section?: string;
	current?: boolean;
	disabled?: boolean;
	/** Для @-ролей. */
	role?: string;
	/** Роли модели: `{role,label}` пары (model picker). */
	roles?: { role: string; label: string; auto?: boolean }[];
	thinking?: ConfiguredThinkingLevel[];
	thinkingLevel?: ConfiguredThinkingLevel;
	overContext?: boolean;
	payload?: unknown;
};

/** Простая пара ключ/значение для строк настроек. */
export type SettingRow = {
	key: string;
	label: string;
	value: string;
	hint?: string;
};
