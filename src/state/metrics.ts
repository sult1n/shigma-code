/** Метрики хода: скорость по output-токенам и процент контекста. */

/** tok/s по output-токенам и времени стриминга (мс). */
export function tokensPerSecond(outputTokens: number, streamMs: number): number | undefined {
	if (!Number.isFinite(outputTokens) || !Number.isFinite(streamMs) || streamMs <= 0) return undefined;
	const rate = (outputTokens / streamMs) * 1000;
	return Number.isFinite(rate) && rate > 0 ? rate : undefined;
}

export function formatRate(rate: number | undefined): string {
	if (rate === undefined) return "—";
	return rate >= 100 ? `${Math.round(rate)} tok/s` : `${rate.toFixed(1)} tok/s`;
}

export function formatDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms < 0) return "0s";
	if (ms < 1000) return `${Math.round(ms)}ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
	const total = Math.floor(ms / 1000);
	return `${Math.floor(total / 60)}m ${total % 60}s`;
}

/** Время Thinking: всегда секунды — `0.9s`, `1.0s`, `1m 12s` (без `ms`). */
export function formatThinkingDuration(ms: number): string {
	const clamped = Number.isFinite(ms) ? Math.max(0, ms) : 0;
	if (clamped < 60_000) return `${(clamped / 1000).toFixed(1)}s`;
	const total = Math.floor(clamped / 1000);
	return `${Math.floor(total / 60)}m ${total % 60}s`;
}

/** `$HOME` → `~`; хвостовой слэш убирается. */
export function shortenHomePath(path: string, home = process.env.HOME): string {
	const trimmed = path.replace(/\/+$/, "") || path;
	if (!home) return trimmed;
	const root = home.replace(/\/+$/, "");
	if (!root) return trimmed;
	if (trimmed === root) return "~";
	return trimmed.startsWith(`${root}/`) ? `~${trimmed.slice(root.length)}` : trimmed;
}

/** Усечение середины пути с сохранением конечной папки: `…/workdir/shigma-code`. */
function truncatePathMiddle(path: string, width: number): string {
	if (path.length <= width) return path;
	if (width <= 1) return "…";
	const last = path.split("/").filter(Boolean).at(-1) ?? path;
	if (width <= 2 + last.length) {
		const room = Math.max(1, width - 2);
		const keep = room - 1;
		if (keep <= 0) return "…";
		const head = Math.ceil(keep / 2);
		const tail = Math.floor(keep / 2);
		return `…/${tail > 0 ? `${last.slice(0, head)}…${last.slice(-tail)}` : `${last.slice(0, head)}…`}`;
	}
	const parts = path.split("/").filter(Boolean);
	let best = `…/${last}`;
	for (let index = parts.length - 1; index >= 1; index -= 1) {
		const candidate = `…/${parts.slice(index).join("/")}`;
		if (candidate.length > width) break;
		best = candidate;
	}
	return best;
}

/**
 * Путь текущей директории для инфобара: полный, с `~` вместо `$HOME`.
 * На узком экране усекается середина, конечная папка остаётся.
 */
export function formatCwd(cwd: string, options: { home?: string; width?: number } = {}): string {
	const display = shortenHomePath(cwd, options.home);
	if (options.width === undefined) return display;
	return truncatePathMiddle(display, Math.max(1, Math.floor(options.width)));
}

/** Процент контекста: 0..100 или undefined, если лимит неизвестен. */
export function contextPercent(used: number, limit: number): number | undefined {
	if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) return undefined;
	return Math.max(0, Math.min(100, Math.round((used / limit) * 100)));
}

/**
 * Компактное число токенов: `850`, `1.2k`, `14.2k`, `128k`, `1049k`, `1.0M`.
 * Под 100k — один знак после запятой (без хвостового `.0`), дальше — целые k.
 */
export function formatTokens(value: number): string {
	if (!Number.isFinite(value) || value < 0) return "0";
	if (value < 1000) return `${Math.round(value)}`;
	if (value < 1_000_000) {
		const thousands = value / 1000;
		return thousands < 100 ? `${trimTokenDecimal(thousands)}k` : `${Math.round(thousands)}k`;
	}
	// 1049k из примеров контекста и 1.0M из примеров токенов пересекаются
	// на границе миллиона: ровно 1M -> 1.0M, 1M..1.05M -> привычные k
	// (например, окно 1048576 -> 1049k), дальше -> M с одним знаком.
	if (value !== 1_000_000 && value < 1_050_000) return `${Math.round(value / 1000)}k`;
	return `${(value / 1_000_000).toFixed(1)}M`;
}

function trimTokenDecimal(value: number): string {
	const rounded = Math.round(value * 10) / 10;
	return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

export function formatContext(used: number, limit: number): string {
	if (!Number.isFinite(limit) || limit <= 0) return "—";
	return `${formatTokens(used)} / ${formatTokens(limit)} context`;
}

/** Доля prompt-кэша: cacheRead / (input + cacheRead), в процентах. */
export function cachePercent(cacheRead: number, input: number): number | undefined {
	const total = cacheRead + input;
	if (!Number.isFinite(total) || total <= 0) return undefined;
	return Math.round((cacheRead / total) * 100);
}


/** Стоимость в долларах: $0.0001, $1.23. */
export function formatCost(cost: number | undefined): string {
	if (cost === undefined || !Number.isFinite(cost)) return "$0.00";
	if (cost >= 1) return `$${cost.toFixed(2)}`;
	if (cost >= 0.01) return `$${cost.toFixed(3)}`;
	return `$${cost.toFixed(4)}`;
}

/** 12-клеточный бар контекста. */
export function contextBar(percent: number | undefined, cells = 12): { bar: string; filled: number } {
	if (percent === undefined) return { bar: "░".repeat(cells), filled: 0 };
	const raw = Math.round((percent / 100) * cells);
	// 1% не должно выглядеть пустым: одна ячейка, но никогда не «весь бар».
	const filled = percent <= 0 ? 0 : Math.max(1, Math.min(cells, raw));
	return { bar: "▓".repeat(filled) + "░".repeat(cells - filled), filled };
}

/** Порог заполнения: accent до 60%, warn до 85%, error дальше. */
export function contextBarTone(percent: number | undefined): "accent" | "warn" | "error" {
	if (percent === undefined) return "accent";
	if (percent >= 85) return "error";
	if (percent >= 60) return "warn";
	return "accent";
}

/** Имя агента для футера: основной или активный субагент. */
export function agentNameFor(
	runningSubagents: readonly { name?: string; status?: string }[],
	fallback = "shigma code",
): string {
	const active = runningSubagents.find((agent) => (agent.status ?? "running") === "running" && agent.name);
	return active?.name ?? fallback;
}
