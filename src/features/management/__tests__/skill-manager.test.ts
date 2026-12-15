import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	SkillManager,
	forgetLearnedSkill,
	formatLearnedSkills,
	formatSkillList,
	parseSkillList,
	type SkillCommandResult,
} from "../services/skill-manager.ts";

function result(stdout = "", code = 0, stderr = ""): SkillCommandResult {
	return { code, stdout, stderr };
}

test("skills: list JSON и формат строк", () => {
	const parsed = parseSkillList(
		JSON.stringify({
			skills: [
				{ name: "add-mcp", description: "Add MCP", filePath: "/home/u/.omp/agent/skills/add-mcp/SKILL.md", source: "native:user" },
				{ name: "learned-one", description: "Learned", source: "omp-managed:user", hide: true },
			],
			warnings: ["warning"],
		}),
	);
	assert.equal(parsed.skills.length, 2);
	assert.equal(parsed.warnings[0], "warning");
	assert.ok(formatSkillList(parsed.skills).some((line) => line.includes("add-mcp [native:user] — Add MCP")));
	assert.ok(formatSkillList(parsed.skills).some((line) => line.includes("learned-one [omp-managed:user] (hidden from model)")));
	assert.match(formatLearnedSkills(parsed.skills, "/agent")[0]!, /Learned skills/);
	assert.equal(formatLearnedSkills(parsed.skills, "/agent").length, 2);
});

test("skills: search/install/update/uninstall вызывают omp skill и дают отчёт", async () => {
	const calls: string[][] = [];
	const manager = new SkillManager({
		cwd: "/app",
		agentDir: "/agent",
		runner: async (args) => {
			calls.push([...args]);
			return args[1] === "install" ? result("", 1, "script prompt failed") : result("ok");
		},
	});
	const search = await manager.search("postgres tools");
	assert.deepEqual(calls[0], ["skill", "search", "postgres tools"]);
	assert.equal(search.lines[0], "ok");
	assert.equal(search.ok, true);

	const install = await manager.install(["@alice/pdf", "-y"]);
	assert.deepEqual(calls[1], ["skill", "install", "@alice/pdf", "-y"]);
	assert.equal(install.ok, false);
	assert.equal(install.restart, undefined, "failed mutation does not restart RPC");
	assert.match(install.lines.join("\n"), /script prompt failed/);

	const update = await manager.update([]);
	assert.deepEqual(calls[2], ["skill", "update"]);
	assert.equal(update.restart, true);
});

test("skills: installed/learned читают omp skill list", async () => {
	const runner = async () =>
		result(
			JSON.stringify({
				skills: [
					{ name: "a", description: "Authored", source: "native:user" },
					{ name: "b", description: "Registry", source: "skillshare:project" },
					{ name: "c", description: "Learned", source: "omp-managed:user" },
				],
			}),
		);
	const manager = new SkillManager({ cwd: "/app", agentDir: "/agent", runner });
	const installed = await manager.installed();
	assert.equal(installed.ok, true);
	assert.ok(installed.lines.some((line) => line.includes("b [skillshare:project]")));
	const learned = await manager.learned();
	assert.equal(learned.lines.length, 2);
	assert.ok(learned.lines[1]!.includes("c"));
});

test("skills: forget удаляет только managed-скилл", () => {
	const root = mkdtempSync(join(tmpdir(), "shigma-skill-forget-"));
	try {
		const managed = join(root, "managed-skills", "learned-one");
		mkdirSync(managed, { recursive: true });
		writeFileSync(join(managed, "SKILL.md"), "---\nname: learned-one\n---\nbody\n");
		assert.match(forgetLearnedSkill("learned-one", root), /Forgot learned skill/);
		assert.throws(() => readFileSync(join(managed, "SKILL.md"), "utf8"));
		assert.throws(() => forgetLearnedSkill("../authored", root), /Invalid learned skill name/);
		assert.throws(() => forgetLearnedSkill("missing", root), /does not exist/);

		const target = join(root, "target");
		mkdirSync(target);
		const link = join(root, "managed-skills", "link");
		symlinkSync(target, link);
		assert.throws(() => forgetLearnedSkill("link", root), /symlinked/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
