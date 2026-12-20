import assert from "node:assert/strict";
import test from "node:test";
import { parseOmpVersion, supportsNativePlanMode } from "../omp-capabilities.ts";

test("parseOmpVersion: omp/19.6.1 и omp v19.8.4", () => {
	assert.equal(parseOmpVersion("omp/19.6.1\n"), "19.6.1");
	assert.equal(parseOmpVersion("omp v19.8.4"), "19.8.4");
	assert.equal(parseOmpVersion("shigma code 19.5.0"), undefined);
});

test("supportsNativePlanMode: 19.8.3+, неизвестная версия — fallback", () => {
	assert.equal(supportsNativePlanMode("19.6.1"), false);
	assert.equal(supportsNativePlanMode("19.8.2"), false);
	assert.equal(supportsNativePlanMode("19.8.3"), true);
	assert.equal(supportsNativePlanMode("19.9.0"), true);
	assert.equal(supportsNativePlanMode(undefined), false);
	assert.equal(supportsNativePlanMode("dev"), false);
});
