import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
	formatImageBytes,
	imageDimensions,
	imageFromBuffer,
	loadImageFile,
	resolvePastedImagePaths,
	sniffImageMime,
	splitPathArgs,
} from "../image-input.ts";

const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=",
	"base64",
);

test("image-input: sniff, размеры, base64 и формат размера", () => {
	assert.equal(sniffImageMime(PNG), "image/png");
	assert.equal(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
	assert.equal(sniffImageMime(Buffer.from("not an image")), undefined);
	assert.deepEqual(imageDimensions(PNG, "image/png"), { width: 1, height: 1 });
	const loaded = imageFromBuffer(PNG, "shot.png");
	assert.ok(loaded.ok);
	assert.equal(loaded.image.type, "image");
	assert.equal(loaded.image.mimeType, "image/png");
	assert.equal(loaded.image.name, "shot.png");
	assert.equal(loaded.image.width, 1);
	assert.equal(loaded.image.height, 1);
	assert.equal(loaded.image.size, PNG.length);
	assert.equal(Buffer.from(loaded.image.data, "base64").compare(PNG), 0);
	assert.equal(imageFromBuffer(Buffer.from("plain"), "bad.txt").ok, false);
	assert.equal(formatImageBytes(500), "500 B");
	assert.equal(formatImageBytes(2048), "2.0 KB");
	assert.equal(formatImageBytes(5 * 1024 * 1024), "5.0 MB");
});

test("image-input: загрузка файла, ошибки и разбор путей из paste", () => {
	const dir = mkdtempSync(join(tmpdir(), "shigma-image-test-"));
	try {
		const pngPath = join(dir, "my screenshot.png");
		const textPath = join(dir, "notes.txt");
		const fakePath = join(dir, "fake.png");
		writeFileSync(pngPath, PNG);
		writeFileSync(textPath, "hello");
		writeFileSync(fakePath, "not a png");
		const loaded = loadImageFile(pngPath);
		assert.ok(loaded.ok);
		assert.equal(loaded.image.name, "my screenshot.png");
		assert.equal(loadImageFile(join(dir, "missing.png")).ok, false);
		assert.equal(loadImageFile(textPath).ok, false);
		assert.equal(loadImageFile(fakePath).ok, false);

		assert.deepEqual(resolvePastedImagePaths(pngPath, dir), [pngPath]);
		assert.deepEqual(resolvePastedImagePaths(`"${pngPath}"\n${pathToFileURL(pngPath).href}`, dir), [pngPath, pngPath]);
		assert.deepEqual(resolvePastedImagePaths("please look at this", dir), []);
		assert.deepEqual(resolvePastedImagePaths(textPath, dir), []);
		assert.deepEqual(splitPathArgs(`a.png "b c.png" d\\ e.png`), ["a.png", "b c.png", "d e.png"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
