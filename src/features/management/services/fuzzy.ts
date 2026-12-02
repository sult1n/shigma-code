/**
 * Fuzzy-поиск без зависимостей: subsequence-matching с бонусами за префикс,
 * границу слова и подряд идущие символы. Регистронезависимый.
 */

export type FuzzyResult<T> = { item: T; score: number; positions: number[] };

/** Возвращает score или null, если query не является подпоследовательностью text. */
export function fuzzyScore(query: string, text: string): number | null {
	const q = query.trim();
	if (q.length === 0) return 0;
	const needle = q.toLowerCase();
	const haystack = text.toLowerCase();
	if (needle.length > haystack.length) return null;

	// Быстрый путь: точное вхождение.
	const direct = haystack.indexOf(needle);
	if (direct >= 0) {
		let score = 1000 - direct * 2 - (haystack.length - needle.length);
		if (direct === 0) score += 250;
		else if (isBoundary(haystack, direct)) score += 120;
		return score;
	}

	let score = 0;
	let hi = 0;
	let previous = -2;
	for (let qi = 0; qi < needle.length; qi += 1) {
		const ch = needle[qi]!;
		const found = haystack.indexOf(ch, hi);
		if (found < 0) return null;
		score += 10;
		if (found === hi) score += 15; // подряд
		if (found === 0 || isBoundary(haystack, found)) score += 20;
		if (previous >= 0 && found === previous + 1) score += 10;
		score -= Math.min(12, found - hi); // штраф за пропуск
		previous = found;
		hi = found + 1;
	}
	score -= haystack.length * 0.15;
	return score;
}

function isBoundary(text: string, index: number): boolean {
	if (index === 0) return true;
	const char = text[index - 1]!;
	return char === "/" || char === "\\" || char === "." || char === "-" || char === "_" || char === " " || char === ":";
}

/** Фильтр + сортировка по убыванию score; при равенстве сохраняется исходный порядок. */
export function fuzzyRank<T>(items: readonly T[], query: string, textOf: (item: T) => string, limit?: number): FuzzyResult<T>[] {
	const results: FuzzyResult<T>[] = [];
	for (const item of items) {
		const text = textOf(item);
		const score = fuzzyScore(query, text);
		if (score === null) continue;
		results.push({ item, score, positions: [] });
	}
	results.sort((a, b) => b.score - a.score);
	return limit === undefined ? results : results.slice(0, limit);
}

/** Совпадение всех токенов (AND), как в поиске /tree. */
export function fuzzyAllTokens(query: string, text: string): boolean {
	const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
	if (tokens.length === 0) return true;
	const haystack = text.toLowerCase();
	return tokens.every((token) => fuzzyScore(token, haystack) !== null);
}
