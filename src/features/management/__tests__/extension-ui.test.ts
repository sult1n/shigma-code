import assert from "node:assert/strict";
import test from "node:test";
import {
	buildUiResponse,
	isSheetDialog,
	normalizeUiRequest,
	presentationText,
	isDialogRequest,
	isPresentationRequest,
} from "../services/extension-ui.ts";

test("extension UI: нормализация select/confirm/input/editor", () => {
	const select = normalizeUiRequest({
		type: "extension_ui_request",
		id: "u1",
		method: "select",
		title: "Pick",
		message: "Which?",
		options: ["a", "b"],
		optionDetails: [{ description: "first" }, {}],
		initialIndex: 1,
		selectionMarker: "checkbox",
		checkedIndices: [0, "bad"],
		markableCount: 1,
		timeout: 5000,
	});
	assert.equal(select?.title, "Pick");
	assert.deepEqual(select?.options, ["a", "b"]);
	assert.deepEqual(select?.optionDetails, [{ description: "first" }, {}]);
	assert.deepEqual(select?.checkedIndices, [0]);
	assert.equal(select?.selectionMarker, "checkbox");
	assert.equal(select?.timeout, 5000);

	const input = normalizeUiRequest({ type: "extension_ui_request", id: "u2", method: "input", title: "Name", placeholder: "x", secret: true });
	assert.equal(input?.secret, true);
	assert.equal(input?.placeholder, "x");
	assert.equal(normalizeUiRequest({ type: "response", command: "x" }), null);
});

test("extension UI: ответы на каждый метод", () => {
	const base = { id: "u1", method: "select", title: "t" };
	assert.deepEqual(buildUiResponse({ ...base }, { kind: "value", value: "a" }), {
		type: "extension_ui_response",
		id: "u1",
		value: "a",
	});
	assert.deepEqual(buildUiResponse({ ...base, method: "confirm" }, { kind: "confirmed", confirmed: false }), {
		type: "extension_ui_response",
		id: "u1",
		confirmed: false,
	});
	assert.deepEqual(buildUiResponse({ ...base }, { kind: "cancelled", timedOut: true }), {
		type: "extension_ui_response",
		id: "u1",
		cancelled: true,
		timedOut: true,
	});
	assert.deepEqual(buildUiResponse({ ...base, method: "ask" }, { kind: "cancelled" }), {
		type: "extension_ui_response",
		id: "u1",
		cancelled: true,
	});
	assert.equal(buildUiResponse({ ...base, method: "notify" }, { kind: "value", value: "x" }), null);
});

test("extension UI: presentation и поддержка form/ask", () => {
	assert.equal(isDialogRequest({ id: "1", method: "select", title: "" }), true);
	assert.equal(isPresentationRequest({ id: "1", method: "notify", title: "" }), true);
	assert.equal(isSheetDialog("form"), true);
	assert.equal(isSheetDialog("ask"), true);
	assert.equal(isSheetDialog("select"), true);
	assert.equal(presentationText({ id: "1", method: "notify", title: "t", message: "hello" }), "hello");
	assert.equal(presentationText({ id: "1", method: "open_url", title: "t", url: "https://x" }), "https://x");
	assert.equal(presentationText({ id: "1", method: "setWidget", title: "" }), "");
	assert.equal(presentationText({ id: "1", method: "setWidget", title: "", text: "Build passed" }), "Build passed");
});

test("extension UI: ask questions normalizes options and answers", () => {
	const request = normalizeUiRequest({
		type: "extension_ui_request",
		id: "ask-1",
		method: "ask",
		questions: [
			{
				id: "auth",
				question: "Which auth?",
				header: "Auth",
				recommended: 1,
				options: ["Cookie", { label: "Bearer", description: "Header token", preview: "Authorization: Bearer" }],
			},
			{ question: "Free text", multiSelect: true, options: [] },
		],
	});
	assert.equal(request?.method, "ask");
	assert.deepEqual(request?.questions, [
		{
			id: "auth",
			question: "Which auth?",
			header: "Auth",
			multi: false,
			recommended: 1,
			options: [
				{ label: "Cookie" },
				{ label: "Bearer", description: "Header token", preview: "Authorization: Bearer" },
			],
		},
		{ id: "q2", question: "Free text", multi: true, options: [] },
	]);
	assert.deepEqual(
		buildUiResponse(request!, {
			kind: "answers",
			answers: [
				{ id: "auth", selectedOptions: ["Bearer"] },
				{ id: "q2", selectedOptions: [], customInput: "custom" },
			],
		}),
		{
			type: "extension_ui_response",
			id: "ask-1",
			answers: [
				{ id: "auth", selectedOptions: ["Bearer"] },
				{ id: "q2", selectedOptions: [], customInput: "custom" },
			],
		},
	);
	assert.deepEqual(buildUiResponse(request!, { kind: "data", data: { db: "Postgres", checks: ["a", "b"], ok: true } }), {
		type: "extension_ui_response",
		id: "ask-1",
		data: { db: "Postgres", checks: ["a", "b"], ok: true },
	});
});
