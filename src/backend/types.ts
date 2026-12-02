/** Контракт бэкенда: события внутрь UI, промпты и прерывания наружу. */
import type { BackendEvent } from "../state/types.ts";

export type UiRequest =
	| { kind: "select"; title: string; options: string[]; resolve: (value: string | undefined) => void }
	| { kind: "confirm"; title: string; resolve: (value: boolean) => void }
	| { kind: "input"; title: string; resolve: (value: string | undefined) => void };

export interface Backend {
	readonly name: string;
	start(): void;
	onEvent(listener: (event: BackendEvent) => void): () => void;
	/** Запрос пользователя. */
	sendPrompt(text: string): void;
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
	dispose(): void;
}
