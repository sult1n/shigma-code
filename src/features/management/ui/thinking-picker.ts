/**
 * Reusable `/thinking` picker and level validation.
 *
 * The picker is intentionally plain English and uses no italics: levels are
 * resolved from the session state, then from the current model row, and only
 * then fall back to the static list below.
 */
import type { CliRenderer } from "@opentui/core";
import type {
	ConfiguredThinkingLevel,
	ModelPickerResult,
	ModelPickerRow,
	OmpSessionState,
	PickerItem,
	ThemeTokens,
} from "../types.ts";
import { ModalPicker } from "./modal-picker.ts";

/** Safe list used when neither the session nor the model catalog is usable. */
export const THINKING_FALLBACK_LEVELS: ConfiguredThinkingLevel[] = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
	"auto",
];

export type ThinkingLevelActions = {
	getState(): Promise<OmpSessionState>;
	getModelPicker(query?: string, limit?: number): Promise<ModelPickerResult>;
};

export type ThinkingPickerOptions = {
	title?: string;
	levels: readonly ConfiguredThinkingLevel[];
	current?: string;
	onSelect(level: ConfiguredThinkingLevel): void;
	onClose?(): void;
};

/** Remove duplicates while keeping the first occurrence's position. */
function dedupeLevels(levels: readonly unknown[]): ConfiguredThinkingLevel[] {
	const seen = new Set<string>();
	const result: ConfiguredThinkingLevel[] = [];
	for (const value of levels) {
		if (typeof value !== "string") continue;
		const level = value.trim();
		if (!level || seen.has(level)) continue;
		seen.add(level);
		result.push(level as ConfiguredThinkingLevel);
	}
	return result;
}

function modelReference(model: OmpSessionState["model"]): { provider?: string; id?: string } | undefined {
	if (typeof model === "string") {
		const trimmed = model.trim();
		if (!trimmed) return undefined;
		const slash = trimmed.indexOf("/");
		if (slash > 0) return { provider: trimmed.slice(0, slash), id: trimmed.slice(slash + 1) };
		return { id: trimmed };
	}
	if (model && typeof model === "object") {
		return {
			provider: typeof model.provider === "string" ? model.provider : undefined,
			id: typeof model.id === "string" ? model.id : undefined,
		};
	}
	return undefined;
}

function rowMatchesModel(row: ModelPickerRow, model: OmpSessionState["model"]): boolean {
	const reference = modelReference(model);
	if (!reference) return false;
	if (reference.id && row.id !== reference.id) return false;
	if (reference.provider && row.provider !== reference.provider) return false;
	return Boolean(reference.id || reference.provider);
}

/**
 * Resolve the available thinking levels without ever throwing:
 * 1. `getState().thinkingLevels` when non-empty;
 * 2. the current row from `getModelPicker()` (or the row matching `state.model`);
 * 3. `THINKING_FALLBACK_LEVELS`.
 */
export async function loadThinkingLevels(actions: ThinkingLevelActions): Promise<ConfiguredThinkingLevel[]> {
	let state: OmpSessionState | undefined;
	try {
		state = await actions.getState();
	} catch {
		state = undefined;
	}

	if (state) {
		const fromState = dedupeLevels(Array.isArray(state.thinkingLevels) ? state.thinkingLevels : []);
		if (fromState.length > 0) return fromState;
	}

	try {
		const result = await actions.getModelPicker();
		const rows = Array.isArray(result?.rows) ? result.rows.filter((row): row is ModelPickerRow => Boolean(row)) : [];
		const preferred = rows.filter((row) => row.current === true);
		const matching = state ? rows.filter((row) => rowMatchesModel(row, state.model)) : [];
		for (const row of [...preferred, ...matching]) {
			const levels = dedupeLevels(Array.isArray(row.thinking) ? row.thinking : []);
			if (levels.length > 0) return levels;
		}
	} catch {
		// Fall through to the static list.
	}

	return [...THINKING_FALLBACK_LEVELS];
}

/** Validate a user-provided level (trimmed and case-insensitive). */
export function validateThinkingLevel(
	value: string,
	levels: readonly string[],
): { ok: true; level: string } | { ok: false; message: string } {
	const original = value.trim();
	const normalized = original.toLowerCase();
	const allowed = levels.filter((level) => typeof level === "string");
	if (allowed.some((level) => level.toLowerCase() === normalized)) {
		return { ok: true, level: normalized };
	}
	return {
		ok: false,
		message: `Invalid thinking level "${original}". Allowed: ${allowed.join(", ")}`,
	};
}

/** Current configured level, preferring the `auto`-capable field. */
export function currentThinkingLevel(state: OmpSessionState): string | undefined {
	const configured = state.configuredThinkingLevel;
	if (typeof configured === "string" && configured.trim()) return configured.trim();
	const level = state.thinkingLevel;
	if (typeof level === "string" && level.trim()) return level.trim();
	return undefined;
}

/** Pure item builder, also useful for tests without a renderer. */
export function thinkingPickerItems(
	levels: readonly ConfiguredThinkingLevel[],
	current?: string,
): PickerItem[] {
	return levels.map((level) => {
		const isCurrent = level === current;
		return {
			id: `thinking:${level}`,
			title: level,
			current: isCurrent,
			badge: isCurrent ? "current" : undefined,
			payload: level,
		};
	});
}

/** Modal list of thinking levels built on `ModalPicker`. */
export class ThinkingPickerModal extends ModalPicker {
	private readonly modalOptions: ThinkingPickerOptions;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: ThinkingPickerOptions) {
		const levels = dedupeLevels(options.levels);
		const currentIndex = levels.findIndex((level) => level === options.current);
		super(renderer, theme, {
			title: options.title ?? "Thinking",
			items: thinkingPickerItems(levels, options.current),
			initialIndex: currentIndex >= 0 ? currentIndex : 0,
			width: 56,
			height: 16,
			maxVisible: 12,
			showFilter: false,
			emptyText: "No thinking levels available",
			footer: "↑/↓ — select · Enter — apply · Esc — close",
			footerRight: "/thinking",
			onActivate: (item) => {
				const level = item.payload;
				if (typeof level !== "string") return;
				this.modalOptions.onSelect(level as ConfiguredThinkingLevel);
				this.dismiss();
				this.modalOptions.onClose?.();
			},
			onCancel: () => this.modalOptions.onClose?.(),
		});
		this.modalOptions = options;
	}

	get levels(): readonly ConfiguredThinkingLevel[] {
		return dedupeLevels(this.modalOptions.levels);
	}
}
