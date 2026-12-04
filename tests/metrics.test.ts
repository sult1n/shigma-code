import assert from "node:assert/strict";
import test from "node:test";
import {
	agentNameFor,
	cachePercent,
	contextBar,
	contextBarTone,
	contextPercent,
	formatContext,
	formatCost,
	formatDuration,
	formatRate,
	tokensPerSecond,
} from "../src/state/metrics.ts";

test("tok/s по output-токенам и времени стриминга", () => {
	assert.equal(Math.round(tokensPerSecond(184, 4800)! * 10) / 10, 38.3);
	assert.equal(Math.round(tokensPerSecond(1000, 2000)!), 500);
	assert.equal(tokensPerSecond(10, 0), undefined);
	assert.equal(tokensPerSecond(Number.NaN, 100), undefined);
});

test("formatRate и formatDuration", () => {
	assert.equal(formatRate(38.33), "38.3 tok/s");
	assert.equal(formatRate(120), "120 tok/s");
	assert.equal(formatRate(undefined), "—");
	assert.equal(formatDuration(4800), "4.8s");
	assert.equal(formatDuration(240), "240ms");
	assert.equal(formatDuration(125_000), "2m 5s");
});

test("контекст в процентах", () => {
	assert.equal(contextPercent(23_000, 128_000), 18);
	assert.equal(contextPercent(500_000, 128_000), 100);
	assert.equal(contextPercent(1, 0), undefined);
	assert.equal(formatContext(64_000, 128_000), "64k / 128k context");
});

test("кэш, стоимость и бар контекста", () => {
	assert.equal(cachePercent(10112, 17), 100);
	assert.equal(cachePercent(50, 50), 50);
	assert.equal(cachePercent(0, 0), undefined);
	assert.equal(formatCost(0.0000794), "$0.0001");
	assert.equal(formatCost(0.5), "$0.500");
	assert.equal(formatCost(1.234), "$1.23");
	assert.equal(formatCost(undefined), "$0.00");

	// 0% — пусто; 1% — одна ячейка, но не «весь бар».
	assert.equal(contextBar(0, 12).bar, "░░░░░░░░░░░░");
	assert.equal(contextBar(1, 12).filled, 1);
	assert.equal(contextBar(1, 12).bar, "▓░░░░░░░░░░░");
	assert.equal(contextBar(0.9, 12).filled, 1);
	assert.equal(contextBar(50).filled, 6);
	assert.equal(contextBar(100).bar, "▓▓▓▓▓▓▓▓▓▓▓▓");
	assert.equal(contextBarTone(20), "accent");
	assert.equal(contextBarTone(70), "warn");
	assert.equal(contextBarTone(90), "error");
});

test("имя агента в футере: основной или активный субагент", () => {
	assert.equal(agentNameFor([]), "shigma code");
	assert.equal(agentNameFor([{ name: "explore", status: "done" }]), "shigma code");
	assert.equal(agentNameFor([{ name: "explore", status: "running" }]), "explore");
	assert.equal(agentNameFor([{ name: "explore", status: "done" }, { name: "reviewer", status: "running" }]), "reviewer");
});
