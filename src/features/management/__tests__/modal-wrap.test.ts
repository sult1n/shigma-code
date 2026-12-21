import assert from "node:assert/strict";
import test from "node:test";
import type { KeyEvent } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { DEFAULT_THEME_TOKENS } from "../types.ts";
import { SkillsOutputModal } from "../ui/skills-output.ts";
import { ModalPicker } from "../ui/modal-picker.ts";
import { BtwModal } from "../ui/btw-modal.ts";
import { setSheetHost } from "../ui/sheet.ts";
import { LogsModal } from "../../resilience/ui/logs-modal.ts";
import { DEFAULT_THEME as RESILIENCE_THEME } from "../../resilience/types.ts";
import type { BtwHistoryRecord } from "../types.ts";

function key(name: string): KeyEvent {
	return { name, sequence: "", ctrl: false, meta: false, option: false, shift: false } as KeyEvent;
}

const OBJECTIVE =
	"Задача — привести shigma code к паритету по фичам с omp. Фичи пили по мере сложности — сначала handlers, потом MCP tools и transcript wrapping; тестируй сделанное на реальном omp бекенде, если проблем нет, переходи к следующим по сложности фичам.";

test("SkillsOutputModal: long Goal objective wraps into multiple readable lines and scrolls", async () => {
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 76, height: 24 });
	setSheetHost(undefined);
	try {
		const modal = new SkillsOutputModal(renderer, DEFAULT_THEME_TOKENS, {
			title: "Goal",
			lines: [
				`Objective: ${OBJECTIVE}`,
				"Status: active",
				"Tokens: 0 (no budget)",
				"Time spent: 0s",
			],
			footerRight: "/goal",
		});
		await renderOnce();
		const frame = captureCharFrame();
		const flat = frame.replace(/\s+/g, " ");
		assert.ok(flat.includes(`Objective: ${OBJECTIVE}`), frame);
		assert.ok(!frame.includes("…"), frame);
		assert.ok(!frame.includes("..."), frame);

		const longObjective = `${OBJECTIVE} `.repeat(5).trim();
		modal.setLines([
			`Objective: ${longObjective}`,
			"Status: active",
			"Tokens: 0 (no budget)",
			"Time spent: 0s",
		]);
		await renderOnce();
		const before = captureCharFrame();
		assert.ok(before.includes("Objective:"));
		assert.ok(!before.includes("Time spent:"), "long objective should overflow the viewport");
		modal.handleKey(key("pagedown"));
		modal.handleKey(key("pagedown"));
		modal.handleKey(key("pagedown"));
		modal.handleKey(key("pagedown"));
		await renderOnce();
		const after = captureCharFrame();
		assert.ok(after.includes("Time spent: 0s"), after);
		modal.handleKey(key("home"));
		await renderOnce();
		assert.ok(captureCharFrame().includes("Objective:"));
		modal.dismiss();
	} finally {
		setSheetHost(undefined);
		await dispose();
	}
});

test("LogsModal: long log entries wrap instead of truncating and scroll by visual lines", async () => {
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 80, height: 30 });
	setSheetHost(undefined);
	try {
		const tail = "END_OF_LONG_LOG_ENTRY";
		const modal = new LogsModal(renderer, RESILIENCE_THEME, {
			entries: [
				{ at: 0, level: "error", text: `RPC failure ${"details ".repeat(30)}${tail}` },
				{ at: 1000, level: "info", text: "short line" },
			],
			maxVisible: 4,
		});
		await renderOnce();
		const first = captureCharFrame();
		assert.ok(first.includes("RPC failure"), first);
		assert.ok(!first.includes("…"), first);
		modal.handleKey(key("end"));
		await renderOnce();
		const last = captureCharFrame();
		assert.ok(last.includes(tail), last);
		assert.ok(last.includes("short line"), last);
		assert.ok(!last.includes("…"), last);
		modal.close();
	} finally {
		setSheetHost(undefined);
		await dispose();
	}
});

test("ModalPicker: long row descriptions and keyed preview values wrap fully", async () => {
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 120, height: 30 });
	setSheetHost(undefined);
	try {
		const tail = "tail_of_long_command_argument";
		const picker = new ModalPicker(renderer, DEFAULT_THEME_TOKENS, {
			title: "MCP",
			split: true,
			items: [
				{
					id: "srv",
					title: "server",
					description: `descriptions stay readable ${tail}`,
				},
			],
			preview: () => ({
				title: "server",
				lines: [
					{ key: "Command", value: `omp --mode rpc-ui --endpoint https://very.long.example/${"segment/".repeat(12)}${tail}`, color: "muted" },
					{ key: "Tools", value: "2" },
				],
			}),
			onActivate() {},
			onCancel() {},
			height: 16,
		});
		await renderOnce();
		const frame = captureCharFrame();
		const left = frame
			.split("\n")
			.map((line) => line.split("│")[0] ?? "")
			.join(" ")
			.replace(/\s+/g, " ");
		const right = frame
			.split("\n")
			.map((line) => {
				const divider = line.indexOf("│");
				return divider >= 0 ? line.slice(divider + 1) : "";
			})
			.join("")
			.replace(/\s+/g, "");
		assert.ok(left.includes(`descriptions stay readable ${tail}`), frame);
		assert.ok(right.includes(tail), frame);
		assert.ok(frame.includes("Command"), frame);
		assert.ok(!frame.includes("…"), frame);
		picker.dismiss();
	} finally {
		setSheetHost(undefined);
		await dispose();
	}
});

test("BtwModal: long answer URL wraps without ellipsis", async () => {
	const { renderer, renderOnce, captureCharFrame, dispose } = await createTestRenderer({ width: 60, height: 24 });
	setSheetHost(undefined);
	try {
		const tail = "final_segment_of_url";
		const record: BtwHistoryRecord = {
			id: "r1",
			question: "Show the URL",
			answer: `See https://example.com/${"path/".repeat(20)}${tail} for details.`,
			status: "complete",
			createdAt: 1,
			updatedAt: 1,
			leafId: null,
		};
		const modal = new BtwModal(renderer, DEFAULT_THEME_TOKENS, {
			record,
			onCancel() {},
			onClose() {},
			onCopy() {},
			onFollowUp() {},
		});
		await renderOnce();
		const frame = captureCharFrame();
		assert.ok(frame.includes("Show the URL"), frame);
		assert.ok(!frame.includes("…"), frame);
		modal.handleKey(key("end"));
		await renderOnce();
		assert.ok(captureCharFrame().replace(/\s+/g, " ").includes(tail), captureCharFrame());
		modal.dismiss();
	} finally {
		setSheetHost(undefined);
		await dispose();
	}
});
