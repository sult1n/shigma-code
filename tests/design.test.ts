import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startPty, sleep, type PtySession } from "./harness/pty.ts";
import { encodeSessionCwd } from "../src/features/management/services/session-store.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

function agentFixture(): string {
	const root = mkdtempSync(join(tmpdir(), "shigma-agent-"));
	const bucket = join(root, "sessions", encodeSessionCwd(CWD));
	mkdirSync(bucket, { recursive: true });
	const prompt =
		"Refactor the authentication flow and add tests for token refresh across every provider and document the migration steps for existing users.";
	writeFileSync(
		join(bucket, "s1.jsonl"),
		[
			JSON.stringify({ type: "session", id: "sess-demo-1", cwd: CWD, timestamp: "2026-12-02T10:00:00.000Z" }),
			JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: prompt }] } }),
			JSON.stringify({ type: "message", message: { role: "assistant", model: "demo/demo-model", content: [{ type: "text", text: "Inspecting auth." }] } }),
			"",
		].join("\n"),
	);
	writeFileSync(
		join(root, "mcp.json"),
		JSON.stringify({
			mcpServers: {
				alpha: { command: ["npx", "alpha-mcp"], enabled: true },
				beta: { url: "https://beta.example/mcp", enabled: false },
			},
		}),
	);
	return root;
}

async function boot(cols: number, rows: number, agentRoot: string): Promise<PtySession> {
	const app = startPty({ cols, rows, cwd: CWD, delayScale: 0.1, extraEnv: { PI_CODING_AGENT_DIR: agentRoot } });
	await app.waitForText("MCP:", 20_000);
	return app;
}

function hasCorner(lines: readonly string[]): boolean {
	// `└ shigma code` — футер, а `┌┬┐` — сетка markdown-таблицы, не меню.
	return lines.some(
		(line) => /[┌┐└┘]/.test(line) && !line.includes("└ shigma code") && !/[┬┴┼]/.test(line),
	);
}

function bottomInfo(lines: readonly string[]): { first: string; second: string } {
	return { first: lines[lines.length - 2] ?? "", second: lines[lines.length - 1] ?? "" };
}

test("design 120x36: /models — borderless bottom sheet + split preview", { timeout: 90_000 }, async () => {
	const agentRoot = agentFixture();
	const app = await boot(120, 36, agentRoot);
	try {
		await app.type("/model");
		await app.key("enter");
		const screen = await app.waitFor((lines) => lines.some((line) => line.includes("Models")) && lines.some((line) => line.includes("Source")));
		assert.ok(!hasCorner(screen), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("Endpoint")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("Thinking")), screen.join("\n"));
		assert.ok(
			screen.some((line) => line.includes("What is claudex") || line.includes("claudex launches") || line.includes("shigma code")),
			"лента видна над шторкой",
		);
		const info = bottomInfo(screen);
		assert.ok(info.first.includes("deepseek/"), info.first);
		assert.ok(info.second.includes("MCP:"), info.second);
	} finally {
		await app.close();
		rmSync(agentRoot, { recursive: true, force: true });
	}
});

test("design 80x24: /models — narrow auto-collapses to one column", { timeout: 90_000 }, async () => {
	const agentRoot = agentFixture();
	const app = await boot(80, 24, agentRoot);
	try {
		await app.type("/model");
		await app.key("enter");
		const screen = await app.waitFor((lines) => lines.some((line) => line.includes("Models")));
		assert.ok(!hasCorner(screen), screen.join("\n"));
		assert.ok(!screen.some((line) => line.includes("Source")), "правая колонка скрыта");
		assert.ok(!screen.some((line) => line.includes("Endpoint")), "правая колонка скрыта");
		const info = bottomInfo(screen);
		assert.ok(info.first.includes("deepseek/"), info.first);
		assert.ok(info.second.includes("MCP:"), info.second);
	} finally {
		await app.close();
		rmSync(agentRoot, { recursive: true, force: true });
	}
});

test("design 120x36: /resume — borderless split preview with full prompt", { timeout: 90_000 }, async () => {
	const agentRoot = agentFixture();
	const app = await boot(120, 36, agentRoot);
	try {
		await app.type("/resume");
		await app.key("enter");
		const screen = await app.waitFor((lines) => lines.some((line) => line.includes("Sessions")) && lines.some((line) => line.includes("Directory")));
		assert.ok(!hasCorner(screen), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("Model")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("Messages")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("document the migration steps")), "полный промпт с переносом");
		const info = bottomInfo(screen);
		assert.ok(info.first.includes("deepseek/"), info.first);
		assert.ok(info.second.includes("MCP:"), info.second);
	} finally {
		await app.close();
		rmSync(agentRoot, { recursive: true, force: true });
	}
});

test("design 120x36: /thinking — compact one column, no empty preview pane", { timeout: 90_000 }, async () => {
	const agentRoot = agentFixture();
	const app = await boot(120, 36, agentRoot);
	try {
		await app.type("/thinking");
		await app.key("enter");
		const screen = await app.waitFor((lines) => lines.some((line) => line.includes("Thinking")) && lines.some((line) => line.includes("xhigh")));
		assert.ok(!hasCorner(screen), screen.join("\n"));
		assert.ok(!screen.some((line) => line.includes("Source")), "у /thinking нет правой панели");
		assert.ok(!screen.some((line) => line.includes("Endpoint")), "у /thinking нет правой панели");
		const info = bottomInfo(screen);
		assert.ok(info.first.includes("deepseek/"), info.first);
		assert.ok(info.second.includes("MCP:"), info.second);
	} finally {
		await app.close();
		rmSync(agentRoot, { recursive: true, force: true });
	}
});

test("design: autocomplete is borderless", { timeout: 60_000 }, async () => {
	const agentRoot = agentFixture();
	const app = await boot(120, 36, agentRoot);
	try {
		await app.type("/");
		const screen = await app.waitForText("Tab complete · Enter run · Esc hide");
		assert.ok(!hasCorner(screen), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("Tab complete · Enter run · Esc hide")), screen.join("\n"));
	} finally {
		await app.close();
		rmSync(agentRoot, { recursive: true, force: true });
	}
});

test("design 120x36: /theme — compact one column", { timeout: 60_000 }, async () => {
	const agentRoot = agentFixture();
	const app = await boot(120, 36, agentRoot);
	try {
		await app.type("/theme");
		await app.key("enter");
		const screen = await app.waitFor((lines) => lines.some((line) => line.includes("Themes")) && lines.some((line) => line.includes("Catppuccin")));
		assert.ok(!hasCorner(screen), screen.join("\n"));
		assert.ok(!screen.some((line) => line.includes("Source")), "у /theme нет правой панели");
	} finally {
		await app.close();
		rmSync(agentRoot, { recursive: true, force: true });
	}
});

await sleep(0);
