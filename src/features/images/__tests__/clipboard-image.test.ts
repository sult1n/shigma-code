import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readClipboardImage, readClipboardImageAsync, readClipboardText, readClipboardTextSync, type ClipboardRunResult, type ClipboardRunner } from "../clipboard-image.ts";

const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=",
	"base64",
);

function enoent(command: string): ClipboardRunResult {
	const error = new Error(`${command}: not found`) as NodeJS.ErrnoException;
	error.code = "ENOENT";
	return { status: null, stdout: Buffer.alloc(0), stderr: "", error };
}

function ok(stdout: Buffer | string): ClipboardRunResult {
	return { status: 0, stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout), stderr: "" };
}

function fail(stdout: Buffer | string = ""): ClipboardRunResult {
	return { status: 1, stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout), stderr: "failed" };
}

test("clipboard-image: Wayland wl-paste берёт image/png из списка типов", () => {
	const calls: string[][] = [];
	const runner: ClipboardRunner = (command, args) => {
		calls.push([command, ...args]);
		if (command === "wl-paste" && args.includes("--list-types")) return ok("text/plain\nimage/png\n");
		if (command === "wl-paste" && args.includes("image/png")) return ok(PNG);
		return fail();
	};
	const result = readClipboardImage({ platform: "linux", env: { WAYLAND_DISPLAY: "wayland-0" }, runner });
	assert.ok(result.ok);
	assert.equal(result.image.mimeType, "image/png");
	assert.equal(result.image.name, "clipboard.png");
	assert.equal(result.image.width, 1);
	assert.deepEqual(calls[0], ["wl-paste", "--list-types"]);
	assert.ok(calls.some((call) => call[0] === "wl-paste" && call.includes("image/png") && !call.includes("--no-newline")));
});

test("clipboard-image: X11 fallback через xclip", () => {
	const runner: ClipboardRunner = (command, args) => {
		if (command === "wl-paste") return enoent(command);
		if (command === "xclip" && args.includes("TARGETS")) return ok("UTF8_STRING\nimage/png\n");
		if (command === "xclip" && args.includes("image/png")) return ok(PNG);
		return fail();
	};
	const result = readClipboardImage({ platform: "linux", env: { DISPLAY: ":0" }, runner });
	assert.ok(result.ok);
	assert.equal(result.image.mimeType, "image/png");
});

test("clipboard-image: текст без картинки и отсутствие утилит дают понятные ошибки", () => {
	const textOnly: ClipboardRunner = (command, args) => {
		if (command === "wl-paste" && args.includes("--list-types")) return ok("text/plain\nUTF8_STRING\n");
		if (command === "wl-paste") return fail();
		return enoent(command);
	};
	const noImage = readClipboardImage({ platform: "linux", env: { WAYLAND_DISPLAY: "wayland-0" }, runner: textOnly });
	assert.equal(noImage.ok, false);
	if (!noImage.ok) assert.match(noImage.error, /Clipboard has no image/);

	const noTools: ClipboardRunner = (command) => enoent(command);
	const missing = readClipboardImage({ platform: "linux", env: {}, runner: noTools });
	assert.equal(missing.ok, false);
	if (!missing.ok) assert.match(missing.error, /No image clipboard tool found/);
});

test("clipboard-image: нативный OpenTUI clipboard читает картинку без внешних утилит", async () => {
	const result = await readClipboardImageAsync({
		platform: "linux",
		env: { WAYLAND_DISPLAY: "wayland-0" },
		nativeReader: async () => ({ status: "read", mimeType: "image/png", bytes: PNG }),
		runner: () => enoent("wl-paste"),
	});
	assert.ok(result.ok);
	assert.equal(result.image.name, "clipboard.png");
	assert.equal(result.image.mimeType, "image/png");
	assert.equal(result.image.width, 1);
});

test("clipboard-image: при пустом нативном буфере используется CLI-fallback", async () => {
	let nativeCalled = false;
	const runner: ClipboardRunner = (command, args) => {
		if (command === "wl-paste" && args.includes("--list-types")) return ok("image/png\n");
		if (command === "wl-paste" && args.includes("image/png")) return ok(PNG);
		return fail();
	};
	const result = await readClipboardImageAsync({
		platform: "linux",
		env: { WAYLAND_DISPLAY: "wayland-0" },
		nativeReader: async () => {
			nativeCalled = true;
			return { status: "empty" };
		},
		runner,
	});
	assert.ok(nativeCalled);
	assert.ok(result.ok);
	assert.equal(result.image.name, "clipboard.png");
});

test("clipboard-text: Wayland и X11 читают текст, нативный ридер имеет приоритет", async () => {
	const wayland: ClipboardRunner = (command, args) => {
		if (command === "wl-paste" && args.includes("text")) return ok("hello\r\nworld");
		return enoent(command);
	};
	assert.equal(readClipboardTextSync({ platform: "linux", env: { WAYLAND_DISPLAY: "wayland-0" }, runner: wayland }), "hello\nworld");

	const x11: ClipboardRunner = (command) => {
		if (command === "xclip") return ok("from xclip");
		return enoent(command);
	};
	assert.equal(readClipboardTextSync({ platform: "linux", env: { DISPLAY: ":0" }, runner: x11 }), "from xclip");

	const text = await readClipboardText({
		platform: "linux",
		env: { WAYLAND_DISPLAY: "wayland-0" },
		nativeTextReader: async () => "native text",
		runner: () => enoent("wl-paste"),
	});
	assert.equal(text, "native text");
});

test("clipboard-image: SHIGMA_CLIPBOARD_IMAGE читает указанный файл", () => {
	const dir = mkdtempSync(join(tmpdir(), "shigma-clip-test-"));
	try {
		const file = join(dir, "clip.png");
		writeFileSync(file, PNG);
		const result = readClipboardImage({ env: { SHIGMA_CLIPBOARD_IMAGE: file }, runner: () => enoent("none") });
		assert.ok(result.ok);
		assert.equal(result.image.name, "clip.png");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
