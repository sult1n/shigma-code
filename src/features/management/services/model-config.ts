/**
 * User-defined omp models (`models.yml`, with `models.json` as legacy fallback).
 *
 * omp resolves provider apiKey strings as a literal, an environment variable
 * name, or `!command`, so the form can store any of those verbatim.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type ModelConfigEntry = {
	provider: string;
	id: string;
	name?: string;
	baseUrl?: string;
	contextWindow?: number;
	reasoning?: boolean;
};

export type AddModelInput = {
	provider: string;
	id: string;
	/** Only needed when the provider does not exist yet. */
	baseUrl?: string;
	/** Literal, env name, or !command. Only needed for a new provider. */
	apiKey?: string;
	contextWindow?: number;
	reasoning?: boolean;
};

export function defaultAgentDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
	return env.PI_CODING_AGENT_DIR ?? join(home, ".omp", "agent");
}

export function defaultModelsPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
	return join(defaultAgentDir(env, home), "models.yml");
}

function unquote(value: string): string {
	const trimmed = value.trim();
	if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
		try {
			return JSON.parse(trimmed) as string;
		} catch {
			return trimmed.slice(1, -1);
		}
	}
	if (trimmed.startsWith("'") && trimmed.endsWith("'")) return trimmed.slice(1, -1).replace(/''/g, "'");
	return trimmed.replace(/\s+#.*$/, "").trim();
}

function quote(value: string): string {
	return JSON.stringify(value);
}

type ProviderBlock = { start: number; end: number };

function findProvidersLine(lines: string[]): number {
	return lines.findIndex((line) => /^providers:\s*(?:#.*)?$/.test(line));
}

function findProvider(lines: string[], provider: string): ProviderBlock | undefined {
	const providers = findProvidersLine(lines);
	if (providers < 0) return undefined;
	for (let index = providers + 1; index < lines.length; index += 1) {
		const line = lines[index]!;
		if (!line.trim() || line.trim().startsWith("#")) continue;
		if (!/^\s/.test(line)) break;
		const match = /^  ([^#\s].*?):\s*(?:#.*)?$/.exec(line);
		if (!match) continue;
		if (unquote(match[1]!) !== provider) continue;
		let end = lines.length;
		for (let next = index + 1; next < lines.length; next += 1) {
			const candidate = lines[next]!;
			if (!candidate.trim() || candidate.trim().startsWith("#")) continue;
			if (/^  [^\s#]/.test(candidate) || /^\S/.test(candidate)) {
				end = next;
				break;
			}
		}
		return { start: index, end };
	}
	return undefined;
}

type ModelsSection = { line: number; inlineEmpty: boolean };

function findModelsSection(lines: string[], block: ProviderBlock): ModelsSection | undefined {
	for (let index = block.start + 1; index < block.end; index += 1) {
		const line = lines[index]!;
		if (/^    models:\s*(?:#.*)?$/.test(line)) return { line: index, inlineEmpty: false };
		if (/^    models:\s*\[\s*\]\s*(?:#.*)?$/.test(line)) return { line: index, inlineEmpty: true };
	}
	return undefined;
}

type ModelItem = { start: number; end: number; id: string };

function modelItems(lines: string[], block: ProviderBlock, section: ModelsSection): ModelItem[] {
	const items: ModelItem[] = [];
	let index = section.line + 1;
	while (index < block.end) {
		const line = lines[index]!;
		if (!line.trim() || line.trim().startsWith("#")) {
			index += 1;
			continue;
		}
		const itemMatch = /^(\s*)-\s+(.*)$/.exec(line);
		if (!itemMatch || itemMatch[1]!.length <= 4) {
			index += 1;
			continue;
		}
		const itemIndent = itemMatch[1]!.length;
		const start = index;
		let end = block.end;
		for (let next = start + 1; next < block.end; next += 1) {
			const candidate = lines[next]!;
			if (!candidate.trim() || candidate.trim().startsWith("#")) continue;
			const nested = /^(\s*)-\s+/.exec(candidate);
			if (nested && nested[1]!.length === itemIndent) {
				end = next;
				break;
			}
			if (/^\s*/.exec(candidate)![0].length <= 4) {
				end = next;
				break;
			}
		}
		let id = "";
		for (let cursor = start; cursor < end; cursor += 1) {
			const match = /^\s*(?:-\s+)?id:\s*(.*)$/.exec(lines[cursor]!);
			if (match) {
				id = unquote(match[1]!);
				break;
			}
		}
		if (id) items.push({ start, end, id });
		index = end;
	}
	return items;
}

function newModelLines(id: string, input: AddModelInput, indent: number): string[] {
	const pad = " ".repeat(indent);
	return [
		`${pad}- id: ${quote(id)}`,
		`${pad}  name: ${quote(id)}`,
		`${pad}  reasoning: ${input.reasoning === false ? "false" : "true"}`,
		...(input.contextWindow !== undefined && input.contextWindow > 0
			? [`${pad}  contextWindow: ${input.contextWindow}`]
			: []),
	];
}

function newProviderLines(provider: string, input: AddModelInput): string[] {
	return [
		`  ${quote(provider)}:`,
		`    name: ${quote(provider)}`,
		`    baseUrl: ${quote(input.baseUrl!.trim())}`,
		"    api: openai-completions",
		`    apiKey: ${quote(input.apiKey!.trim())}`,
		"    models:",
		...newModelLines(input.id.trim(), input, 6),
	];
}

function readText(path: string): string | undefined {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
}

function writeAtomic(path: string, content: string): void {
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
	writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
	renameSync(tmp, path);
}

function readJsonModels(path: string): Record<string, unknown> | undefined {
	const text = readText(path);
	if (!text) return undefined;
	try {
		const parsed = JSON.parse(text) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}

function jsonProviders(document: Record<string, unknown> | undefined): Record<string, unknown> {
	const providers = document?.providers;
	return providers && typeof providers === "object" && !Array.isArray(providers)
		? (providers as Record<string, unknown>)
		: {};
}

function jsonModels(provider: Record<string, unknown>): Record<string, unknown>[] {
	return Array.isArray(provider.models)
		? provider.models.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object")
		: [];
}

export class ModelConfigStore {
	readonly path: string;
	readonly jsonPath: string;

	constructor(path = defaultModelsPath()) {
		this.path = path;
		this.jsonPath = join(dirname(path), "models.json");
	}

	/** True when this provider/model is declared in a user config file. */
	has(provider: string, id: string): boolean {
		const yaml = readText(this.path);
		if (yaml) {
			const lines = yaml.split("\n");
			const block = findProvider(lines, provider);
			const section = block ? findModelsSection(lines, block) : undefined;
			if (block && section && modelItems(lines, block, section).some((item) => item.id === id)) return true;
		}
		const document = readJsonModels(this.jsonPath);
		const entry = jsonProviders(document)[provider];
		if (entry && typeof entry === "object") {
			return jsonModels(entry as Record<string, unknown>).some((model) => model.id === id);
		}
		return false;
	}

	list(): ModelConfigEntry[] {
		const out: ModelConfigEntry[] = [];
		const yaml = readText(this.path);
		if (yaml) {
			const lines = yaml.split("\n");
			const providersLine = findProvidersLine(lines);
			if (providersLine >= 0) {
				for (let index = providersLine + 1; index < lines.length; index += 1) {
					const match = /^  ([^#\s].*?):\s*(?:#.*)?$/.exec(lines[index]!);
					if (!match) continue;
					const provider = unquote(match[1]!);
					const block = findProvider(lines, provider);
					const section = block ? findModelsSection(lines, block) : undefined;
					if (!block || !section) continue;
					const baseUrl = lines
						.slice(block.start, block.end)
						.map((line) => /^\s*baseUrl:\s*(.*)$/.exec(line)?.[1])
						.find(Boolean);
					for (const item of modelItems(lines, block, section)) {
						out.push({ provider, id: item.id, baseUrl: baseUrl ? unquote(baseUrl) : undefined });
					}
				}
			}
		}
		const document = readJsonModels(this.jsonPath);
		for (const [provider, value] of Object.entries(jsonProviders(document))) {
			if (!value || typeof value !== "object") continue;
			for (const model of jsonModels(value as Record<string, unknown>)) {
				if (typeof model.id !== "string") continue;
				if (out.some((entry) => entry.provider === provider && entry.id === model.id)) continue;
				out.push({
					provider,
					id: model.id,
					name: typeof model.name === "string" ? model.name : undefined,
					contextWindow: typeof model.contextWindow === "number" ? model.contextWindow : undefined,
					reasoning: typeof model.reasoning === "boolean" ? model.reasoning : undefined,
				});
			}
		}
		return out;
	}

	add(input: AddModelInput): ModelConfigEntry {
		const provider = input.provider.trim();
		const id = input.id.trim();
		if (!provider) throw new Error("provider is required");
		if (!id) throw new Error("model id is required");
		if (input.contextWindow !== undefined && (!Number.isInteger(input.contextWindow) || input.contextWindow <= 0)) {
			throw new Error("contextWindow must be a positive integer");
		}
		if (this.has(provider, id)) throw new Error(`model already exists: ${provider}/${id}`);

		const text = readText(this.path) ?? "";
		const lines = text.length > 0 ? text.replace(/\n$/, "").split("\n") : [];
		const block = findProvider(lines, provider);
		if (block) {
			const section = findModelsSection(lines, block);
			if (!section) {
				const insert = block.end;
				lines.splice(insert, 0, "    models:", ...newModelLines(id, input, 6));
				writeAtomic(this.path, `${lines.join("\n")}\n`);
				return { provider, id };
			}
			if (section.inlineEmpty) lines[section.line] = "    models:";
			const items = modelItems(lines, block, section);
			const insert = items.length > 0 ? items[items.length - 1]!.end : section.line + 1;
			lines.splice(insert, 0, ...newModelLines(id, input, 6));
			writeAtomic(this.path, `${lines.join("\n")}\n`);
			return { provider, id };
		}

		const baseUrl = input.baseUrl?.trim();
		const apiKey = input.apiKey?.trim();
		if (!baseUrl) throw new Error("baseUrl is required for a new provider");
		if (!/^https?:\/\//i.test(baseUrl)) throw new Error("baseUrl must start with http:// or https://");
		if (!apiKey) throw new Error("apiKey is required for a new provider");

		if (findProvidersLine(lines) < 0) {
			if (lines.some((line) => line.trim())) lines.push("");
			lines.push("providers:");
		}
		if (lines.length > 0 && lines[lines.length - 1]!.trim()) lines.push("");
		lines.push(...newProviderLines(provider, { ...input, baseUrl, apiKey }));
		writeAtomic(this.path, `${lines.join("\n")}\n`);
		return { provider, id };
	}

	/** Remove a user model from models.yml, falling back to models.json. */
	remove(provider: string, id: string): "yaml" | "json" {
		const text = readText(this.path);
		if (text) {
			const lines = text.replace(/\n$/, "").split("\n");
			const block = findProvider(lines, provider);
			const section = block ? findModelsSection(lines, block) : undefined;
			if (block && section) {
				const item = modelItems(lines, block, section).find((entry) => entry.id === id);
				if (item) {
					lines.splice(item.start, item.end - item.start);
					const nextBlock = findProvider(lines, provider);
					const nextSection = nextBlock ? findModelsSection(lines, nextBlock) : undefined;
					if (nextBlock && nextSection && modelItems(lines, nextBlock, nextSection).length === 0) {
						lines[nextSection.line] = "    models: []";
					}
					writeAtomic(this.path, `${lines.join("\n")}\n`);
					return "yaml";
				}
			}
		}

		const document = readJsonModels(this.jsonPath);
		const providers = jsonProviders(document);
		const entry = providers[provider];
		if (entry && typeof entry === "object") {
			const record = entry as Record<string, unknown>;
			const models = jsonModels(record);
			const next = models.filter((model) => model.id !== id);
			if (next.length !== models.length) {
				record.models = next;
				writeAtomic(this.jsonPath, `${JSON.stringify(document, null, "\t")}\n`);
				return "json";
			}
		}
		throw new Error(`built-in model: ${provider}/${id} is not in models.yml`);
	}
}
