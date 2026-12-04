import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DiagnosticLogger, type DiagnosticIO } from "../diagnostics.ts";

function tempRoot(): string {
	return mkdtempSync(join(tmpdir(), "shigma-log-"));
}

function memoryIO(): { io: DiagnosticIO; files: Map<string, string> } {
	const files = new Map<string, string>();
	const io: DiagnosticIO = {
		appendFile: (path, data) => {
			if (path.includes("readonly")) throw new Error("EACCES: read-only");
			files.set(path, `${files.get(path) ?? ""}${data}`);
		},
		readFile: (path) => {
			const value = files.get(path);
			if (value === undefined) throw new Error(`ENOENT: ${path}`);
			return value;
		},
		mkdir: () => undefined,
		rename: (from, to) => {
			const value = files.get(from);
			if (value === undefined) throw new Error(`ENOENT: ${from}`);
			files.set(to, value);
			files.delete(from);
		},
		remove: (path) => {
			files.delete(path);
		},
		size: (path) => Buffer.byteLength(files.get(path) ?? "", "utf8"),
		writeFile: (path, data) => {
			files.set(path, data);
		},
	};
	return { io, files };
}

test("logger: ротация не даёт файлу расти без предела", () => {
	const root = tempRoot();
	try {
		const path = join(root, "shigma.log");
		const logger = new DiagnosticLogger({ path, maxBytes: 512, maxRecent: 20 });
		for (let index = 0; index < 40; index += 1) logger.log("info", `line-${index}`);
		assert.ok(existsSync(path), "текущий лог существует");
		assert.ok(existsSync(`${path}.1`), "старый лог ротирован в .1");
		assert.ok(statSync(path).size <= 512 + 256, `текущий лог не больше лимита (${statSync(path).size})`);
		assert.ok(logger.recent(5).at(-1)?.includes("line-39"));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("logger: graceful fallback при read-only основном пути", () => {
	const { io, files } = memoryIO();
	const logger = new DiagnosticLogger({
		path: "/readonly/shigma.log",
		fallbackPath: "/tmp/shigma-fallback.log",
		crashPath: "/tmp/shigma-crash.log",
		io,
	});
	assert.doesNotThrow(() => logger.log("info", "hello"));
	assert.equal(logger.path, "/tmp/shigma-fallback.log");
	assert.ok(files.get("/tmp/shigma-fallback.log")?.includes("hello"));
	assert.ok(files.get("/tmp/shigma-fallback.log")?.includes("[info]"));
});

test("logger: crash-dump пишет stack, memory, context и recent log", () => {
	const root = tempRoot();
	try {
		const crashPath = join(root, "crash.log");
		const logger = new DiagnosticLogger({ path: join(root, "shigma.log"), crashPath });
		logger.log("telemetry", "before crash", { rss: 123 });
		const error = new Error("boom");
		const written = logger.writeCrash(error, { signal: "SIGTERM", blocks: 7 });
		assert.equal(written, crashPath);
		const dump = readFileSync(crashPath, "utf8");
		assert.match(dump, /shigma-code crash dump/);
		assert.match(dump, /boom/);
		assert.match(dump, /stack:/);
		assert.match(dump, /memory: rss=/);
		assert.match(dump, /"signal":"SIGTERM"/);
		assert.match(dump, /"blocks":7/);
		assert.match(dump, /before crash/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("logger: tailEntries отдаёт хвост для /logs", () => {
	const { io } = memoryIO();
	const logger = new DiagnosticLogger({ path: "/tmp/test.log", io });
	logger.log("info", "one");
	logger.log("warn", "two");
	const tail = logger.tailEntries(10);
	assert.equal(tail.length, 2);
	assert.ok(tail[0]!.text.includes("[info] one"));
	assert.ok(tail[1]!.text.includes("[warn] two"));
	assert.ok(tail.every((entry) => entry.level === "log"));
});
