import assert from "node:assert/strict";
import test from "node:test";
import { BUILTIN_THEMES } from "../../themes/index.ts";
import { gradientColor, INTRO_DURATION_MS, introFrame, parseHex, shouldShowIntro, themeGradientStops } from "../intro.ts";

test("intro: включается по умолчанию и отключается SHIGMA_NO_SPLASH/тестами", () => {
	assert.ok(INTRO_DURATION_MS > 0);
	assert.equal(shouldShowIntro({}), true);
	assert.equal(shouldShowIntro({ NODE_TEST_CONTEXT: "child-v8" }), false);
	for (const value of ["1", "true", "yes", " TRUE "]) {
		assert.equal(shouldShowIntro({ SHIGMA_NO_SPLASH: value }), false);
	}
	assert.equal(shouldShowIntro({ SHIGMA_NO_SPLASH: "0" }), true);
});

test("intro: градиент интерполирует цвета темы, блик осветляет", () => {
	const theme = BUILTIN_THEMES["claude-dark"]!;
	const stops = themeGradientStops(theme);
	assert.equal(stops.length, 3);
	assert.deepEqual(parseHex("#fff"), [255, 255, 255]);
	const base = gradientColor(0, stops);
	assert.equal(base, theme.colors.accent);
	const lit = gradientColor(0, stops, 1);
	assert.equal(lit, "#ffffff");
	assert.equal(introFrame(0).progress, 0);
	assert.equal(introFrame(INTRO_DURATION_MS).progress, 1);
	assert.equal(introFrame(INTRO_DURATION_MS * 2).progress, 1);
});
