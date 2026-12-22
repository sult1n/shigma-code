import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

test("PTY tool display: default variant 2 показывает auto-tail 3 строки и сворачивает после tool_result", { timeout: 60_000 }, async () => {
	const app = startPty({
		cols: 140,
		rows: 36,
		cwd: CWD,
		delayScale: 0.7,
		extraEnv: { SHIGMA_MOCK_TOOL_STREAM: "1" },
	});
	try {
		await app.waitForText("MCP:", 15_000);
		await app.writeRaw("stream tools\r");
		const composing = await app.waitFor(
			(lines) =>
				lines.some((line) => line.includes("● Write src/backend/partial-json.ts")) &&
				lines.some((line) => line.includes("export function extractJsonString")) &&
				lines.some((line) => line.includes("return raw.match")) &&
				lines.some((line) => line.includes("│") && line.includes("9 }")),
			10_000,
		);
		const composingText = composing.join("\n");
		assert.match(composingText, /● Write src\/backend\/partial-json\.ts\s+\(writing · \d+ lines · \d+ B\)/);
		assert.ok(composingText.includes("export function extractJsonString"), composingText);
		assert.ok(composingText.includes("return raw.match"), composingText);
		assert.ok(!composingText.includes("export interface PartialToolPreview"), composingText);
		assert.ok(composingText.includes("▎"), composingText);

		const completed = await app.waitFor(
			(lines) => lines.some((line) => line.includes("Streaming tool display complete.")),
			20_000,
		);
		assert.ok(!completed.join("\n").includes("export function extractJsonString"), completed.join("\n"));
		await app.key("ctrl+o");
		const finished = await app.waitFor(
			(lines) =>
				lines.some((line) => line.includes("Wrote src/backend/partial-json.ts")) &&
				lines.some((line) => line.includes("Edited src/ui/app.ts")),
			10_000,
		);
		const finishedText = finished.join("\n");
		assert.ok(finishedText.includes("Ran node --experimental-strip-types"), finishedText);
	} finally {
		await app.close();
	}
});

test("PTY tool display: config toolDisplayVariant=4 оставляет composing только в Gen Bar", { timeout: 60_000 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-tool-config-"));
	const configPath = join(root, "config.json");
	writeFileSync(configPath, JSON.stringify({ toolDisplayVariant: 4 }));
	const app = startPty({
		cols: 140,
		rows: 36,
		cwd: CWD,
		delayScale: 0.7,
		args: ["--config", configPath],
		extraEnv: { SHIGMA_MOCK_TOOL_STREAM: "1" },
	});
	try {
		await app.waitForText("MCP:", 15_000);
		await app.writeRaw("stream tools\r");
		const composing = await app.waitFor(
			(lines) => lines.some((line) => line.includes("Composing Write src/backend/partial-json.ts")),
			10_000,
		);
		const composingText = composing.join("\n");
		assert.ok(!composingText.includes("● Write src/backend/partial-json.ts"), composingText);
		assert.ok(!composingText.includes("export function extractJsonString"), composingText);

		await app.waitFor(
			(lines) => lines.some((line) => line.includes("Streaming tool display complete.")),
			20_000,
		);
		await app.key("ctrl+o");
		const finished = await app.waitFor(
			(lines) => lines.some((line) => line.includes("Wrote src/backend/partial-json.ts")),
			10_000,
		);
		assert.ok(finished.some((line) => line.includes("Wrote src/backend/partial-json.ts")), finished.join("\n"));
	} finally {
		await app.close();
		rmSync(root, { recursive: true, force: true });
	}
});
