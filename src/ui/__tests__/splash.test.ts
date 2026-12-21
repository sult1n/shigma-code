import assert from "node:assert/strict";
import test from "node:test";
import { shouldShowSplash, SPLASH_DURATION_MS } from "../splash.ts";

test("splash: включается по умолчанию и отключается SHIGMA_NO_SPLASH/тестами", () => {
	assert.ok(SPLASH_DURATION_MS > 0);
	assert.equal(shouldShowSplash({}), true);
	assert.equal(shouldShowSplash({ NODE_TEST_CONTEXT: "child-v8" }), false);
	for (const value of ["1", "true", "yes", " TRUE "]) {
		assert.equal(shouldShowSplash({ SHIGMA_NO_SPLASH: value }), false);
	}
	assert.equal(shouldShowSplash({ SHIGMA_NO_SPLASH: "0" }), true);
});
