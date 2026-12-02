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
