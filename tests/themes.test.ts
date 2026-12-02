import assert from "node:assert/strict";
import test from "node:test";
import { BUILTIN_THEMES, REQUIRED_COLORS, type ThemeColors } from "../src/themes/builtin.ts";
import { validateTheme } from "../src/themes/index.ts";

const EXPECTED_SURFACE: Record<string, string> = {
	"claude-dark": "#171718",
	"tokyo-night": "#212333",
	catppuccin: "#252536",
	gruvbox: "#252423",
	nord: "#353c4a",
	"paper-light": "#eeece5",
};

test("все встроенные темы содержат surface из макета", () => {
	assert.deepEqual(Object.keys(BUILTIN_THEMES).sort(), Object.keys(EXPECTED_SURFACE).sort());
	for (const [name, theme] of Object.entries(BUILTIN_THEMES)) {
		assert.ok(REQUIRED_COLORS.includes("surface"), `${name}: surface отсутствует в REQUIRED_COLORS`);
		assert.equal(theme.colors.surface, EXPECTED_SURFACE[name], `${name}: неверный surface`);
	}
});

test("валидация принимает surface и отвергает отсутствующий или не-hex", () => {
	const base = BUILTIN_THEMES["claude-dark"]!;
	const valid = { name: base.name, colors: { ...base.colors } };
	assert.equal(validateTheme(valid).ok, true);

	const { surface: _surface, ...withoutSurface } = valid.colors;
	const missing = validateTheme({ name: base.name, colors: withoutSurface as ThemeColors });
	assert.equal(missing.ok, false);
	if (!missing.ok) assert.match(missing.error, /surface/);

	const invalid = validateTheme({ name: base.name, colors: { ...valid.colors, surface: "not-a-color" } });
	assert.equal(invalid.ok, false);
	if (!invalid.ok) assert.match(invalid.error, /surface/);
});
