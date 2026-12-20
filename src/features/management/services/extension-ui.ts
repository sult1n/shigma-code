/**
 * Нормализация `extension_ui_request` и построение `extension_ui_response`.
 * Диалект — docs/rpc.md (Extension UI Sub-Protocol).
 */
import type { AskOption, AskQuestion, ExtensionUiRequest, ExtensionUiResponse, RpcFrame } from "../types.ts";

const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor", "ask", "form"]);

function normalizeAskOptions(raw: unknown): AskOption[] {
	if (!Array.isArray(raw)) return [];
	const options: AskOption[] = [];
	for (const entry of raw) {
		if (typeof entry === "string") {
			if (entry.trim()) options.push({ label: entry });
			continue;
		}
		if (!entry || typeof entry !== "object") continue;
		const record = entry as Record<string, unknown>;
		const label = [record.label, record.value, record.title, record.text].find(
			(value): value is string => typeof value === "string" && value.length > 0,
		);
		if (!label) continue;
		const option: AskOption = { label };
		if (typeof record.description === "string") option.description = record.description;
		if (typeof record.preview === "string") option.preview = record.preview;
		if (typeof record.reason === "string") option.reason = record.reason;
		options.push(option);
	}
	return options;
}

/** Привести `questions[]` из RPC/extension к строгому виду. */
export function normalizeAskQuestions(raw: unknown): AskQuestion[] {
	if (!Array.isArray(raw)) return [];
	const questions: AskQuestion[] = [];
	raw.forEach((entry, index) => {
		if (!entry || typeof entry !== "object") return;
		const record = entry as Record<string, unknown>;
		const question = [record.question, record.title, record.prompt].find(
			(value): value is string => typeof value === "string" && value.trim().length > 0,
		);
		if (!question) return;
		const id =
			typeof record.id === "string" && record.id.length > 0
				? record.id
				: typeof record.name === "string" && record.name.length > 0
					? record.name
					: `q${index + 1}`;
		const options = normalizeAskOptions(record.options);
		const questionValue: AskQuestion = {
			id,
			question,
			options,
			multi: record.multi === true || record.multiSelect === true,
		};
		const header = [record.header, record.tab, record.group].find(
			(value): value is string => typeof value === "string" && value.trim().length > 0,
		);
		if (header) questionValue.header = header;
		const recommended = Number(record.recommended);
		if (Number.isInteger(recommended) && recommended >= 0 && recommended < options.length) {
			questionValue.recommended = recommended;
		}
		questions.push(questionValue);
	});
	return questions;
}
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
	if (typeof frame.approval === "boolean") request.approval = frame.approval;
	if (typeof frame.planFilePath === "string") request.planFilePath = frame.planFilePath;
	const questions = normalizeAskQuestions(frame.questions);
	if (questions.length > 0) request.questions = questions;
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
	| { kind: "data"; data: Record<string, string | number | string[] | boolean> };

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

/** Поддерживается ли метод диалогом в нижней шторке. */
export function isSheetDialog(method: string): boolean {
	return method === "select" || method === "confirm" || method === "input" || method === "editor" || method === "ask" || method === "form";
}
