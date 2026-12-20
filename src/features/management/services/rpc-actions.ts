/**
 * Типизированный клиент команд `omp --mode rpc-ui`.
 *
 * Транспорт абстрактный: нужен только `send(command)` и подписка на кадры.
 * Поэтому модуль одинаково работает поверх жирного процесса (App) и поверх
 * fake-транспорта в тестах/`demo-harness.ts`.
 */
import {
	type BtwHistoryRecord,
	type ConfiguredThinkingLevel,
	type ExtensionUiResponse,
	type ModelPickerResult,
	type OmpGoalResult,
	type NavigateTreeResult,
	type OmpSessionState,
	type RpcCommand,
	type RpcError as RpcErrorType,
	type RpcFrame,
	type RpcSubagentMessagesResult,
	type RpcSubagentSnapshot,
	type RpcTransport,
	type SessionEntry,
	type SessionTreePayload,
	type SlashCommandInfo,
	RpcError,
	type ThinkingLevel,
} from "../types.ts";

export type RpcActionsOptions = {
	/** Таймаут обычной команды, мс. */
	timeoutMs?: number;
	/** Таймаут `open_session` / `switch_session` (загрузка истории), мс. */
	sessionTimeoutMs?: number;
	/** Автоматически согласовать protocol v2 после `ready`. По умолчанию да. */
	negotiateV2?: boolean;
	/** Имя для отладки. */
	name?: string;
	/** Вызывать при любом `notice` от omp. */
	onNotice?: (notice: { level: string; message: string; source?: string }) => void;
};

export type RpcRequestOptions = { timeoutMs?: number };

/** Команда без id: `type` остаётся строкой при спреде. */
export type CommandInput = { type: string; id?: string } & Record<string, unknown>;

export type RpcOpenSessionResult = {
	cancelled?: boolean;
	resumed?: boolean;
	sessionId?: string;
	sessionFile?: string;
};

export type RpcMessagesPage = {
	messages: unknown[];
	totalMessages: number;
	nextCursor?: string;
};

type Pending = {
	id: string;
	command: string;
	resolve: (frame: RpcFrame) => void;
	reject: (error: Error) => void;
	timer: ReturnType<typeof setTimeout> | undefined;
};

/**
 * Клиент команд. Один экземпляр на один транспорт.
 * Методы возвращают `data` успешного ответа; ошибка — `RpcError`.
 */
export class RpcActions {
	private readonly transport: RpcTransport;
	private readonly options: Required<Omit<RpcActionsOptions, "onNotice" | "name">> & {
		onNotice?: RpcActionsOptions["onNotice"];
		name: string;
	};
	private readonly pending = new Map<string, Pending>();
	private readonly listeners = new Set<(frame: RpcFrame) => void>();
	private readonly uiListeners = new Set<(frame: RpcFrame) => void>();
	private readonly noticeListeners = new Set<(notice: { level: string; message: string; source?: string }) => void>();
	private subscribed: (() => void) | undefined;
	private counter = 0;
	private ready = false;
	private readyPayload: RpcFrame | undefined;
	private readyWaiters = new Set<() => void>();
	private negotiated = false;
	private disposed = false;

	constructor(transport: RpcTransport, options: RpcActionsOptions = {}) {
		this.transport = transport;
		this.options = {
			timeoutMs: options.timeoutMs ?? 15_000,
			sessionTimeoutMs: options.sessionTimeoutMs ?? 60_000,
			negotiateV2: options.negotiateV2 ?? true,
			name: options.name ?? "omp",
			onNotice: options.onNotice,
		};
		this.subscribed = transport.subscribe((frame) => this.handleFrame(frame));
	}

	// ── транспорт ────────────────────────────────────────────────────────────

	/** Отправить произвольную команду и дождаться ответа. */
	request<T = unknown>(command: CommandInput, options: RpcRequestOptions = {}): Promise<T> {
		if (this.disposed) return Promise.reject(new Error("RpcActions disposed"));
		const id = command.id ?? this.nextId(command.type);
		const frame: RpcCommand = { ...command, id };
		const timeoutMs = options.timeoutMs ?? this.options.timeoutMs;
		return new Promise<T>((resolve, reject) => {
			const timer =
				timeoutMs > 0
					? setTimeout(() => {
							const pending = this.pending.get(id);
							if (!pending) return;
							this.pending.delete(id);
							reject(new RpcError(command.type, `timeout ${timeoutMs} ms`, "timeout"));
						}, timeoutMs)
					: undefined;
			if (timer && typeof timer === "object" && "unref" in timer) timer.unref();
			this.pending.set(id, {
				id,
				command: command.type,
				resolve: (response) => resolve(response.data as T),
				reject,
				timer,
			});
			try {
				this.transport.send(frame);
			} catch (error) {
				this.pending.delete(id);
				if (timer) clearTimeout(timer);
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}

	/** Отправить команду без ожидания (для `abort_branch_summary` и подобных). */
	send(command: CommandInput): string {
		const id = command.id ?? this.nextId(command.type);
		this.transport.send({ ...command, id });
		return id;
	}

	/** Все кадры (после внутренней обработки). */
	onFrame(listener: (frame: RpcFrame) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Только `type === ...`. */
	on(type: string, listener: (frame: RpcFrame) => void): () => void {
		return this.onFrame((frame) => {
			if (frame.type === type) listener(frame);
		});
	}

	/** `extension_ui_request` — диалоги расширений. */
	onUiRequest(listener: (request: RpcFrame) => void): () => void {
		this.uiListeners.add(listener);
		return () => this.uiListeners.delete(listener);
	}

	onNotice(listener: (notice: { level: string; message: string; source?: string }) => void): () => void {
		this.noticeListeners.add(listener);
		return () => this.noticeListeners.delete(listener);
	}

	/** `ready` уже пришёл? */
	get isReady(): boolean {
		return this.ready;
	}

	get readyFrame(): RpcFrame | undefined {
		return this.readyPayload;
	}

	/** Дождаться `ready`; если транспорт уже готов — сразу. */
	waitForReady(timeoutMs = 15_000): Promise<RpcFrame> {
		if (this.ready) return Promise.resolve(this.readyPayload ?? { type: "ready" });
		return new Promise((resolve, reject) => {
			const timer =
				timeoutMs > 0
					? setTimeout(() => {
							this.readyWaiters.delete(onReady);
							reject(new RpcError("ready", `timeout ${timeoutMs} ms`, "timeout"));
						}, timeoutMs)
					: undefined;
			if (timer && typeof timer === "object" && "unref" in timer) timer.unref();
			const onReady = () => {
				if (timer) clearTimeout(timer);
				resolve(this.readyPayload ?? { type: "ready" });
			};
			this.readyWaiters.add(onReady);
		});
	}

	dispose(): void {
		this.disposed = true;
		for (const pending of this.pending.values()) {
			if (pending.timer) clearTimeout(pending.timer);
			pending.reject(new RpcError(pending.command, "client closed", "disposed"));
		}
		this.pending.clear();
		this.readyWaiters.clear();
		this.listeners.clear();
		this.uiListeners.clear();
		this.noticeListeners.clear();
		this.subscribed?.();
		this.subscribed = undefined;
	}

	// ── модель и thinking ────────────────────────────────────────────────────

	getModelPicker(query?: string, limit?: number, options: RpcRequestOptions = {}): Promise<ModelPickerResult> {
		return this.request(
			{ type: "get_model_picker", ...(query !== undefined ? { query } : {}), ...(limit !== undefined ? { limit } : {}) },
			options,
		);
	}

	getAvailableModels(options: RpcRequestOptions = {}): Promise<{ models: Array<Record<string, unknown>> }> {
		return this.request({ type: "get_available_models" }, options);
	}

	setModel(
		provider: string,
		modelId: string,
		thinkingLevel?: ConfiguredThinkingLevel,
		role?: string,
		options: RpcRequestOptions = {},
	): Promise<Record<string, unknown>> {
		return this.request(
			{
				type: "set_model",
				provider,
				modelId,
				...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
				...(role !== undefined ? { role } : {}),
			},
			options,
		);
	}

	setThinkingLevel(level: ConfiguredThinkingLevel, options: RpcRequestOptions = {}): Promise<void> {
		return this.request<void>({ type: "set_thinking_level", level }, options);
	}

	cycleModel(options: RpcRequestOptions = {}): Promise<{ model?: unknown; thinkingLevel?: string; isScoped?: boolean } | null> {
		return this.request({ type: "cycle_model" }, options);
	}

	cycleThinkingLevel(options: RpcRequestOptions = {}): Promise<{ level: ThinkingLevel } | null> {
		return this.request({ type: "cycle_thinking_level" }, options);
	}

	getAvailableThinkingLevels(options: RpcRequestOptions = {}): Promise<{ levels: ThinkingLevel[] }> {
		return this.request({ type: "get_available_thinking_levels" }, options);
	}

	// ── состояние и сессии ───────────────────────────────────────────────────

	getState(options: RpcRequestOptions = {}): Promise<OmpSessionState> {
		return this.request({ type: "get_state" }, options);
	}

	newSession(parentSession?: string, options: RpcRequestOptions = {}): Promise<{ cancelled?: boolean }> {
		return this.request({ type: "new_session", ...(parentSession ? { parentSession } : {}) }, options);
	}

	openSession(sessionDir: string, provider?: string, modelId?: string, options: RpcRequestOptions = {}): Promise<RpcOpenSessionResult> {
		return this.request(
			{
				type: "open_session",
				sessionDir,
				...(provider && modelId ? { provider, modelId } : {}),
			},
			{ timeoutMs: this.options.sessionTimeoutMs, ...options },
		);
	}

	switchSession(sessionPath: string, provider?: string, modelId?: string, options: RpcRequestOptions = {}): Promise<{ cancelled?: boolean }> {
		return this.request(
			{
				type: "switch_session",
				sessionPath,
				...(provider && modelId ? { provider, modelId } : {}),
			},
			{ timeoutMs: this.options.sessionTimeoutMs, ...options },
		);
	}

	fork(entryId?: string, options: RpcRequestOptions = {}): Promise<{ cancelled?: boolean }> {
		return this.request({ type: "fork", ...(entryId ? { entryId } : {}) }, { timeoutMs: this.options.sessionTimeoutMs, ...options });
	}

	navigateTree(
		entryId: string,
		options: { summarize?: boolean; customInstructions?: string; timeoutMs?: number } = {},
	): Promise<NavigateTreeResult> {
		return this.request(
			{
				type: "navigate_tree",
				entryId,
				...(options.summarize !== undefined ? { summarize: options.summarize } : {}),
				...(options.customInstructions !== undefined ? { customInstructions: options.customInstructions } : {}),
			},
			{ timeoutMs: options.timeoutMs ?? this.options.sessionTimeoutMs },
		);
	}

	abortBranchSummary(): void {
		this.send({ type: "abort_branch_summary" });
	}

	setLabel(entryId: string, label?: string, options: RpcRequestOptions = {}): Promise<void> {
		return this.request({ type: "set_label", entryId, ...(label !== undefined ? { label } : {}) }, options);
	}

	getBranchMessages(options: RpcRequestOptions = {}): Promise<{ messages: Array<{ entryId: string; text: string }> }> {
		return this.request({ type: "get_branch_messages" }, options);
	}

	handoff(customInstructions?: string, options: RpcRequestOptions = {}): Promise<{ savedPath?: string } | null> {
		return this.request(
			{ type: "handoff", ...(customInstructions ? { customInstructions } : {}) },
			{ timeoutMs: this.options.sessionTimeoutMs, ...options },
		);
	}

	compact(customInstructions?: string, options: RpcRequestOptions = {}): Promise<Record<string, unknown>> {
		return this.request(
			{ type: "compact", ...(customInstructions ? { customInstructions } : {}) },
			{ timeoutMs: 10 * 60_000, ...options },
		);
	}

	exportHtml(outputPath?: string, options: RpcRequestOptions = {}): Promise<{ path: string }> {
		return this.request({ type: "export_html", ...(outputPath ? { outputPath } : {}) }, options);
	}

	clearContext(options: RpcRequestOptions = {}): Promise<{ droppedCount: number }> {
		return this.request({ type: "clear_context" }, options);
	}

	setSessionName(name: string, options: RpcRequestOptions = {}): Promise<void> {
		return this.request({ type: "set_session_name", name }, options);
	}

	getLastAssistantText(options: RpcRequestOptions = {}): Promise<{ text: string | null }> {
		return this.request({ type: "get_last_assistant_text" }, options);
	}

	getSessionStats(options: RpcRequestOptions = {}): Promise<Record<string, unknown>> {
		return this.request({ type: "get_session_stats" }, options);
	}

	setAutoCompaction(enabled: boolean, options: RpcRequestOptions = {}): Promise<void> {
		return this.request({ type: "set_auto_compaction", enabled }, options);
	}

	setAutoRetry(enabled: boolean, options: RpcRequestOptions = {}): Promise<void> {
		return this.request({ type: "set_auto_retry", enabled }, options);
	}

	// ── goal mode ────────────────────────────────────────────────────────────

	goal(
		op: "get" | "create" | "resume" | "pause" | "drop",
		options: { objective?: string; tokenBudget?: number } = {},
		requestOptions: RpcRequestOptions = {},
	): Promise<OmpGoalResult> {
		return this.request(
			{
				type: "goal",
				op,
				...(options.objective !== undefined ? { objective: options.objective } : {}),
				...(options.tokenBudget !== undefined ? { token_budget: options.tokenBudget } : {}),
			},
			{ timeoutMs: 30_000, ...requestOptions },
		);
	}

	// ── side questions /btw ──────────────────────────────────────────────────

	btw(
		question: string,
		recordId?: string,
		inject?: boolean,
		options: RpcRequestOptions = {},
	): Promise<BtwHistoryRecord> {
		return this.request<{ record: BtwHistoryRecord }>(
			{
				type: "btw",
				question,
				...(recordId !== undefined ? { recordId } : {}),
				...(inject !== undefined ? { inject } : {}),
			},
			options,
		).then((result) => result.record);
	}

	btwCancel(recordId?: string, options: RpcRequestOptions = {}): Promise<boolean> {
		return this.request<{ cancelled: boolean }>(
			{ type: "btw_cancel", ...(recordId !== undefined ? { recordId } : {}) },
			options,
		).then((result) => result.cancelled === true);
	}

	getBtwHistory(options: RpcRequestOptions = {}): Promise<BtwHistoryRecord[]> {
		return this.request<{ records: BtwHistoryRecord[] }>({ type: "get_btw_history" }, options).then(
			(result) => (Array.isArray(result.records) ? result.records : []),
		);
	}

	// ── субагенты ────────────────────────────────────────────────────────────

	getSubagents(options: RpcRequestOptions = {}): Promise<{ subagents: RpcSubagentSnapshot[] }> {
		return this.request({ type: "get_subagents" }, options);
	}

	getSubagentMessages(
		target: { subagentId?: string; sessionFile?: string; fromByte?: number },
		options: RpcRequestOptions = {},
	): Promise<RpcSubagentMessagesResult> {
		return this.request(
			{
				type: "get_subagent_messages",
				...(target.subagentId !== undefined ? { subagentId: target.subagentId } : {}),
				...(target.sessionFile !== undefined ? { sessionFile: target.sessionFile } : {}),
				...(target.fromByte !== undefined ? { fromByte: target.fromByte } : {}),
			},
			options,
		);
	}

	cancelSubagent(subagentId: string, options: RpcRequestOptions = {}): Promise<{ cancelled: boolean }> {
		return this.request({ type: "cancel_subagent", subagentId }, options);
	}

	steerSubagent(subagentId: string, message: string, options: RpcRequestOptions = {}): Promise<void> {
		return this.request<void>({ type: "steer_subagent", subagentId, message }, options);
	}

	// ── сообщения и каталог ──────────────────────────────────────────────────

	getMessages(options: RpcRequestOptions = {}): Promise<{ messages: unknown[] }> {
		return this.request({ type: "get_messages" }, { timeoutMs: this.options.sessionTimeoutMs, ...options });
	}

	getMessagesPage(cursor?: string, limit?: number, options: RpcRequestOptions = {}): Promise<RpcMessagesPage> {
		return this.request(
			{ type: "get_messages_page", ...(cursor ? { cursor } : {}), ...(limit !== undefined ? { limit } : {}) },
			{ timeoutMs: this.options.sessionTimeoutMs, ...options },
		);
	}

	getAvailableCommands(options: RpcRequestOptions = {}): Promise<{ commands: SlashCommandInfo[] }> {
		return this.request({ type: "get_available_commands" }, options);
	}

	getTree(options: RpcRequestOptions = {}): Promise<SessionTreePayload> {
		return this.request({ type: "get_tree" }, options);
	}

	getEntries(since?: string, options: RpcRequestOptions = {}): Promise<{ entries: SessionEntry[]; leafId: string | null }> {
		return this.request({ type: "get_entries", ...(since ? { since } : {}) }, options);
	}

	/** Ответ на extension_ui_request. Не даёт обычного response-кадра. */
	respondUi(response: ExtensionUiResponse): void {
		this.transport.send(response as unknown as RpcCommand);
	}

	/** Включить `ui.askDialog` (RPC-команда `set_ask_dialog`). */
	setAskDialog(enabled: boolean): Promise<void> {
		return this.request({ type: "set_ask_dialog", enabled }, { timeoutMs: 5_000 }).then(() => undefined);
	}

	// ── внутреннее ───────────────────────────────────────────────────────────

	private nextId(prefix: string): string {
		this.counter += 1;
		return `${prefix}-${this.counter}`;
	}

	private handleFrame(frame: RpcFrame): void {
		if (frame.type === "ready") this.onReady(frame);
		if (frame.type === "notice") this.emitNotice(frame);
		if (frame.type === "extension_ui_request") {
			for (const listener of this.uiListeners) listener(frame);
		}
		// Глобальные ошибки omp (в т.ч. разрыв rpc_chunk) могут прийти без id.
		// Не ждём 60 секунд: сразу отклоняем ожидающие команды.
		if (frame.type === "error") {
			const message = typeof frame.message === "string" ? frame.message : "rpc error";
			const code = typeof frame.code === "string" ? frame.code : "rpc_error";
			this.rejectPending(typeof frame.command === "string" ? frame.command : undefined, message, code, frame);
			this.emitNotice({ ...frame, level: "error", message });
		}
		if (frame.type === "response" && typeof frame.id !== "string" && (frame.success === false || frame.error !== undefined)) {
			this.rejectPending(
				typeof frame.command === "string" ? frame.command : undefined,
				this.toError(frame).message,
				typeof frame.code === "string" ? frame.code : undefined,
				frame,
			);
		}
		if (frame.type === "response" && typeof frame.id === "string") {
			const pending = this.pending.get(frame.id);
			if (pending) {
				this.pending.delete(frame.id);
				if (pending.timer) clearTimeout(pending.timer);
				if (frame.success === false) pending.reject(this.toError(frame));
				else pending.resolve(frame);
			}
		}
		for (const listener of this.listeners) listener(frame);
	}

	private rejectPending(command: string | undefined, message: string, code?: string, payload?: unknown): void {
		for (const [id, pending] of [...this.pending.entries()]) {
			if (command && pending.command !== command) continue;
			this.pending.delete(id);
			if (pending.timer) clearTimeout(pending.timer);
			pending.reject(new RpcError(pending.command, message, code, payload));
		}
	}

	private onReady(frame: RpcFrame): void {
		this.readyPayload = frame;
		if (this.ready) return;
		this.ready = true;
		const supported = Array.isArray(frame.supportedProtocolVersions) ? frame.supportedProtocolVersions : [];
		if (this.options.negotiateV2 && !this.negotiated && supported.includes(2)) {
			this.negotiated = true;
			this.transport.send({ id: this.nextId("protocol"), type: "negotiate_protocol", protocolVersion: 2 });
		}
		for (const waiter of this.readyWaiters) waiter();
		this.readyWaiters.clear();
	}

	private emitNotice(frame: RpcFrame): void {
		const notice = {
			level: typeof frame.level === "string" ? frame.level : "info",
			message: typeof frame.message === "string" ? frame.message : "",
			source: typeof frame.source === "string" ? frame.source : undefined,
		};
		for (const listener of this.noticeListeners) listener(notice);
		this.options.onNotice?.(notice);
	}

	private toError(frame: RpcFrame): RpcErrorType {
		const command = typeof frame.command === "string" ? frame.command : "command";
		const raw = frame.error;
		let message = "unknown error";
		if (typeof raw === "string") message = raw;
		else if (raw && typeof raw === "object" && typeof (raw as { message?: unknown }).message === "string") {
			message = (raw as { message: string }).message;
		}
		return new RpcError(command, message, typeof frame.code === "string" ? frame.code : undefined, raw);
	}
}

/** Удобная фабрика. */
export function createRpcActions(transport: RpcTransport, options?: RpcActionsOptions): RpcActions {
	return new RpcActions(transport, options);
}
