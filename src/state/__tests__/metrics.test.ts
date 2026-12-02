import assert from "node:assert/strict";
import test from "node:test";
import { contextPercent, formatContext, formatTokens } from "../metrics.ts";

test("formatTokens: точные компактные значения", () => {
	assert.equal(formatTokens(0), "0");
	assert.equal(formatTokens(850), "850");
	assert.equal(formatTokens(999), "999");
	assert.equal(formatTokens(1000), "1k");
	assert.equal(formatTokens(1200), "1.2k");
	assert.equal(formatTokens(14_200), "14.2k");
	assert.equal(formatTokens(128_000), "128k");
	assert.equal(formatTokens(999_999), "1000k");
	assert.equal(formatTokens(1_049_000), "1049k");
	assert.equal(formatTokens(1_000_000), "1.0M");
	assert.equal(formatTokens(1_500_000), "1.5M");
});

test("formatTokens: некорректные и отрицательные значения дают 0", () => {
	assert.equal(formatTokens(-1), "0");
	assert.equal(formatTokens(-0.5), "0");
	assert.equal(formatTokens(Number.NaN), "0");
	assert.equal(formatTokens(Number.POSITIVE_INFINITY), "0");
	assert.equal(formatTokens(Number.NEGATIVE_INFINITY), "0");
});

test("formatContext: used / limit context без процентов", () => {
	const line = formatContext(14_200, 1_049_000);
	assert.equal(line, "14.2k / 1049k context");
	assert.ok(!line.includes("%"));
	assert.equal(formatContext(850, 128_000), "850 / 128k context");
	assert.equal(formatContext(0, 1_000_000), "0 / 1.0M context");
});

test("formatContext: неизвестный лимит даёт прочерк", () => {
	for (const limit of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
		const line = formatContext(1000, limit);
		assert.equal(line, "—");
		assert.ok(!line.includes("%"));
	}
});

test("contextPercent по-прежнему считает процент для бара", () => {
	assert.equal(contextPercent(14_200, 1_049_000), 1);
	assert.equal(contextPercent(50, 100), 50);
	assert.equal(contextPercent(10, 0), undefined);
});
