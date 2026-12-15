import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startPty, type PtySession } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type ClientResponse = {
	type: string;
	id: string;
	answers?: Array<{ id: string; selectedOptions: string[]; customInput?: string }>;
	data?: Record<string, unknown>;
	value?: string;
	confirmed?: boolean;
	cancelled?: boolean;
};

async function waitForResponse(log: string, timeoutMs = 15_000): Promise<ClientResponse> {
	const started = Date.now();
	for (;;) {
		if (existsSync(log)) {
			const lines = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
			if (lines.length > 0) return JSON.parse(lines[lines.length - 1]!) as ClientResponse;
		}
		if (Date.now() - started > timeoutMs) throw new Error(`no response in ${log}`);
		await sleep(50);
	}
}

async function withAsk(
	mode: string,
	cols: number,
	rows: number,
	body: (app: PtySession, log: string) => Promise<void>,
): Promise<void> {
	const dir = mkdtempSync(join(tmpdir(), `shigma-ask-${mode}-`));
	const log = join(dir, "response.jsonl");
	const app = startPty({
		cols,
		rows,
		cwd: CWD,
		delayScale: 0.1,
		extraEnv: { SHIGMA_MOCK_ASK: mode, SHIGMA_MOCK_ASK_LOG: log },
	});
	try {
		await body(app, log);
	} finally {
		await app.close();
		rmSync(dir, { recursive: true, force: true });
	}
}

test("ask 120x36: borderless single-select, split preview, stable height, answer", { timeout: 90_000 }, async () => {
	await withAsk("single", 120, 36, async (app, log) => {
		await app.waitForText("Esc skip", 20_000);
		await sleep(200);
		const screen = await app.lines();
		const text = screen.join("\n");
		assert.ok(text.includes("Which auth strategy"), text);
		assert.ok(text.includes("Recommended"), text);
		assert.ok(text.includes("Set-Cookie"), text);
		const sheetStart = screen.findIndex((line) => line.includes("Ask  choose one"));
		const sheetEnd = screen.findIndex((line, index) => index > sheetStart && line.includes("↑/↓ move"));
		const sheetText = screen.slice(sheetStart, sheetEnd + 1).join("\n");
		assert.ok(!/[┌┐└┘]/.test(sheetText), `sheet must be borderless:\n${sheetText}`);

		const top = screen.findIndex((line) => line.includes("Which auth strategy"));
		await app.key("down");
		await sleep(150);
		const after = await app.lines();
		assert.equal(after.findIndex((line) => line.includes("Which auth strategy")), top);

		await app.key("2");
		const response = await waitForResponse(log);
		assert.deepEqual(response.answers, [{ id: "auth", selectedOptions: ["Bearer API Token in Header"] }]);
		// Ответ ушёл; компактная строка `Asked ...` проверяется unit-тестом ленты.
	});
});

test("ask 80x24: preview hidden, inline description, both info lines visible", { timeout: 90_000 }, async () => {
	await withAsk("single", 80, 24, async (app, log) => {
		await app.waitForText("Esc skip", 20_000);
		await sleep(200);
		const screen = await app.lines();
		const text = screen.join("\n");
		assert.ok(text.includes("Which auth strategy"), text);
		assert.ok(!text.includes("★ Recommended"), text);
		assert.ok(!text.includes("Set-Cookie"), text);
		assert.ok(text.includes("15m access JWT"), text);
		assert.ok(text.includes("deepseek/"), text);
		assert.ok(text.includes("ctrl+o"), text);

		await app.key("escape");
		const response = await waitForResponse(log);
		assert.equal(response.cancelled, true);
		const after = await app.waitForText("MCP:", 5_000);
		assert.ok(after.some((line) => line.includes("ctrl+o")), after.join("\n"));
	});
});

test("ask multi-select: Space toggles and Enter submits the set", { timeout: 90_000 }, async () => {
	await withAsk("multi", 120, 36, async (app, log) => {
		const screen = await app.waitForText("Esc skip", 20_000);
		assert.ok(screen.some((line) => line.includes("[✓] Typecheck")), screen.join("\n"));
		await app.key("space");
		await app.key("down");
		await app.key("space");
		await app.key("enter");
		const response = await waitForResponse(log);
		assert.deepEqual(response.answers, [{ id: "checks", selectedOptions: ["Unit tests (node --test)"] }]);
	});
});

test("ask multi-question: tabs, review, back to edit and submit", { timeout: 90_000 }, async () => {
	await withAsk("flow", 120, 36, async (app, log) => {
		const screen = await app.waitForText("Esc skip", 20_000);
		const text = screen.join("\n");
		assert.ok(text.includes("1. Storage"), text);
		assert.ok(text.includes("2. Scope"), text);
		assert.ok(text.includes("Submit"), text);

		await app.key("enter");
		await app.waitFor((lines) => lines.some((line) => line.includes("Which menus")));
		await app.key("down");
		await app.key("space");
		await app.key("enter");
		await app.waitForText("Review answers & submit", 5_000);

		await app.key("left");
		const back = await app.waitForText("Which menus", 5_000);
		assert.ok(back.some((line) => line.includes("Which menus")), back.join("\n"));
		await app.key("right");
		await app.waitForText("Review answers & submit", 5_000);
		await app.key("enter");

		const response = await waitForResponse(log);
		assert.equal(response.answers?.length, 2);
		assert.equal(response.answers?.[0]?.id, "storage");
		assert.deepEqual(response.answers?.[1]?.selectedOptions, ["/models & /resume", "/mcp & /logs"]);
		// Ответ ушёл; компактная строка `Asked 2 questions` проверяется unit-тестом ленты.
	});
});

test("ask form: HTML radio group renders and answers with control data", { timeout: 90_000 }, async () => {
	await withAsk("form", 120, 36, async (app, log) => {
		const screen = await app.waitForText("Which database", 20_000);
		assert.ok(screen.some((line) => line.includes("Postgres")), screen.join("\n"));
		await app.key("2");
		const response = await waitForResponse(log);
		assert.deepEqual(response.data, { db: "Postgres" });
	});
});

test("ask form: Other-текст уходит в data, а не теряется", { timeout: 90_000 }, async () => {
	await withAsk("tool", 120, 36, async (app, log) => {
		await app.waitForText("Which database", 20_000);
		await sleep(150);
		// Postgres отмечен по умолчанию; SQLite → Other.
		await app.key("down");
		await app.key("down");
		await app.key("enter");
		await app.waitForText("Type custom answer", 5_000);
		await app.type("ыыыы");
		await app.key("enter");
		const response = await waitForResponse(log);
		assert.deepEqual(response.data, { db: "ыыыы" });
	});
});

test("ask Other: custom input is sent as customInput and Esc returns to list", { timeout: 90_000 }, async () => {
	await withAsk("single", 120, 36, async (app, log) => {
		await app.waitForText("Esc skip", 20_000);
		await app.key("down");
		await app.key("down");
		await app.key("down");
		await app.key("enter");
		await app.waitForText("Type custom answer", 5_000);
		await app.type("Draft");
		await app.key("escape");
		await app.waitForText("Which auth strategy", 5_000);
		await app.key("enter");
		await app.waitForText("Type custom answer", 5_000);
		await app.type("CustomAuth");
		await app.key("enter");
		const response = await waitForResponse(log);
		assert.deepEqual(response.answers, [{ id: "auth", selectedOptions: [], customInput: "CustomAuth" }]);
	});
});

test("extension select/confirm/input/editor open in the sheet and answer", { timeout: 120_000 }, async () => {
	await withAsk("select", 120, 36, async (app, log) => {
		const screen = await app.waitForText("Pick environment", 20_000);
		assert.ok(screen.some((line) => line.includes("pre-production")), screen.join("\n"));
		await sleep(150);
		await app.key("down");
		await app.key("enter");
		const response = await waitForResponse(log);
		assert.equal(response.value, "staging");
	});
	await withAsk("confirm", 120, 36, async (app, log) => {
		await app.waitForText("Start the deployment?", 20_000);
		await sleep(150);
		await app.key("y");
		const response = await waitForResponse(log);
		assert.equal(response.confirmed, true);
	});
	await withAsk("input", 120, 36, async (app, log) => {
		await app.waitForText("Service name", 20_000);
		await sleep(150);
		await app.type("api");
		await app.key("enter");
		const response = await waitForResponse(log);
		assert.equal(response.value, "api");
	});
	await withAsk("editor", 120, 36, async (app, log) => {
		await app.waitForText("Release notes", 20_000);
		await sleep(150);
		await app.key("escape");
		const response = await waitForResponse(log);
		assert.equal(response.cancelled, true);
	});
});

test("ask note: n opens the note row and shows it in preview", { timeout: 90_000 }, async () => {
	await withAsk("single", 120, 36, async (app, log) => {
		await app.waitForText("Esc skip", 20_000);
		await app.key("n");
		await app.waitForText("Optional clarification", 5_000);
		await app.type("rotate weekly");
		await app.key("enter");
		await sleep(150);
		const screen = await app.lines();
		assert.ok(screen.some((line) => line.includes("Note: rotate weekly")), screen.join("\n"));
		await app.key("1");
		const response = await waitForResponse(log);
		assert.deepEqual(response.answers, [{ id: "auth", selectedOptions: ["HttpOnly Cookie + Short JWT"] }]);
	});
});
