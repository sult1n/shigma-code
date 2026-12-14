import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));

test("autocomplete: sits on composer line, full top rule, descriptions, builtins first", { timeout: 60_000 }, async () => {
	const app = startPty({ cols: 120, rows: 36, cwd: CWD, delayScale: 0.1 });
	try {
		await app.waitForText("MCP:", 20_000);
		await app.type("/");
		const screen = await app.waitForText("Tab complete · Enter run · Esc hide");
		const text = screen.join("\n");

		const footerRow = screen.findIndex((line) => line.includes("Tab complete · Enter run · Esc hide"));
		assert.ok(footerRow > 0, text);
		const composerRule = screen[footerRow + 1] ?? "";
		assert.match(composerRule, /^─{40,}/, `composer line must be directly below popup:\n${text}`);
		assert.ok(screen[footerRow + 2]?.includes("> /"), text);

		// Top border of the popup is a full-width rule; the left accent starts below it.
		const itemRow = screen.findIndex((line) => line.includes("/models"));
		assert.ok(itemRow > 0, `no autocomplete items:\n${text}`);
		const topRuleRow = itemRow - 1;
		const topRuleText = screen[topRuleRow] ?? "";
		assert.match(topRuleText.trim(), /^─{40,}$/, `no full-width popup top rule:\n${text}`);
		assert.equal(topRuleText[0], "─", `top separator must start at x=0:\n${text}`);
		assert.equal(topRuleText[app.cols - 1], "─", `top separator must reach the right edge (no step):\n${text}`);
		assert.equal(screen[itemRow]![0], "│", `left accent must sit at x=0 below the rule:\n${text}`);
		assert.equal(await app.bgCount(footerRow, 0x111111), app.cols, `autocomplete footer must be opaque across the full width:\n${text}`);

		// Command descriptions are rendered again, builtins first.
		const top = screen.findIndex((line) => /^\s*│?─{40,}/.test(line));
		assert.ok(screen[top + 1]?.includes("/models"), `first command must be /models:\n${text}`);
		assert.ok(screen[top + 1]?.includes("select model"), `description must be visible:\n${text}`);
		const custom = screen.findIndex((line) => line.includes("/deploy"));
		assert.ok(custom < 0 || top + 1 < custom, `builtin must precede custom:\n${text}`);
		assert.ok(!text.includes("/changelog") && !text.includes("/browser") && !text.includes("/add-dir"), text);

		// Слэш удалён — попап и его подсказка исчезают вместе с триггером.
		await app.key("backspace");
		const cleared = await app.waitFor(
			(lines) => !lines.some((line) => line.includes("Tab complete · Enter run · Esc hide")),
			5_000,
		);
		assert.ok(!cleared.some((line) => line.includes("/models")), cleared.join("\n"));
		assert.ok(cleared.some((line) => /^\s*>\s*$/.test(line)), cleared.join("\n"));
	} finally {
		await app.close();
	}
});
