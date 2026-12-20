import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

function tokenValues(screen: readonly string[]): { header?: string; bottom?: string } {
	const headerLine = screen.findLast((line) => /Thinking(?: · [\d.]+s)? · [^ ]+ tokens ·/.test(line));
	const bottomLine = screen.find((line) => /Thinking\.\.\. .*↑ .* tokens · shift\+esc to cancel/.test(line));
	const header = headerLine?.match(/Thinking(?: · [\d.]+s)? · ([^ ]+) tokens ·/)?.[1];
	const bottom = bottomLine?.match(/↑ (.*) tokens · shift\+esc to cancel/)?.[1];
	return { header, bottom };
}

test("PTY token sync: Thinking header и Gen Bar считают одинаково на мелких дельтах и новом блоке", { timeout: 30_000 }, async () => {
	const app = startPty({
		cols: 120,
		rows: 36,
		cwd: CWD,
		delayScale: 1,
		extraEnv: { SHIGMA_MOCK_TOKEN_SYNC: "1" },
	});
	try {
		await app.waitForText("MCP:", 15_000);
		await app.type("sync");
		await app.key("enter");

		const first = await app.waitFor((lines) => {
			const values = tokenValues(lines);
			return values.header === "30" && values.bottom === "30";
		}, 10_000);
		const firstValues = tokenValues(first);
		assert.deepEqual(firstValues, { header: "30", bottom: "30" }, first.join("\n"));
		assert.ok(first.some((line) => /Thinking(?: · [\d.]+s)? · 30 tokens/.test(line)), first.join("\n"));

		const second = await app.waitFor((lines) => {
			const values = tokenValues(lines);
			return (
				values.header === "15" &&
				values.bottom === "15" &&
				lines.some((line) => /Thinking(?: · [\d.]+s)? · 30 tokens/.test(line)) &&
				lines.some((line) => /Thinking(?: · [\d.]+s)? · 15 tokens/.test(line))
			);
		}, 10_000);
		assert.deepEqual(tokenValues(second), { header: "15", bottom: "15" }, second.join("\n"));
	} finally {
		await app.close();
	}
});
