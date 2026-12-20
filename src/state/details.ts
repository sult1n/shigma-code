/**
 * Compaction of `tool_result.details` before it is retained in `UiState`.
 *
 * omp attaches a full execution trace (often hundreds of KB per bash call) and
 * other write-only payloads to details. The transcript only reads a small set
 * of fields, so keeping the whole object for every historical tool call wastes
 * tens of megabytes on long sessions.
 */
const KEEP_KEYS = new Set([
	"diff",
	"diffStats",
	"stats",
	"changes",
	"patch",
	"unified",
	"async",
	"toolCommands",
	"cancelled",
	"answers",
	"notes",
	"data",
	"phases",
	"todoPhases",
	"progress",
	"results",
	"totalDurationMs",
	"jobs",
	"agents",
	"before",
	"tokensBefore",
	"after",
	"tokensAfter",
	"aborted",
	"skipped",
	"error",
	"summary",
	"shortSummary",
	"mode",
	"method",
	"firstKeptEntryId",
	"exitCode",
	"op",
	"firstChangedLine",
	"path",
	"resolvedPath",
	"mediaPath",
]);

const MAX_STRING = 64 * 1024;
const MAX_DIFF = 256 * 1024;
const MAX_ITEMS = 200;

function trimString(value: string, limit: number): string {
	return value.length > limit ? `${value.slice(0, limit)}\n… [truncated ${value.length - limit} chars]` : value;
}

function compactNested(value: unknown, depth: number): unknown {
	if (typeof value === "string") return trimString(value, 8 * 1024);
	if (typeof value !== "object" || value === null) return value;
	if (depth > 4) return undefined;
	if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((entry) => compactNested(entry, depth + 1));
	const out: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, MAX_ITEMS)) {
		const compacted = compactNested(entry, depth + 1);
		if (compacted !== undefined) out[key] = compacted;
	}
	return out;
}

export function compactToolDetails(details: unknown): unknown {
	if (details === undefined || details === null || typeof details !== "object" || Array.isArray(details)) return details;
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(details as Record<string, unknown>)) {
		if (!KEEP_KEYS.has(key)) continue;
		if (typeof value === "string") {
			out[key] = trimString(value, key === "diff" || key === "patch" || key === "unified" ? MAX_DIFF : MAX_STRING);
		} else if (Array.isArray(value)) {
			out[key] = value.slice(0, MAX_ITEMS).map((entry) => compactNested(entry, 1));
		} else if (value && typeof value === "object") {
			out[key] = compactNested(value, 1);
		} else if (value !== undefined) {
			out[key] = value;
		}
	}
	return out;
}
