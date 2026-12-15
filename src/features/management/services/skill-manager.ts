/**
 * Управление скиллами omp из TUI: команды `omp skill` запускаются отдельным
 * процессом, потому что `/skills` — TUI-only команда и в RPC не объявлена.
 */
import { execFile } from "node:child_process";
import { existsSync, lstatSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type SkillCommandResult = {
	code: number;
	stdout: string;
	stderr: string;
};

export type SkillRunner = (args: readonly string[], cwd: string) => Promise<SkillCommandResult>;

export type SkillEntry = {
	name: string;
	description?: string;
	filePath?: string;
	baseDir?: string;
	source?: string;
	hide?: boolean;
};

export type SkillReport = {
	title: string;
	subtitle?: string;
	lines: string[];
	ok: boolean;
	/** После mutation нужно перезапустить RPC, чтобы omp перечитал скиллы. */
	restart?: boolean;
};

export const SKILLS_USAGE = [
	"Skill registry (skills.omp.sh) commands:",
	"  /skills search <query>                        Search the registry",
	"  /skills install <@scope/name[@range]>… [-g] [-y]  Install into this project (script skills: -y)",
	"  /skills installed                             List installed/loaded skills",
	"  /skills update [@scope/name…] [-g]            Update within the ranges in skills.json",
	"  /skills uninstall <@scope/name>… [-g]         Remove registry skills",
	"",
	"Learned (auto-learn managed) skills:",
	"  /skills learned                               Review learned skills",
	"  /skills forget <name>                         Delete a learned skill",
].join("\n");

export function resolveOmpBinary(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
	if (env.OMP_BIN) return env.OMP_BIN;
	const local = join(home, ".local", "bin", "omp");
	return existsSync(local) ? local : "omp";
}

export function resolveAgentDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
	if (env.PI_CODING_AGENT_DIR) return env.PI_CODING_AGENT_DIR;
	const profile = env.OMP_PROFILE ?? env.PI_PROFILE;
	if (profile) return join(home, ".omp", "profiles", profile, "agent");
	return join(home, ".omp", "agent");
}

export function parseSkillList(raw: string): { skills: SkillEntry[]; warnings: string[] } {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new Error("omp skill list returned invalid JSON");
	}
	const record = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
	const list = Array.isArray(record.skills) ? record.skills : [];
	const skills: SkillEntry[] = [];
	for (const item of list) {
		if (!item || typeof item !== "object") continue;
		const entry = item as Record<string, unknown>;
		if (typeof entry.name !== "string") continue;
		skills.push({
			name: entry.name,
			...(typeof entry.description === "string" ? { description: entry.description } : {}),
			...(typeof entry.filePath === "string" ? { filePath: entry.filePath } : {}),
			...(typeof entry.baseDir === "string" ? { baseDir: entry.baseDir } : {}),
			...(typeof entry.source === "string" ? { source: entry.source } : {}),
			...(typeof entry.hide === "boolean" ? { hide: entry.hide } : {}),
		});
	}
	return {
		skills,
		warnings: Array.isArray(record.warnings) ? record.warnings.filter((warning): warning is string => typeof warning === "string") : [],
	};
}

export function formatSkillList(entries: readonly SkillEntry[]): string[] {
	if (entries.length === 0) return ["No skills found."];
	const lines = [`Skills (${entries.length}):`];
	for (const entry of entries) {
		const source = entry.source ? ` [${entry.source}]` : "";
		const hidden = entry.hide ? " (hidden from model)" : "";
		lines.push(`  ${entry.name}${source}${hidden}${entry.description ? ` — ${entry.description}` : ""}`);
		if (entry.filePath) lines.push(`    ${entry.filePath}`);
	}
	return lines;
}

export function formatLearnedSkills(entries: readonly SkillEntry[], agentDir = resolveAgentDir()): string[] {
	const learned = entries.filter((entry) => entry.source?.startsWith("omp-managed:"));
	if (learned.length === 0) return [`No learned skills in ${join(agentDir, "managed-skills")}.`];
	const lines = [`Learned skills (${join(agentDir, "managed-skills")}):`];
	for (const entry of learned) {
		lines.push(`  ${entry.name} — ${entry.description || "(no description)"}`);
		if (entry.filePath) lines.push(`    ${entry.filePath}`);
	}
	return lines;
}

/** Удалить learned skill из managed-хранилища; authored skills не трогаем. */
export function forgetLearnedSkill(name: string, agentDir = resolveAgentDir()): string {
	if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) {
		throw new Error(`Invalid learned skill name "${name}"`);
	}
	const root = join(agentDir, "managed-skills");
	const path = join(root, name);
	let stat;
	try {
		stat = lstatSync(path);
	} catch {
		throw new Error(`Learned skill "${name}" does not exist`);
	}
	if (stat.isSymbolicLink()) throw new Error(`Refusing to delete symlinked skill "${name}"`);
	if (!stat.isDirectory()) throw new Error(`Learned skill "${name}" is not a directory`);
	rmSync(path, { recursive: true, force: false });
	return `Forgot learned skill "${name}".`;
}

function outputOf(result: SkillCommandResult): string[] {
	const text = `${result.stdout}\n${result.stderr}`.trim();
	return text ? text.split(/\r?\n/) : [];
}

export class SkillManager {
	private readonly cwd: string;
	private readonly runner: SkillRunner;
	private readonly agentDir: string;
	private readonly binary: string;

	constructor(options: { cwd: string; runner?: SkillRunner; agentDir?: string; binary?: string } = { cwd: process.cwd() }) {
		this.cwd = options.cwd;
		this.runner = options.runner ?? this.defaultRunner();
		this.agentDir = options.agentDir ?? resolveAgentDir();
		this.binary = options.binary ?? resolveOmpBinary();
	}

	private defaultRunner(): SkillRunner {
		return async (args, cwd) => {
			try {
				const { stdout, stderr } = await execFileAsync(this.binary, [...args], {
					cwd,
					env: { ...process.env, PI_NO_TITLE: "1" },
					timeout: 120_000,
					maxBuffer: 8 * 1024 * 1024,
				});
				return { code: 0, stdout, stderr };
			} catch (error) {
				const record = error as { code?: number | string; stdout?: string; stderr?: string; message?: string };
				return {
					code: typeof record.code === "number" ? record.code : 1,
					stdout: record.stdout ?? "",
					stderr: record.stderr ?? record.message ?? String(error),
				};
			}
		};
	}

	/** `omp skill list --json` — все загружаемые скиллы (authored, registry, learned). */
	async list(): Promise<SkillEntry[]> {
		const result = await this.runner(["skill", "list", "--json"], this.cwd);
		if (result.code !== 0) throw new Error(outputOf(result).join("\n") || `omp skill list exited ${result.code}`);
		return parseSkillList(result.stdout).skills;
	}

	private command(args: readonly string[]): Promise<SkillCommandResult> {
		return this.runner(["skill", ...args], this.cwd);
	}

	private report(title: string, result: SkillCommandResult, restart: boolean): SkillReport {
		const lines = outputOf(result);
		return {
			title,
			lines: lines.length > 0 ? lines : ["(no output)"],
			ok: result.code === 0,
			...(restart && result.code === 0 ? { restart: true } : {}),
		};
	}

	async search(query: string): Promise<SkillReport> {
		if (!query.trim()) return { title: "Skills search", lines: ["Usage: /skills search <query>"], ok: false };
		const result = await this.command(["search", query.trim()]);
		return this.report(`Skills search: ${query.trim()}`, result, false);
	}

	async install(targets: readonly string[]): Promise<SkillReport> {
		if (targets.length === 0) {
			return { title: "Skills install", lines: ["Usage: /skills install <@scope/name[@range]>… [-g] [-y]"], ok: false };
		}
		const result = await this.command(["install", ...targets]);
		return this.report("Skills install", result, true);
	}

	async update(targets: readonly string[]): Promise<SkillReport> {
		const result = await this.command(["update", ...targets]);
		return this.report("Skills update", result, true);
	}

	async uninstall(targets: readonly string[]): Promise<SkillReport> {
		if (targets.length === 0) return { title: "Skills uninstall", lines: ["Usage: /skills uninstall <@scope/name>… [-g]"], ok: false };
		const result = await this.command(["uninstall", ...targets]);
		return this.report("Skills uninstall", result, true);
	}

	async installed(): Promise<SkillReport> {
		const entries = await this.list();
		return { title: "Installed skills", lines: formatSkillList(entries), ok: true };
	}

	async learned(): Promise<SkillReport> {
		const entries = await this.list();
		return { title: "Learned skills", lines: formatLearnedSkills(entries, this.agentDir), ok: true };
	}

	forget(name: string): SkillReport {
		if (!name || /\s/.test(name)) return { title: "Skills forget", lines: ["Usage: /skills forget <name>"], ok: false };
		try {
			return { title: "Skills forget", lines: [forgetLearnedSkill(name, this.agentDir)], ok: true, restart: true };
		} catch (error) {
			return { title: "Skills forget", lines: [`Skills: ${error instanceof Error ? error.message : String(error)}`], ok: false };
		}
	}
}
