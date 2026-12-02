/**
 * Нормализация `extension_ui_request` и построение `extension_ui_response`.
 * Диалект — docs/rpc.md (Extension UI Sub-Protocol).
 */
import type { ExtensionUiRequest, ExtensionUiResponse, RpcFrame } from "../types.ts";

const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor", "ask", "form"]);
const PRESENTATION_METHODS = new Set(["notify", "setStatus", "setWidget", "setTitle", "set_editor_text", "open_url"]);

export function normalizeUiRequest(frame: RpcFrame): ExtensionUiRequest | null {
	if (frame.type !== "extension_ui_request") return null;
	const id = typeof frame.id === "string" ? frame.id : undefined;
	const method = typeof frame.method === "string" ? frame.method : typeof frame.kind === "string" ? frame.kind : "";
	if (!id || !method) return null;
	const title =
		typeof frame.title === "string"
			? frame.title
			: typeof frame.message === "string"
				? frame.message
				: method;
	const request: ExtensionUiRequest = {
		...frame,
		id,
		method,
		title,
	};
	if (typeof frame.message === "string") request.message = frame.message;
	if (Array.isArray(frame.options)) request.options = frame.options.map((option) => String(option));
	if (Array.isArray(frame.optionDetails)) {
		request.optionDetails = frame.optionDetails.map((detail) => {
			if (detail && typeof detail === "object" && typeof (detail as { description?: unknown }).description === "string") {
				return { description: (detail as { description: string }).description };
			}
			return {};
		});
	}
	if (typeof frame.initialIndex === "number") request.initialIndex = frame.initialIndex;
	if (frame.selectionMarker === "radio" || frame.selectionMarker === "checkbox") request.selectionMarker = frame.selectionMarker;
	if (Array.isArray(frame.checkedIndices)) {
		request.checkedIndices = frame.checkedIndices.filter((value): value is number => typeof value === "number");
	}
	if (typeof frame.markableCount === "number") request.markableCount = frame.markableCount;
	if (typeof frame.timeout === "number") request.timeout = frame.timeout;
	if (typeof frame.secret === "boolean") request.secret = frame.secret;
	if (typeof frame.level === "string") request.level = frame.level;
	if (typeof frame.url === "string") request.url = frame.url;
	if (typeof frame.targetId === "string") request.targetId = frame.targetId;
	if (typeof frame.html === "string") request.html = frame.html;
	if (Array.isArray(frame.questions)) request.questions = frame.questions;
	return request;
}

export function isDialogRequest(request: ExtensionUiRequest): boolean {
	return DIALOG_METHODS.has(request.method);
}

export function isPresentationRequest(request: ExtensionUiRequest): boolean {
	return PRESENTATION_METHODS.has(request.method);
}

export type UiDialogResult =
	| { kind: "value"; value: string }
	| { kind: "confirmed"; confirmed: boolean }
	| { kind: "cancelled"; timedOut?: boolean }
	| { kind: "answers"; answers: Array<{ id: string; selectedOptions: string[]; customInput?: string }> }
	| { kind: "data"; data: Record<string, string | number | string[]> };

/** Построить ответ на запрос. Для presentation-методов ответа нет — `null`. */
export function buildUiResponse(request: ExtensionUiRequest, result: UiDialogResult): ExtensionUiResponse | null {
	if (!isDialogRequest(request)) return null;
	switch (result.kind) {
		case "value":
			return { type: "extension_ui_response", id: request.id, value: result.value };
		case "confirmed":
			return { type: "extension_ui_response", id: request.id, confirmed: result.confirmed };
		case "cancelled":
			return { type: "extension_ui_response", id: request.id, cancelled: true, ...(result.timedOut ? { timedOut: true } : {}) };
		case "answers":
			return { type: "extension_ui_response", id: request.id, answers: result.answers };
		case "data":
			return { type: "extension_ui_response", id: request.id, data: result.data };
	}
}

/** Что показать в статусе/нотификации для presentation-запроса. */
export function presentationText(request: ExtensionUiRequest): string {
	switch (request.method) {
		case "notify":
			return request.message || request.title;
		case "setStatus":
			return typeof request.status === "string" ? request.status : request.title;
		case "setTitle":
			return request.title;
		case "set_editor_text":
			return "extension: text inserted into input";
		case "open_url":
			return request.url ?? request.title;
		case "setWidget": {
			const candidates = [request.text, request.widget, request.content, request.message];
			const value = candidates.find((item): item is string => typeof item === "string" && item.trim().length > 0);
			return value ?? "";
		}
		default:
			return request.title;
	}
}

/**
 * `ask`/`form` по RPC требуют полноценного рендера формы. Модуль управления не
 * рисует HTML; по контракту такой запрос нужно отменить, иначе omp повиснет.
 */
export function mustCancelUnsupported(request: ExtensionUiRequest): boolean {
	return request.method === "form" || request.method === "ask";
}
