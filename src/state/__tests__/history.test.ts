import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PromptHistory } from "../history.ts";

function temp(prefix: string): string {
	return mkdtempSync(join(tmpdir(), `${prefix}-`));
}

test("history: пустая история ничего не подставляет", () => {
	const history = new PromptHistory();
	assert.equal(history.size, 0);
	assert.equal(history.prev("draft"), undefined);
	assert.equal(history.next(), undefined);
});

test("history: дедуплицирует только подряд идущие повторы", () => {
	const history = new PromptHistory();
	for (const value of ["a", "a", "b", "a"]) history.add(value);
	assert.equal(history.size, 3);
	assert.equal(history.prev("draft"), "a");
	assert.equal(history.prev(""), "b");
	assert.equal(history.prev(""), "a");
	assert.equal(history.prev(""), undefined);
});

test("history: лимит по умолчанию — 200", () => {
	const history = new PromptHistory();
	for (let i = 0; i < 205; i += 1) history.add(`prompt-${i}`);
	assert.equal(history.size, 200);
	assert.equal(history.prev(""), "prompt-204");
});

test("history: настраиваемый лимит и обрезка старых записей", () => {
	const history = new PromptHistory({ limit: 3 });
	for (const value of ["1", "2", "2", "3", "4", "5"]) history.add(value);
	assert.equal(history.size, 3);
	assert.equal(history.prev(""), "5");
	assert.equal(history.prev(""), "4");
	assert.equal(history.prev(""), "3");
	assert.equal(history.prev(""), undefined);
});

test("history: черновик сохраняется при первом prev и восстанавливается через next", () => {
	const history = new PromptHistory();
	history.add("one");
	history.add("two");

	assert.equal(history.prev("unsaved"), "two");
	assert.equal(history.prev("ignored"), "one");
	assert.equal(history.prev("ignored"), undefined);

	assert.equal(history.next(), "two");
	assert.equal(history.next(), "unsaved");
	assert.equal(history.next(), undefined);

	history.reset();
	assert.equal(history.prev("fresh"), "two");
	assert.equal(history.next(), "fresh");
});

test("history: загружается лениво из versioned JSON и сохраняет после add", () => {
	const files = new Map<string, string>();
	const writes: string[] = [];
	const dirs: string[] = [];
	const history = new PromptHistory({
		path: "/virtual/history.json",
		io: {
			readFile: (path) => files.get(path),
			writeFile: (path, data) => {
				writes.push(path);
				files.set(path, data);
			},
			mkdir: (path) => dirs.push(path),
		},
	});

	// Ленивая загрузка: конструктор ещё не читает файл.
	assert.equal(writes.length, 0);
	assert.equal(dirs.length, 0);

	history.add("hello");
	assert.deepEqual(dirs, ["/virtual"]);
	assert.deepEqual(writes, ["/virtual/history.json"]);
	assert.deepEqual(JSON.parse(files.get("/virtual/history.json")!), { version: 1, items: ["hello"] });
});

test("history: читает как обычный JSON-массив, так и {version:1,items}", () => {
	const root = temp("shigma-history-load");
	try {
		const arrayPath = join(root, "array.json");
		writeFileSync(arrayPath, JSON.stringify(["old", "old", "older", "old"]));
		const fromArray = new PromptHistory({ path: arrayPath });
		assert.equal(fromArray.size, 3);
		assert.equal(fromArray.prev(""), "old");
		assert.equal(fromArray.prev(""), "older");
		assert.equal(fromArray.prev(""), "old");

		const objectPath = join(root, "object.json");
		writeFileSync(objectPath, JSON.stringify({ version: 1, items: ["first", "second", "second"] }));
		const fromObject = new PromptHistory({ path: objectPath });
		assert.equal(fromObject.size, 2);
		assert.equal(fromObject.prev(""), "second");
		assert.equal(fromObject.prev(""), "first");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("history: сохранение на диск и повторная загрузка с учётом лимита", () => {
	const root = temp("shigma-history-persist");
	try {
		const path = join(root, "nested", "history.json");
		const first = new PromptHistory({ path, limit: 3 });
		for (const value of ["one", "two", "two", "three", "four"]) first.add(value);
		assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { version: 1, items: ["two", "three", "four"] });

		const second = new PromptHistory({ path });
		assert.equal(second.size, 3);
		assert.equal(second.prev("draft"), "four");
		assert.equal(second.prev(""), "three");
		assert.equal(second.prev(""), "two");
		assert.equal(second.next(), "three");
		assert.equal(second.next(), "four");
		assert.equal(second.next(), "draft");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("history: битый или отсутствующий файл не ломает историю", () => {
	const root = temp("shigma-history-broken");
	try {
		const missing = new PromptHistory({ path: join(root, "missing.json") });
		assert.equal(missing.size, 0);

		const brokenPath = join(root, "broken.json");
		writeFileSync(brokenPath, "{not json");
		const broken = new PromptHistory({ path: brokenPath });
		assert.equal(broken.size, 0);
		assert.doesNotThrow(() => broken.add("still works"));
		assert.equal(broken.prev(""), "still works");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("history: read-only IO проглатывается, записи в памяти остаются", () => {
	const history = new PromptHistory({
		path: "/read-only/history.json",
		io: {
			readFile: () => {
				throw new Error("EACCES");
			},
			writeFile: () => {
				throw new Error("EROFS");
			},
			mkdir: () => {
				throw new Error("EROFS");
			},
		},
	});

	assert.equal(history.size, 0);
	assert.doesNotThrow(() => history.add("kept"));
	assert.equal(history.size, 1);
	assert.equal(history.prev(""), "kept");
});
