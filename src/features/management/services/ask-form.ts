/**
 * Parsing and serialization for the HTML forms emitted by omp's `ask` tool
 * (`extension_ui_request` with `method: "form"`).
 *
 * The parser intentionally supports only the small, well-behaved HTML subset
 * that the `ask` tool and model-authored forms use: fieldsets, radio/checkbox
 * groups, selects, text controls and `<booldeck>` cards.
 */

export type AskFormOption = {
	label: string;
	displayLabel?: string;
	description?: string;
	value: string;
	recommended?: boolean;
	disabled?: boolean;
};

export type AskFormQuestion = {
	id: string;
	question: string;
	header?: string;
	multi: boolean;
	options: AskFormOption[];
	/** Whether omp accepts a free-text "Other" answer for this field. */
	other: boolean;
	recommended?: number;
	kind: "select" | "text" | "textarea" | "booldeck";
	placeholder?: string;
	initial?: string;
	inputType?: string;
	booldeck?: boolean;
};

export type ParsedAskForm =
	| { ok: true; questions: AskFormQuestion[] }
	| { ok: false; reason: string };

type HtmlElement = {
	kind: "element";
	tag: string;
	attrs: Map<string, string>;
	children: HtmlNode[];
	parent: HtmlElement | null;
};

type HtmlText = {
	kind: "text";
	text: string;
	parent: HtmlElement | null;
};

type HtmlNode = HtmlElement | HtmlText;

type GroupContext = {
	key: string;
	question: string;
};

type LabelParts = {
	displayLabel?: string;
	description?: string;
};

const VOID_TAGS = new Set([
	"area",
	"base",
	"br",
	"col",
	"embed",
	"hr",
	"img",
	"input",
	"link",
	"meta",
	"param",
	"source",
	"track",
	"wbr",
]);

const SKIP_TAGS = new Set(["script", "style", "template", "head", "title", "noscript", "iframe"]);
const CONTROL_TAGS = new Set(["input", "select", "textarea"]);
const TEXT_INPUT_TYPES = new Set(["text", "email", "url", "number", "range", "search", "tel", "password"]);
const IGNORED_INPUT_TYPES = new Set(["hidden", "submit", "button", "reset", "file", "image"]);
const RAW_TEXT_TAGS = new Set(["script", "style", "textarea"]);

const NAMED_ENTITIES: Record<string, string> = {
	amp: "&",
	apos: "'",
	gt: ">",
	lt: "<",
	nbsp: "\u00a0",
	quot: '"',
};

type Token =
	| { type: "open"; name: string; attrs: Map<string, string>; selfClosing: boolean }
	| { type: "close"; name: string }
	| { type: "text"; text: string };

function decodeEntities(value: string): string {
	return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, entity: string) => {
		if (entity.startsWith("#")) {
			const hex = entity[1]?.toLowerCase() === "x";
			const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
			if (Number.isFinite(code)) {
				try {
					return String.fromCodePoint(code);
				} catch {
					return match;
				}
			}
			return match;
		}
		return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
	});
}

function findTagEnd(html: string, start: number): number {
	let quote = "";
	for (let index = start; index < html.length; index++) {
		const char = html[index];
		if (quote) {
			if (char === quote) quote = "";
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			continue;
		}
		if (char === ">") return index;
	}
	return -1;
}

function parseAttributes(source: string): Map<string, string> {
	const attrs = new Map<string, string>();
	let index = 0;
	while (index < source.length) {
		while (index < source.length && /\s/.test(source[index] ?? "")) index++;
		if (index >= source.length || source[index] === "/") break;
		const nameStart = index;
		while (index < source.length && !/[\s=/>]/.test(source[index] ?? "")) index++;
		if (nameStart === index) {
			index++;
			continue;
		}
		const name = source.slice(nameStart, index).toLowerCase();
		while (index < source.length && /\s/.test(source[index] ?? "")) index++;
		let value = "";
		if (source[index] === "=") {
			index++;
			while (index < source.length && /\s/.test(source[index] ?? "")) index++;
			const quote = source[index];
			if (quote === '"' || quote === "'") {
				index++;
				const valueStart = index;
				while (index < source.length && source[index] !== quote) index++;
				value = source.slice(valueStart, index);
				if (source[index] === quote) index++;
			} else {
				const valueStart = index;
				while (index < source.length && !/[\s>]/.test(source[index] ?? "")) index++;
				value = source.slice(valueStart, index);
			}
		}
		attrs.set(name, decodeEntities(value));
	}
	return attrs;
}

function tokenize(html: string): Token[] {
	const tokens: Token[] = [];
	let index = 0;
	while (index < html.length) {
		const lt = html.indexOf("<", index);
		if (lt === -1) {
			if (index < html.length) tokens.push({ type: "text", text: decodeEntities(html.slice(index)) });
			break;
		}
		if (lt > index) tokens.push({ type: "text", text: decodeEntities(html.slice(index, lt)) });
		index = lt;

		if (html.startsWith("<!--", index)) {
			const end = html.indexOf("-->", index + 4);
			index = end === -1 ? html.length : end + 3;
			continue;
		}
		if (html.startsWith("<![CDATA[", index)) {
			const end = html.indexOf("]]>", index + 9);
			if (end === -1) break;
			tokens.push({ type: "text", text: html.slice(index + 9, end) });
			index = end + 3;
			continue;
		}
		if (html.startsWith("<!", index) || html.startsWith("<?", index)) {
			const end = html.indexOf(">", index + 2);
			index = end === -1 ? html.length : end + 1;
			continue;
		}
		if (html.startsWith("</", index)) {
			const end = html.indexOf(">", index + 2);
			if (end === -1) break;
			const name = html.slice(index + 2, end).trim().split(/\s+/)[0]?.toLowerCase();
			if (name) tokens.push({ type: "close", name });
			index = end + 1;
			continue;
		}
		if (!/[a-z!/?]/i.test(html[index + 1] ?? "")) {
			tokens.push({ type: "text", text: "<" });
			index++;
			continue;
		}

		const end = findTagEnd(html, index + 1);
		if (end === -1) {
			tokens.push({ type: "text", text: decodeEntities(html.slice(index)) });
			break;
		}
		const raw = html.slice(index + 1, end);
		const selfClosing = /\/\s*$/.test(raw);
		const body = selfClosing ? raw.replace(/\/\s*$/, "") : raw;
		const match = body.match(/^[^\s/>]+/);
		if (!match) {
			index = end + 1;
			continue;
		}
		const name = match[0].toLowerCase();
		const attrs = parseAttributes(body.slice(match[0].length));
		tokens.push({ type: "open", name, attrs, selfClosing });
		index = end + 1;

		if (!selfClosing && RAW_TEXT_TAGS.has(name)) {
			const close = new RegExp(`</${name}\\s*>`, "gi");
			close.lastIndex = index;
			const closing = close.exec(html);
			const textEnd = closing ? closing.index : html.length;
			if (textEnd > index) tokens.push({ type: "text", text: decodeEntities(html.slice(index, textEnd)) });
			if (closing) {
				tokens.push({ type: "close", name });
				index = closing.index + closing[0].length;
			} else {
				index = html.length;
			}
		}
	}
	return tokens;
}

function parseHtml(html: string): HtmlElement {
	const root: HtmlElement = { kind: "element", tag: "#root", attrs: new Map(), children: [], parent: null };
	const stack: HtmlElement[] = [root];
	for (const token of tokenize(html)) {
		if (token.type === "text") {
			const parent = stack[stack.length - 1];
			if (parent && token.text.length > 0) parent.children.push({ kind: "text", text: token.text, parent });
			continue;
		}
		if (token.type === "open") {
			const parent = stack[stack.length - 1];
			if (!parent) continue;
			const node: HtmlElement = {
				kind: "element",
				tag: token.name,
				attrs: token.attrs,
				children: [],
				parent,
			};
			parent.children.push(node);
			if (!token.selfClosing && !VOID_TAGS.has(token.name)) stack.push(node);
			continue;
		}
		for (let index = stack.length - 1; index > 0; index--) {
			if (stack[index]?.tag === token.name) {
				stack.length = index;
				break;
			}
		}
	}
	return root;
}

function elementChildren(node: HtmlElement): HtmlElement[] {
	return node.children.filter((child): child is HtmlElement => child.kind === "element");
}

function descendants(node: HtmlElement, tag: string): HtmlElement[] {
	const result: HtmlElement[] = [];
	for (const child of elementChildren(node)) {
		if (child.tag === tag) result.push(child);
		result.push(...descendants(child, tag));
	}
	return result;
}

function textOf(node: HtmlNode, skipControls = false): string {
	if (node.kind === "text") return node.text;
	if (SKIP_TAGS.has(node.tag)) return "";
	let result = "";
	for (const child of node.children) {
		if (child.kind === "element") {
			if (SKIP_TAGS.has(child.tag)) continue;
			if (skipControls && CONTROL_TAGS.has(child.tag)) continue;
			if (child.tag === "br") {
				result += " ";
				continue;
			}
			result += textOf(child, skipControls);
			continue;
		}
		result += child.text;
	}
	return result;
}

function normalizeText(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

function humanizeName(name: string): string {
	return normalizeText(name.replace(/[_-]+/g, " "));
}

function isDescriptionNode(node: HtmlElement): boolean {
	const className = node.attrs.get("class") ?? "";
	return /(?:^|\s)description(?:\s|$)/.test(className);
}

function splitDescription(value: string): { display: string; description?: string } {
	const match = value.match(/^(.*?)\s+(?:—|–|-)\s+(.+)$/);
	if (!match) return { display: value };
	return {
		display: (match[1] ?? "").trim(),
		description: match[2]?.trim(),
	};
}

function labelParts(label: HtmlElement, control: HtmlElement): LabelParts {
	const display: string[] = [];
	const description: string[] = [];
	let afterBreak = false;

	const walk = (node: HtmlNode): void => {
		if (node.kind === "text") {
			const target = afterBreak || description.length > 0 ? description : display;
			target.push(node.text);
			return;
		}
		if (node === control || CONTROL_TAGS.has(node.tag) || SKIP_TAGS.has(node.tag)) return;
		if (node.tag === "br") {
			afterBreak = true;
			return;
		}
		if (node.tag === "small" || isDescriptionNode(node)) {
			description.push(textOf(node, true));
			afterBreak = true;
			return;
		}
		for (const child of node.children) walk(child);
	};

	for (const child of label.children) walk(child);

	let displayText = normalizeText(display.join(" "));
	let descriptionText = normalizeText(description.join(" "));
	if (!descriptionText && displayText) {
		const split = splitDescription(displayText);
		displayText = split.display;
		descriptionText = split.description ?? "";
	}

	const result: LabelParts = {};
	if (displayText) result.displayLabel = displayText;
	if (descriptionText) result.description = descriptionText;
	return result;
}

function closest(node: HtmlElement, tag: string): HtmlElement | null {
	let current = node.parent;
	while (current) {
		if (current.tag === tag) return current;
		current = current.parent;
	}
	return null;
}

function labelForMap(root: HtmlElement): Map<string, HtmlElement> {
	const result = new Map<string, HtmlElement>();
	const visit = (node: HtmlElement): void => {
		for (const child of elementChildren(node)) {
			if (child.tag === "label") {
				const id = child.attrs.get("for");
				if (id && !result.has(id)) result.set(id, child);
			}
			visit(child);
		}
	};
	visit(root);
	return result;
}

function resolveControlLabel(control: HtmlElement, labelFor: ReadonlyMap<string, HtmlElement>): string {
	const id = control.attrs.get("id");
	const label = closest(control, "label") ?? (id ? labelFor.get(id) : undefined);
	if (label) {
		const text = normalizeText(textOf(label, true));
		if (text) return text;
	}
	const aria = control.attrs.get("aria-label") ?? control.attrs.get("title");
	if (aria) return normalizeText(aria);
	return "";
}

function optionLabelParts(control: HtmlElement, labelFor: ReadonlyMap<string, HtmlElement>): LabelParts {
	const id = control.attrs.get("id");
	const label = closest(control, "label") ?? (id ? labelFor.get(id) : undefined);
	if (!label) return {};
	return labelParts(label, control);
}

/** Parse an omp `ask` form into the questions used by the TUI ask sheet. */
export function parseAskForm(html: string): ParsedAskForm {
	const root = parseHtml(html);
	const labels = labelForMap(root);
	const questions: AskFormQuestion[] = [];
	const byKey = new Map<string, AskFormQuestion>();
	const choiceGroups = new Set<AskFormQuestion>();
	let fieldsetIndex = 0;

	const addTextControl = (control: HtmlElement, context: GroupContext): void => {
		const name = (control.attrs.get("name") ?? "").trim();
		if (!name) return;
		const key = `${context.key}:text:${name}`;
		let question = byKey.get(key);
		if (!question) {
			const textarea = control.tag === "textarea";
			const inputType = textarea
				? ""
				: (control.attrs.get("type") ?? "text").toLowerCase();
			const initial = textarea
				? textOf(control).replace(/^\r?\n/, "")
				: control.attrs.get("value") ?? "";
			const placeholder = normalizeText(control.attrs.get("placeholder") ?? "");
			question = {
				id: name,
				question: context.question || resolveControlLabel(control, labels) || placeholder || humanizeName(name),
				multi: false,
				options: [],
				other: false,
				kind: textarea ? "textarea" : "text",
			};
			if (inputType) question.inputType = inputType;
			if (placeholder) question.placeholder = placeholder;
			if (initial) question.initial = initial;
			byKey.set(key, question);
			questions.push(question);
			return;
		}
		if (question.initial === undefined) {
			const initial = control.tag === "textarea"
				? textOf(control).replace(/^\r?\n/, "")
				: control.attrs.get("value") ?? "";
			if (initial) question.initial = initial;
		}
		if (question.placeholder === undefined) {
			const placeholder = normalizeText(control.attrs.get("placeholder") ?? "");
			if (placeholder) question.placeholder = placeholder;
		}
	};

	const addChoiceOption = (control: HtmlElement, context: GroupContext, checkbox: boolean): void => {
		const name = (control.attrs.get("name") ?? "").trim();
		if (!name) return;
		const key = `${context.key}:choice:${checkbox ? "checkbox" : "radio"}:${name}`;
		let question = byKey.get(key);
		if (!question) {
			question = {
				id: name,
				question: context.question || humanizeName(name),
				multi: checkbox,
				options: [],
				other: false,
				kind: "select",
			};
			byKey.set(key, question);
			questions.push(question);
			choiceGroups.add(question);
		}
		const value = control.attrs.get("value") ?? "on";
		const parts = optionLabelParts(control, labels);
		const disabled = control.attrs.has("disabled");
		const option: AskFormOption = { label: value, value };
		if (parts.displayLabel) option.displayLabel = parts.displayLabel;
		if (parts.description) option.description = parts.description;
		if (disabled) option.disabled = true;
		const checked = control.attrs.has("checked") && !disabled;
		const index = question.options.length;
		if (checked) {
			if (question.multi) {
				option.recommended = true;
			} else {
				if (question.recommended !== undefined) {
					const previous = question.options[question.recommended];
					if (previous) delete previous.recommended;
				}
				option.recommended = true;
				question.recommended = index;
			}
		}
		question.options.push(option);
	};

	const addSelect = (control: HtmlElement, context: GroupContext): void => {
		const name = (control.attrs.get("name") ?? "").trim();
		if (!name) return;
		const key = `${context.key}:select:${name}`;
		let question = byKey.get(key);
		if (!question) {
			question = {
				id: name,
				question: context.question || resolveControlLabel(control, labels) || humanizeName(name),
				multi: control.attrs.has("multiple"),
				options: [],
				other: false,
				kind: "select",
			};
			byKey.set(key, question);
			questions.push(question);
		}
		const optionNodes = descendants(control, "option").filter((optionNode) => {
			const text = normalizeText(textOf(optionNode));
			return (optionNode.attrs.get("value") ?? text) !== "";
		});
		const hasSelectedAttr = optionNodes.some((optionNode) => optionNode.attrs.has("selected"));
		for (const optionNode of optionNodes) {
			const text = normalizeText(textOf(optionNode));
			const value = optionNode.attrs.get("value") ?? text;
			const split = splitDescription(text);
			const disabled = optionNode.attrs.has("disabled");
			const option: AskFormOption = { label: value, value };
			const displayLabel = split.display || text;
			if (displayLabel) option.displayLabel = displayLabel;
			if (split.description) option.description = split.description;
			if (disabled) option.disabled = true;
			const selected = optionNode.attrs.has("selected") && !disabled;
			const index = question.options.length;
			if (selected) {
				if (question.multi) {
					option.recommended = true;
					if (question.recommended === undefined) question.recommended = index;
				} else {
					if (question.recommended !== undefined) {
						const previous = question.options[question.recommended];
						if (previous) delete previous.recommended;
					}
					option.recommended = true;
					question.recommended = index;
				}
			}
			question.options.push(option);
		}
		if (!question.multi && !hasSelectedAttr && question.recommended === undefined) {
			const first = question.options.findIndex((option) => !option.disabled);
			if (first >= 0) {
				const option = question.options[first];
				if (option) option.recommended = true;
				question.recommended = first;
			}
		}
	};

	const addBooldeck = (deck: HtmlElement): void => {
		const defaultYes = normalizeText(deck.attrs.get("yes") ?? "") || "Yes";
		const defaultNo = normalizeText(deck.attrs.get("no") ?? "") || "No";
		for (const card of descendants(deck, "card")) {
			const name = normalizeText(card.attrs.get("name") ?? "");
			if (!name) continue;
			const yes = normalizeText(card.attrs.get("yes") ?? "") || defaultYes;
			const no = normalizeText(card.attrs.get("no") ?? "") || defaultNo;
			questions.push({
				id: name,
				question: normalizeText(textOf(card, true)) || humanizeName(name),
				multi: false,
				options: [
					{ label: yes, value: "true" },
					{ label: no, value: "false" },
				],
				other: false,
				kind: "booldeck",
				booldeck: true,
			});
		}
	};

	const processControl = (control: HtmlElement, context: GroupContext): void => {
		if (control.tag === "select") {
			addSelect(control, context);
			return;
		}
		if (control.tag === "textarea") {
			addTextControl(control, context);
			return;
		}
		const type = (control.attrs.get("type") ?? "text").toLowerCase();
		if (IGNORED_INPUT_TYPES.has(type)) return;
		if (type === "radio" || type === "checkbox") {
			addChoiceOption(control, context, type === "checkbox");
			return;
		}
		if (TEXT_INPUT_TYPES.has(type)) addTextControl(control, context);
	};

	const processFieldset = (fieldset: HtmlElement): void => {
		const legend = elementChildren(fieldset).find((child) => child.tag === "legend");
		const context: GroupContext = {
			key: `fieldset:${fieldsetIndex++}`,
			question: legend ? normalizeText(textOf(legend, true)) : "",
		};
		for (const child of elementChildren(fieldset)) {
			if (child === legend) continue;
			processNode(child, context);
		}
	};

	function processNode(node: HtmlElement, context: GroupContext): void {
		if (SKIP_TAGS.has(node.tag)) return;
		if (node.tag === "fieldset") {
			processFieldset(node);
			return;
		}
		if (node.tag === "booldeck") {
			addBooldeck(node);
			return;
		}
		if (CONTROL_TAGS.has(node.tag)) {
			processControl(node, context);
			return;
		}
		for (const child of elementChildren(node)) processNode(child, context);
	}

	const flatContext: GroupContext = { key: "flat", question: "" };
	for (const child of elementChildren(root)) processNode(child, flatContext);

	for (const question of choiceGroups) {
		question.other =
			question.options.length >= 2 &&
			!question.options.some((option) => /^\s*other\b/i.test(option.displayLabel ?? option.label));
	}
	if (questions.length === 0) {
		return { ok: false, reason: "No named controls found in the ask form." };
	}
	return { ok: true, questions };
}

function selectedValue(question: AskFormQuestion, raw: string): string | undefined {
	const enabled = question.options.filter((candidate) => !candidate.disabled);
	const option =
		enabled.find((candidate) => candidate.value === raw) ??
		enabled.find((candidate) => candidate.label === raw) ??
		enabled.find((candidate) => candidate.displayLabel === raw);
	if (option) return option.value;
	const disabled = question.options.find(
		(candidate) =>
			candidate.disabled &&
			(candidate.value === raw || candidate.label === raw || candidate.displayLabel === raw),
	);
	if (disabled) return undefined;
	return raw;
}

function putValue(
	data: Record<string, string | number | string[] | boolean>,
	id: string,
	value: string | number | string[] | boolean,
): void {
	const existing = data[id];
	if (existing === undefined) {
		data[id] = value;
		return;
	}
	if (Array.isArray(existing)) {
		if (Array.isArray(value)) {
			for (const item of value) {
				if (!existing.includes(item)) existing.push(item);
			}
			return;
		}
		if (typeof value === "string" && !existing.includes(value)) existing.push(value);
		return;
	}
	if (Array.isArray(value)) {
		data[id] = existing === value[0] ? [...value] : [String(existing), ...value.filter((item) => item !== String(existing))];
		return;
	}
	data[id] = value;
}

/**
 * Build the `data` object returned to omp for a parsed `ask` form.
 *
 * `selectedByQuestion` holds option `value`s; `customByQuestion` holds free
 * text. Empty/unanswered controls are omitted, and duplicate control names are
 * merged (checkbox groups append, scalar controls keep the last answer).
 */
export function buildFormData(
	questions: readonly AskFormQuestion[],
	selectedByQuestion: ReadonlyMap<string, readonly string[]>,
	customByQuestion: ReadonlyMap<string, string>,
): Record<string, string | number | string[] | boolean> {
	const data: Record<string, string | number | string[] | boolean> = {};
	for (const question of questions) {
		const id = question.id;
		if (!id) continue;
		const selected = selectedByQuestion.get(id) ?? [];

		if (question.kind === "text" || question.kind === "textarea") {
			const custom = customByQuestion.get(id);
			if (custom === undefined || custom.trim() === "") continue;
			let value: string | number = custom;
			if (
				(question.inputType === "number" || question.inputType === "range") &&
				custom.trim() !== ""
			) {
				const number = Number(custom);
				if (Number.isFinite(number)) value = number;
			}
			putValue(data, id, value);
			continue;
		}

		if (question.kind === "booldeck") {
			const raw = selected[0];
			if (raw === undefined) continue;
			const option =
				question.options.find((candidate) => candidate.value === raw) ??
				question.options.find((candidate) => candidate.label === raw);
			const value = option?.value ?? raw;
			putValue(data, id, value === "true" ? true : value === "false" ? false : Boolean(value));
			continue;
		}

		const custom = question.other ? customByQuestion.get(id)?.trim() ?? "" : "";
		if (question.multi && question.options.length > 1) {
			const values: string[] = [];
			for (const raw of selected) {
				if (raw === "") continue;
				const value = selectedValue(question, raw);
				if (value !== undefined && value !== "") values.push(value);
			}
			if (custom) values.push(custom);
			const unique = [...new Set(values)];
			if (unique.length === 0) continue;
			putValue(data, id, unique);
			continue;
		}

		const raw = selected[0];
		const chosen = raw === undefined || raw === "" ? undefined : selectedValue(question, raw);
		// «Other» заменяет одиночный выбор, как choiceValue() в omp, но только когда field.other.
		const value = custom || chosen || "";
		if (!value) continue;
		putValue(data, id, value);
	}
	return data;
}

/** Return the first form question as a single line, for tool-call summaries. */
export function firstFormQuestion(html: string): string | undefined {
	const parsed = parseAskForm(html);
	if (!parsed.ok) return undefined;
	const question = parsed.questions[0]?.question;
	if (!question) return undefined;
	return normalizeText(question);
}
