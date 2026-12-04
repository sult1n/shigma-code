import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ModelConfigStore } from "../services/model-config.ts";

const BASE = `$schema: https://pi.dev/schemas/models.schema.json
providers:
  demo:
    name: demo
    baseUrl: https://example.com/v1
    api: openai-completions
    apiKey: DEMO_KEY
    models:
      - id: demo-model
        name: demo-model
        reasoning: true
`;

function tempConfig(): { root: string; store: ModelConfigStore } {
	const root = mkdtempSync(join(tmpdir(), "shigma-models-"));
	const path = join(root, "models.yml");
	writeFileSync(path, BASE, "utf8");
	return { root, store: new ModelConfigStore(path) };
}

test("models.yml: add a model to an existing provider", () => {
	const { root, store } = tempConfig();
	try {
		assert.equal(store.has("demo", "extra"), false);
		store.add({ provider: "demo", id: "extra", contextWindow: 32000, reasoning: false });
		assert.equal(store.has("demo", "extra"), true);
		const text = readFileSync(store.path, "utf8");
		assert.match(text, /- id: "extra"/);
		assert.match(text, /reasoning: false/);
		assert.match(text, /contextWindow: 32000/);
		assert.match(text, /apiKey: DEMO_KEY/, "existing provider settings preserved");
		assert.equal(store.remove("demo", "extra"), "yaml");
		assert.equal(store.has("demo", "extra"), false);
		assert.equal(store.has("demo", "demo-model"), true);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("models.yml: add a new provider and refuse to delete catalog models", () => {
	const { root, store } = tempConfig();
	try {
		store.add({ provider: "local", id: "tiny", baseUrl: "http://127.0.0.1:1234/v1", apiKey: "LOCAL_KEY", contextWindow: 8000 });
		assert.equal(store.has("local", "tiny"), true);
		const text = readFileSync(store.path, "utf8");
		assert.match(text, /"local":/);
		assert.match(text, /baseUrl: "http:\/\/127\.0\.0\.1:1234\/v1"/);
		assert.throws(() => store.remove("openai", "gpt-5"), /built-in model/);
		assert.equal(store.remove("local", "tiny"), "yaml");
		assert.equal(store.has("local", "tiny"), false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("models.yml: validation rejects partial new providers and duplicates", () => {
	const { root, store } = tempConfig();
	try {
		assert.throws(() => store.add({ provider: "new", id: "m" }), /baseUrl is required/);
		assert.throws(() => store.add({ provider: "new", id: "m", baseUrl: "ftp://x" }), /https?/);
		store.add({ provider: "demo", id: "dup" });
		assert.throws(() => store.add({ provider: "demo", id: "dup" }), /already exists/);
		assert.throws(() => store.add({ provider: "demo", id: "bad", contextWindow: 0 }), /positive integer/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
