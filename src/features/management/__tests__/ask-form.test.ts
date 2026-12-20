import assert from "node:assert/strict";
import test from "node:test";
import {
	buildFormData,
	firstFormQuestion,
	parseAskForm,
	type AskFormQuestion,
} from "../services/ask-form.ts";

function parsed(html: string): AskFormQuestion[] {
	const result = parseAskForm(html);
	assert.equal(result.ok, true, result.ok ? undefined : result.reason);
	return result.ok ? result.questions : [];
}

test("ask form: fieldset radio group with checked option", () => {
	const questions = parsed(`
		<form>
			<fieldset>
				<legend>Which database should the new service use?</legend>
				<label><input type="radio" name="db" value="postgres" checked> Postgres — relational</label>
				<label><input type="radio" name="db" value="sqlite"> SQLite - embedded</label>
				<label><input type="radio" name="db" value="mongodb"> MongoDB</label>
			</fieldset>
		</form>
	`);

	assert.equal(questions.length, 1);
	const [question] = questions;
	assert.equal(question?.id, "db");
	assert.equal(question?.question, "Which database should the new service use?");
	assert.equal(question?.kind, "select");
	assert.equal(question?.multi, false);
	assert.equal(question?.other, true);
	assert.equal(question?.recommended, 0);
	assert.deepEqual(question?.options, [
		{
			label: "postgres",
			displayLabel: "Postgres",
			description: "relational",
			value: "postgres",
			recommended: true,
		},
		{ label: "sqlite", displayLabel: "SQLite", description: "embedded", value: "sqlite" },
		{ label: "mongodb", displayLabel: "MongoDB", value: "mongodb" },
	]);
});

test("ask form: checkbox group becomes one multi-select question", () => {
	const questions = parsed(`
		<form>
			<fieldset>
				<legend>Which auth flows should ship in v1?</legend>
				<label><input type="checkbox" name="auth" value="password" checked> Email + password</label>
				<label><input type="checkbox" name="auth" value="oauth" checked> OAuth (Google, GitHub)</label>
				<label><input type="checkbox" name="auth" value="magic"> Magic links</label>
			</fieldset>
		</form>
	`);

	assert.equal(questions.length, 1);
	const [question] = questions;
	assert.equal(question?.id, "auth");
	assert.equal(question?.multi, true);
	assert.equal(question?.other, true);
	assert.equal(question?.kind, "select");
	assert.equal(question?.recommended, undefined);
	assert.deepEqual(
		question?.options.map((option) => [option.value, option.displayLabel, option.recommended]),
		[
			["password", "Email + password", true],
			["oauth", "OAuth (Google, GitHub)", true],
			["magic", "Magic links", undefined],
		],
	);
});

test("ask form: select and multiple select", () => {
	const questions = parsed(`
		<form>
			<label>Environment
				<select name="env">
					<option value="prod" selected>Production</option>
					<option value="dev">Development</option>
				</select>
			</label>
			<select name="regions" multiple>
				<option value="eu" selected>Europe</option>
				<option value="us">United States</option>
			</select>
		</form>
	`);

	assert.equal(questions.length, 2);
	const [single, multi] = questions;
	assert.equal(single?.id, "env");
	assert.equal(single?.question, "Environment");
	assert.equal(single?.multi, false);
	assert.equal(single?.other, false);
	assert.equal(single?.recommended, 0);
	assert.deepEqual(single?.options, [
		{ label: "prod", displayLabel: "Production", value: "prod", recommended: true },
		{ label: "dev", displayLabel: "Development", value: "dev" },
	]);

	assert.equal(multi?.id, "regions");
	assert.equal(multi?.multi, true);
	assert.equal(multi?.other, false);
	assert.equal(multi?.recommended, 0);
	assert.deepEqual(
		multi?.options.map((option) => option.value),
		["eu", "us"],
	);
});

test("ask form: text and textarea controls", () => {
	const questions = parsed(`
		<form>
			<label for="email">Email address</label>
			<input id="email" type="email" name="email" placeholder="you@example.com" value="ada@example.com">
			<textarea name="notes" placeholder="Anything else?">Hello &amp; welcome</textarea>
		</form>
	`);

	assert.equal(questions.length, 2);
	const [email, notes] = questions;
	assert.deepEqual(email, {
		id: "email",
		question: "Email address",
		multi: false,
		options: [],
		other: false,
		kind: "text",
		placeholder: "you@example.com",
		initial: "ada@example.com",
		inputType: "email",
	});
	assert.deepEqual(notes, {
		id: "notes",
		question: "Anything else?",
		multi: false,
		options: [],
		other: false,
		kind: "textarea",
		placeholder: "Anything else?",
		initial: "Hello & welcome",
	});
});

test("ask form: booldeck cards become yes/no questions", () => {
	const questions = parsed(`
		<form>
			<booldeck yes="Fix" no="Ignore">
				<card name="crash"><p>The app crashes on startup.</p></card>
				<card name="slow" yes="Optimize" no="Leave it"><p>The list feels slow.</p></card>
			</booldeck>
		</form>
	`);

	assert.equal(questions.length, 2);
	assert.deepEqual(questions[0], {
		id: "crash",
		question: "The app crashes on startup.",
		multi: false,
		options: [
			{ label: "Fix", value: "true" },
			{ label: "Ignore", value: "false" },
		],
		other: false,
		kind: "booldeck",
		booldeck: true,
	});
	assert.deepEqual(questions[1]?.options.map((option) => option.label), ["Optimize", "Leave it"]);
});

test("ask form: controls outside a fieldset are grouped by name", () => {
	const questions = parsed(`
		<form>
			<label><input type="radio" name="color" value="red"> Red</label>
			<label><input type="radio" name="color" value="blue"> Blue</label>
			<label><input type="checkbox" name="tags" value="a"> A</label>
			<label><input type="checkbox" name="tags" value="b"> B</label>
			<input type="text" name="name" placeholder="Your name">
		</form>
	`);

	assert.equal(questions.length, 3);
	const [color, tags, name] = questions;
	assert.equal(color?.id, "color");
	assert.equal(color?.multi, false);
	assert.deepEqual(color?.options.map((option) => option.value), ["red", "blue"]);
	assert.equal(tags?.id, "tags");
	assert.equal(tags?.multi, true);
	assert.deepEqual(tags?.options.map((option) => option.value), ["a", "b"]);
	assert.equal(name?.id, "name");
	assert.equal(name?.kind, "text");
	assert.equal(name?.question, "Your name");
});

test("ask form: descriptions from small, description span and br", () => {
	const questions = parsed(`
		<form>
			<fieldset>
				<legend>Pick a database</legend>
				<label><input type="radio" name="db" value="mysql">MySQL<small>popular</small></label>
				<label><input type="radio" name="db" value="pg">PostgreSQL<span class="description">advanced</span></label>
				<label><input type="radio" name="db" value="lite">SQLite<br>embedded</label>
			</fieldset>
		</form>
	`);

	const [question] = questions;
	assert.deepEqual(
		question?.options.map((option) => [option.displayLabel, option.description]),
		[
			["MySQL", "popular"],
			["PostgreSQL", "advanced"],
			["SQLite", "embedded"],
		],
	);
});

test("ask form: entities are decoded in visible text and values", () => {
	const questions = parsed(`
		<form>
			<fieldset>
				<legend>Tom &amp; Jerry &lt;3</legend>
				<label><input type="radio" name="pick" value="a&amp;b" checked> Fish &amp; Chips &#39;n&#39; &#x27;quotes&#x27; &nbsp; now</label>
			</fieldset>
		</form>
	`);

	const [question] = questions;
	assert.equal(question?.question, "Tom & Jerry <3");
	assert.equal(question?.options[0]?.value, "a&b");
	assert.equal(question?.options[0]?.displayLabel, "Fish & Chips 'n' 'quotes' now");
});

test("ask form: hidden, submit and button controls do not count as questions", () => {
	const result = parseAskForm(`
		<form>
			<input type="hidden" name="token" value="x">
			<input type="submit" value="Send">
			<button type="button">Cancel</button>
			<div>Nothing to answer here.</div>
		</form>
	`);

	assert.equal(result.ok, false);
	if (!result.ok) assert.match(result.reason, /named controls/i);
});

test("buildFormData: single, multi, text, booldeck and empty controls", () => {
	const questions: AskFormQuestion[] = [
		{ id: "db", question: "", multi: false, other: false, options: [{ label: "postgres", value: "postgres" }], kind: "select" },
		{
			id: "auth",
			question: "",
			multi: true,
			other: false,
			options: [
				{ label: "password", value: "password" },
				{ label: "oauth", value: "oauth" },
			],
			kind: "select",
		},
		{ id: "name", question: "", multi: false, other: false, options: [], kind: "text" },
		{ id: "notes", question: "", multi: false, other: false, options: [], kind: "textarea" },
		{
			id: "crash",
			question: "",
			multi: false,
			other: false,
			options: [
				{ label: "Fix", value: "true" },
				{ label: "Ignore", value: "false" },
			],
			kind: "booldeck",
			booldeck: true,
		},
		{
			id: "slow",
			question: "",
			multi: false,
			other: false,
			options: [
				{ label: "Optimize", value: "true" },
				{ label: "Leave it", value: "false" },
			],
			kind: "booldeck",
			booldeck: true,
		},
		{ id: "unanswered", question: "", multi: false, other: false, options: [{ label: "x", value: "x" }], kind: "select" },
	];

	const data = buildFormData(
		questions,
		new Map([
			["db", ["postgres"]],
			["auth", ["password", "oauth"]],
			["crash", ["true"]],
			["slow", ["false"]],
			["unanswered", []],
		]),
		new Map([
			["name", "Ada"],
			["notes", "   "],
		]),
	);

	assert.deepEqual(data, {
		db: "postgres",
		auth: ["password", "oauth"],
		name: "Ada",
		crash: true,
		slow: false,
	});
});

test("buildFormData: Other accepted only when question.other", () => {
	const questions: AskFormQuestion[] = [
		{ id: "db", question: "", multi: false, other: false, options: [{ label: "postgres", value: "postgres" }], kind: "select" },
		{
			id: "auth",
			question: "",
			multi: true,
			other: true,
			options: [
				{ label: "password", value: "password" },
				{ label: "oauth", value: "oauth" },
			],
			kind: "select",
		},
		{
			id: "radio",
			question: "",
			multi: false,
			other: true,
			options: [{ label: "A", value: "a" }],
			kind: "select",
		},
	];
	const data = buildFormData(
		questions,
		new Map([
			["db", ["postgres"]],
			["auth", ["password"]],
			["radio", ["a"]],
		]),
		new Map([
			["db", "custom db"],
			["auth", "custom auth"],
			["radio", "custom radio"],
		]),
	);
	assert.deepEqual(data, {
		db: "postgres",
		auth: ["password", "custom auth"],
		radio: "custom radio",
	});
});

test("buildFormData: custom text is ignored when other is false", () => {
	const questions: AskFormQuestion[] = [
		{ id: "status", question: "", multi: false, other: false, options: [{ label: "ok", value: "ok" }], kind: "select" },
		{ id: "choice", question: "", multi: false, other: false, options: [{ label: "a", value: "a" }], kind: "select" },
	];
	const data = buildFormData(
		questions,
		new Map([
			["status", ["ok"]],
			["choice", []],
		]),
		new Map([
			["status", "ignored"],
			["choice", "ignored"],
		]),
	);
	assert.deepEqual(data, { status: "ok" });
});

test("ask form: lone checkbox submits scalar value or is omitted", () => {
	const questions = parsed(`
		<form>
			<label><input type="checkbox" name="x" value="yes" checked> Enable feature</label>
		</form>
	`);
	const [question] = questions;
	assert.equal(question?.multi, true);
	assert.equal(question?.options.length, 1);
	assert.equal(question?.other, false);
	assert.equal(question?.options[0]?.recommended, true);
	assert.deepEqual(buildFormData(questions, new Map([["x", ["yes"]]]), new Map()), { x: "yes" });
	assert.deepEqual(buildFormData(questions, new Map([["x", []]]), new Map()), {});

	const noValue = parsed(`<form><input type="checkbox" name="flag" checked></form>`);
	assert.deepEqual(buildFormData(noValue, new Map([["flag", ["on"]]]), new Map()), { flag: "on" });
});

test("ask form: checkbox group with disabled option still submits an array", () => {
	const questions = parsed(`
		<form>
			<label><input type="checkbox" name="auth" value="password" checked> Email</label>
			<label><input type="checkbox" name="auth" value="oauth" disabled checked> OAuth (disabled)</label>
		</form>
	`);
	const [question] = questions;
	assert.equal(question?.options.length, 2);
	assert.deepEqual(question?.options.map((option) => [option.value, option.disabled, option.recommended]), [
		["password", undefined, true],
		["oauth", true, undefined],
	]);
	assert.equal(question?.other, true);
	assert.deepEqual(buildFormData(questions, new Map([["auth", ["password"]]]), new Map()), {
		auth: ["password"],
	});
});

test("ask form: existing Other option and singleton groups disallow Other", () => {
	const questions = parsed(`
		<form>
			<label><input type="radio" name="one" value="a"> A</label>
			<label><input type="radio" name="one" value="b"> B</label>
			<label><input type="radio" name="status" value="ok"> OK</label>
			<label><input type="radio" name="status" value="fail"> Fail</label>
			<label><input type="radio" name="status" value="other"> Other...</label>
			<label><input type="checkbox" name="solo" value="only"> Only</label>
		</form>
	`);
	assert.equal(questions.find((question) => question.id === "one")?.other, true);
	assert.equal(questions.find((question) => question.id === "status")?.other, false);
	assert.equal(questions.find((question) => question.id === "solo")?.other, false);
});

test("ask form: select defaults to first enabled option and skips disabled", () => {
	const questions = parsed(`
		<form>
			<select name="env">
				<option value="prod" disabled>Production</option>
				<option value="dev">Development</option>
				<option value="test">Test</option>
			</select>
			<select name="locked">
				<option value="a" disabled selected>A</option>
				<option value="b">B</option>
			</select>
		</form>
	`);
	const [question, locked] = questions;
	assert.equal(question?.other, false);
	assert.equal(question?.recommended, 1);
	assert.deepEqual(question?.options.map((option) => [option.value, option.disabled, option.recommended]), [
		["prod", true, undefined],
		["dev", undefined, true],
		["test", undefined, undefined],
	]);
	assert.equal(locked?.recommended, undefined);
	assert.deepEqual(locked?.options.map((option) => [option.value, option.disabled, option.recommended]), [
		["a", true, undefined],
		["b", undefined, undefined],
	]);
});

test("ask form: last checked enabled radio wins, all checked checkboxes preselected", () => {
	const questions = parsed(`
		<form>
			<label><input type="radio" name="mode" value="a" checked> A</label>
			<label><input type="radio" name="mode" value="b" checked> B</label>
			<label><input type="radio" name="mode" value="c" disabled checked> C</label>
			<label><input type="checkbox" name="tags" value="x" checked> X</label>
			<label><input type="checkbox" name="tags" value="y" checked> Y</label>
			<label><input type="checkbox" name="tags" value="z" disabled checked> Z</label>
		</form>
	`);
	const [mode, tags] = questions;
	assert.equal(mode?.recommended, 1);
	assert.deepEqual(mode?.options.map((option) => option.recommended), [undefined, true, undefined]);
	assert.deepEqual(tags?.options.map((option) => option.recommended), [true, true, undefined]);
});

test("ask form: number input type produces a finite number", () => {
	const questions = parsed(`
		<form>
			<input type="number" name="count" placeholder="How many?">
			<input type="range" name="ratio">
		</form>
	`);
	assert.equal(questions[0]?.inputType, "number");
	assert.equal(questions[1]?.inputType, "range");
	assert.deepEqual(
		buildFormData(questions, new Map(), new Map([["count", "42"], ["ratio", "0.5"]])),
		{ count: 42, ratio: 0.5 },
	);
	assert.deepEqual(
		buildFormData(questions, new Map(), new Map([["count", "abc"], ["ratio", "  "]])),
		{ count: "abc" },
	);
});

test("firstFormQuestion: returns the first question or undefined", () => {
	const html = `
		<form>
			<fieldset>
				<legend>First question</legend>
				<label><input type="radio" name="a" value="1" checked> One</label>
			</fieldset>
			<fieldset>
				<legend>Second question</legend>
				<label><input type="radio" name="b" value="2"> Two</label>
			</fieldset>
		</form>
	`;
	assert.equal(firstFormQuestion(html), "First question");
	assert.equal(firstFormQuestion("<form><input type=\"submit\"></form>"), undefined);
});
