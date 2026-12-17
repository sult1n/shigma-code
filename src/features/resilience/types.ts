/**
 * Общие типы модуля resilience. Никаких импортов из App: только структурные
 * контракты, чтобы подключаться к текущей ленте одним шагом.
 */

/** Токены темы структурно совместимы с `ThemeColors` из src/themes/builtin.ts. */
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

export const DEFAULT_THEME: ThemeTokens = {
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

/** Одна отрисованная строка транскрипта. */
export type TranscriptLine = {
	text: string;
	/** false — строка не участвует в выделении (например, декоративная). */
	selectable?: boolean;
	/** Первые N колонок невыделяемы (номера строк/гуттер). */
	gutter?: number;
	/** true — строка является продолжением предыдущей после мягкого переноса. */
	softWrap?: boolean;
	/** Пробелы исходной строки, выпавшие на границе мягкого переноса. */
	softWrapSeparator?: string;
	blockId?: string;
	kind?: string;
	meta?: Record<string, unknown>;
};

/** Структурный минимум блока ленты (совместим с Block из src/state/types.ts). */
export type SearchableBlock = {
	kind: string;
	id: string;
	text?: string;
	output?: string;
	name?: string;
	args?: unknown;
	details?: unknown;
	status?: string;
	expanded?: boolean;
	level?: string;
	label?: string;
	detail?: string;
	tone?: string;
};

export type LogLevel = "stderr" | "error" | "warn" | "info" | "log";

export type LogEntry = {
	/** Unix ms. */
	at: number;
	level: LogLevel;
	text: string;
};

/** Минимальный контракт RPC-транспорта для watchdog. */
export type RpcFrame = {
	type: string;
	id?: string;
	command?: string;
	success?: boolean;
	error?: unknown;
	code?: string;
	data?: unknown;
	[key: string]: unknown;
};

export type RpcTransport = {
	send(command: { id?: string; type: string; [key: string]: unknown }): void;
	subscribe(listener: (frame: RpcFrame) => void): () => void;
};

export type RpcWorker = {
	transport: RpcTransport;
	sessionFile?: string;
	whenReady?: Promise<void>;
	stop(): Promise<void>;
};
