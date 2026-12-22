/** Контракт бэкенда: события внутрь UI, промпты и прерывания наружу. */
import type { BackendEvent, PromptImage } from "../state/types.ts";

export interface Backend {
	readonly name: string;
	start(): void;
	onEvent(listener: (event: BackendEvent) => void): () => void;
	/** Запрос пользователя. */
	sendPrompt(text: string, images?: readonly PromptImage[]): void;
	/** В очередь: omp доставит промпт модели сразу после текущего хода. */
	queuePrompt(text: string, images?: readonly PromptImage[]): void;
	/** Steer: вклинить сообщение в текущий ход (после ближайшего tool call). */
	steerPrompt?(text: string, images?: readonly PromptImage[]): void;
	/** Отправить slash-команду как prompt и дождаться локального ответа omp. */
	runPrompt?(text: string): Promise<Record<string, unknown>>;
	/** Включить/выключить plan mode (реализация зависит от бэкенда). */
	setPlanMode?(enabled: boolean): Promise<void>;
	/** Включить/выключить vibe mode (через extension в RPC-режиме). */
	setVibeMode?(enabled: boolean): Promise<void>;
	/** Включить/выключить precise mode (prompt-only extension в RPC-режиме). */
	setPreciseMode?(enabled: boolean): Promise<void>;
	/** Запустить guided-goal интервью через расширение `/guided-goal`. */
	startGuidedGoal?(initial: string): Promise<void>;
	/** Продолжить/перегенерировать прерванный ответ без дублирования промпта. */
	resume?(): Promise<void>;
	/** Прерывание текущей генерации. */
	abort(): void;
	/** Прямой шелл `!` / `!!`. */
	shell?(command: string, options: { excludeFromContext: boolean }): void;
	/** Прервать запущенный shell. */
	abortShell?(): void;
	/** Транспорт для RpcActions (модалки управления). */
	readonly transport?: { send(command: Record<string, unknown>): void; subscribe(listener: (frame: Record<string, unknown>) => void): () => void };
	/** Вернуть неотправленную очередь в инпут. */
	restoreQueue?(): Promise<{ steering: string[]; followUp: string[] } | undefined>;
	/** Откат к прошлому промпту. */
	rewind?(entryId: string): Promise<string | undefined>;
	/** Ответ на extension_ui_request. */
	respondUi?(requestId: string, value: unknown): void;
	/** Диагностика для телеметрии/crash-dump. */
	debugStats?(): Record<string, unknown>;
	dispose(): void;
}
