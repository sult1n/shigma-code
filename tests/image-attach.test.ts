import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startPty } from "./harness/pty.ts";

const CWD = fileURLToPath(new URL("..", import.meta.url));
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=",
	"base64",
);

async function boot(extraEnv: NodeJS.ProcessEnv = {}) {
	const app = startPty({ cols: 110, rows: 34, cwd: CWD, delayScale: 0.05, extraEnv });
	await app.waitForText("MCP:", 20_000);
	return app;
}

test("PTY: /image прикрепляет файл, уходит в prompt и виден в транскрипте", { timeout: 60_000 }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "shigma-image-pty-"));
	const pngPath = join(dir, "shot.png");
	writeFileSync(pngPath, PNG);
	const app = await boot();
	try {
		await app.type(`/image ${pngPath}`);
		await app.key("enter");
		let screen = await app.waitForText("[image 1]", 10_000);
		assert.ok(screen.some((line) => line.includes("shot.png")), screen.join("\n"));
		await app.type("describe this screenshot");
		await app.key("enter");
		screen = await app.waitFor(
			(lines) =>
				lines.some((line) => line.includes("describe this screenshot")) &&
				lines.some((line) => line.includes("[image] image/png")),
			25_000,
		);
		assert.ok(screen.some((line) => line.includes("describe this screenshot")), screen.join("\n"));
		assert.ok(screen.some((line) => line.includes("[image] image/png")), screen.join("\n"));
	} finally {
		await app.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("PTY: картинку можно отправить без текста", { timeout: 60_000 }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "shigma-image-only-"));
	const pngPath = join(dir, "only.png");
	writeFileSync(pngPath, PNG);
	const app = await boot();
	try {
		await app.type(`/image ${pngPath}`);
		await app.key("enter");
		await app.waitForText("[image 1]", 10_000);
		await app.key("enter");
		const screen = await app.waitFor(
			(lines) => lines.some((line) => line.includes("> [image] image/png")),
			25_000,
		);
		assert.ok(screen.some((line) => line.includes("> [image] image/png")), screen.join("\n"));
	} finally {
		await app.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("PTY: пустой bracketed paste (Ctrl+V в WezTerm/Ghostty/Windows Terminal) прикрепляет картинку", { timeout: 60_000 }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "shigma-clip-empty-"));
	const bin = join(dir, "bin");
	const pngPath = join(dir, "screen.png");
	writeFileSync(pngPath, PNG);
	mkdirSync(bin);
	const script = `#!/bin/sh
case "$*" in
  *--list-types*) printf 'text/plain\\nimage/png\\n' ;;
  *image/png*) cat '${pngPath.replace(/'/g, `'\\''`)}' ;;
  *) exit 1 ;;
esac
`;
	writeFileSync(join(bin, "wl-paste"), script);
	chmodSync(join(bin, "wl-paste"), 0o755);
	const app = await boot({
		PATH: `${bin}:${process.env.PATH ?? ""}`,
		WAYLAND_DISPLAY: "wayland-0",
		SHIGMA_NO_NATIVE_CLIPBOARD: "1",
	});
	try {
		await app.writeRaw("\x1b[200~\x1b[201~");
		const screen = await app.waitForText("[image 1]", 10_000);
		assert.ok(screen.some((line) => line.includes("clipboard.png")), screen.join("\n"));
	} finally {
		await app.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("PTY: Ctrl+V без картинки вставляет текст и прикрепляет путь к картинке", { timeout: 60_000 }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "shigma-clip-text-"));
	const bin = join(dir, "bin");
	const pngPath = join(dir, "pasted.png");
	writeFileSync(pngPath, PNG);
	mkdirSync(bin);
	const script = `#!/bin/sh
case "$*" in
  *--list-types*) printf 'text/plain\\nimage/png\\n' ;;
  *--type\\ text*) printf '%s' '${pngPath.replace(/'/g, `'\\''`)}' ;;
  *) exit 1 ;;
esac
`;
	writeFileSync(join(bin, "wl-paste"), script);
	chmodSync(join(bin, "wl-paste"), 0o755);
	const app = await boot({
		PATH: `${bin}:${process.env.PATH ?? ""}`,
		WAYLAND_DISPLAY: "wayland-0",
		SHIGMA_NO_NATIVE_CLIPBOARD: "1",
	});
	try {
		await app.key("ctrl+v");
		const screen = await app.waitForText("[image 1]", 10_000);
		assert.ok(screen.some((line) => line.includes("pasted.png")), screen.join("\n"));
		assert.ok(!screen.some((line) => line.includes(`> ${pngPath}`)), "путь не должен попасть в текст ввода");
	} finally {
		await app.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("PTY: Ctrl+V читает картинку из wl-paste, Backspace убирает, путь из paste прикрепляется", { timeout: 60_000 }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "shigma-clip-pty-"));
	const bin = join(dir, "bin");
	const pngPath = join(dir, "dragged.png");
	writeFileSync(pngPath, PNG);
	mkdirSync(bin);
	const script = `#!/bin/sh
case "$*" in
  *--list-types*) printf 'text/plain\\nimage/png\\n' ;;
  *image/png*) cat '${pngPath.replace(/'/g, `'\\''`)}' ;;
  *) exit 1 ;;
esac
`;
	const wlPaste = join(bin, "wl-paste");
	writeFileSync(wlPaste, script);
	chmodSync(wlPaste, 0o755);
	const app = await boot({
		PATH: `${bin}:${process.env.PATH ?? ""}`,
		WAYLAND_DISPLAY: "wayland-0",
		SHIGMA_NO_NATIVE_CLIPBOARD: "1",
	});
	try {
		await app.key("ctrl+v");
		let screen = await app.waitForText("[image 1]", 10_000);
		assert.ok(screen.some((line) => line.includes("clipboard.png")), screen.join("\n"));

		await app.key("backspace");
		screen = await app.waitFor((lines) => !lines.some((line) => line.includes("[image 1]")), 10_000);
		assert.ok(screen.some((line) => line.includes("Removed clipboard.png")), screen.join("\n"));

		await app.writeRaw(`\x1b[200~${pngPath}\x1b[201~`);
		screen = await app.waitForText("[image 1]", 10_000);
		assert.ok(screen.some((line) => line.includes("dragged.png")), screen.join("\n"));
		assert.ok(!screen.some((line) => line.includes(`> ${pngPath}`)), "путь не должен попасть в текст ввода");
	} finally {
		await app.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("PTY: картинку можно убрать из prompt без стирания набранного текста", { timeout: 60_000 }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "shigma-image-remove-"));
	const pngPath = join(dir, "remove.png");
	writeFileSync(pngPath, PNG);
	const app = await boot();
	try {
		await app.type(`/image ${pngPath}`);
		await app.key("enter");
		await app.waitForText("[image 1]", 10_000);
		await app.type("keep this prompt text");
		await app.waitForText("> keep this prompt text", 10_000);

		// Курсор в начало prompt: Backspace убирает вложение, текст остаётся.
		await app.key("ctrl+a");
		await app.key("backspace");
		let screen = await app.waitFor(
			(lines) =>
				!lines.some((line) => line.includes("[image 1]")) &&
				lines.some((line) => line.includes("> keep this prompt text")),
			10_000,
		);
		assert.ok(screen.some((line) => line.includes("Removed remove.png")), screen.join("\n"));

		// Клик по × в строке вложения тоже убирает картинку, сохраняя prompt.
		await app.key("ctrl+c");
		await app.waitFor((lines) => !lines.some((line) => line.includes("> keep this prompt text")), 5_000);
		await app.type(`/image ${pngPath}`);
		await app.key("enter");
		screen = await app.waitForText("[image 1]", 10_000);
		await app.type("click keeps this prompt");
		await app.waitForText("> click keeps this prompt", 10_000);
		const remove = await app.find("×");
		assert.ok(remove, screen.join("\n"));
		await app.click(remove!.col + 1, remove!.row + 1);
		screen = await app.waitFor(
			(lines) =>
				!lines.some((line) => line.includes("[image 1]")) &&
				lines.some((line) => line.includes("> click keeps this prompt")),
			10_000,
		);
		assert.ok(screen.some((line) => line.includes("Removed remove.png")), screen.join("\n"));
	} finally {
		await app.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
