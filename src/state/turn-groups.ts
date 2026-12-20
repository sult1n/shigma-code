/** Группировка промежуточных шагов одного пользовательского хода. */
import { formatThinkingDuration, formatTokens } from "./metrics.ts";
import type {
	AssistantBlock,
	Block,
	ThinkingBlock,
	ToolBlock,
	TurnGroupBlock,
	UiState,
	UserBlock,
} from "./types.ts";

export type TurnGroupCounts = {
	thinkingMs: number;
	thinkingTokens: number;
	reads: number;
	edits: number;
	searches: number;
	commands: number;
	other: number;
	failed: number;
	tools: number;
	steps: number;
};

const SHELL_TOOLS = new Set(["bash", "shell", "exec", "powershell"]);
const READ_TOOLS = new Set(["read", "cat"]);
const EDIT_TOOLS = new Set(["edit", "write", "multiedit"]);
const SEARCH_TOOLS = new Set(["grep", "search", "rg", "glob", "find", "ls"]);
const HIDDEN_TOOLS = new Set(["ask", "ask_user_question", "todo", "todo_write", "todowrite"]);

function isTool(block: Block): block is ToolBlock {
	return block.kind === "tool";
}

function isThinking(block: Block): block is ThinkingBlock {
	return block.kind === "thinking";
}

/** Прямые `!cmd` и «Asked» не должны исчезать внутри свёрнутой группы. */
function isGroupable(block: Block): boolean {
	if (isThinking(block)) return true;
	if (!isTool(block)) return false;
	const name = block.name.toLowerCase();
	if (HIDDEN_TOOLS.has(name)) return false;
	if ((block.args as Record<string, unknown> | undefined)?.shell === true) return false;
	return true;
}

export function turnGroupToolCount(steps: readonly Block[]): number {
	return steps.filter(isTool).length;
}

export function shouldCollapseTurn(steps: readonly Block[]): boolean {
	const toolCount = turnGroupToolCount(steps);
	// Одиночный thinking или одиночный тулз оставляем как есть, но связку
	// thinking + tool сворачиваем: иначе после обрыва/ошибки в середине хода
	// такая серия остаётся развёрнутой рядом со свёрнутыми соседями.
	return steps.length >= 3 || toolCount >= 2 || (toolCount >= 1 && steps.some((step) => step.kind === "thinking"));
}

export function summarizeTurnGroup(steps: readonly Block[]): TurnGroupCounts {
	const counts: TurnGroupCounts = {
		thinkingMs: 0,
		thinkingTokens: 0,
		reads: 0,
		edits: 0,
		searches: 0,
		commands: 0,
		other: 0,
		failed: 0,
		tools: 0,
		steps: steps.length,
	};
	for (const block of steps) {
		if (isThinking(block)) {
			const ms = block.durationMs ?? (block.endedAt !== undefined ? Math.max(0, block.endedAt - block.startedAt) : 0);
			counts.thinkingMs += ms;
			counts.thinkingTokens += Math.max(0, Math.round(block.text.length / 4));
			continue;
		}
		if (!isTool(block)) continue;
		counts.tools += 1;
		if (block.status === "error") counts.failed += 1;
		const name = block.name.toLowerCase();
		if (READ_TOOLS.has(name)) counts.reads += 1;
		else if (EDIT_TOOLS.has(name)) counts.edits += 1;
		else if (SEARCH_TOOLS.has(name)) counts.searches += 1;
		else if (SHELL_TOOLS.has(name)) counts.commands += 1;
		else counts.other += 1;
	}
	return counts;
}

function plural(value: number, one: string, many: string): string {
	return `${value} ${value === 1 ? one : many}`;
}

/** Сегменты однострочного резюме без маркера и без `expand/collapse`. */
export function turnGroupSummarySegments(steps: readonly Block[]): string[] {
	const counts = summarizeTurnGroup(steps);
	const segments: string[] = [];
	if (counts.thinkingMs > 0) segments.push(`Thought for ${formatThinkingDuration(counts.thinkingMs)}`);
	if (counts.reads > 0) segments.push(`read ${plural(counts.reads, "file", "files")}`);
	if (counts.edits > 0) segments.push(`edited ${plural(counts.edits, "file", "files")}`);
	if (counts.searches > 0) segments.push(`searched ${plural(counts.searches, "pattern", "patterns")}`);
	if (counts.commands > 0) segments.push(`ran ${plural(counts.commands, "command", "commands")}`);
	if (counts.other > 0) segments.push(`${plural(counts.other, "step", "steps")}`);
	if (counts.failed > 0) segments.push(`${counts.failed} failed`);
	if (counts.thinkingTokens > 0) segments.push(`${formatTokens(counts.thinkingTokens)} thinking tok`);
	return segments;
}

function isFinalAssistant(block: Block): block is AssistantBlock {
	return block.kind === "assistant" && block.endedAt !== undefined;
}

function buildGroup(steps: Block[], user: UserBlock, expanded: boolean): TurnGroupBlock {
	const anchor = steps[0]?.id ?? "steps";
	return { kind: "turnGroup", id: `turn:${user.id}:${anchor}`, steps, expanded };
}

/** Свернуть завершённые ходы; активный ход (без финального ответа) не трогаем. */
export function collapseCompletedTurns(state: UiState): UiState {
	if (state.collapseLongTurns === false) return state;
	let changed = false;
	const blocks: Block[] = [];
	for (let index = 0; index < state.blocks.length; index += 1) {
		const block = state.blocks[index]!;
		if (block.kind !== "user") {
			blocks.push(block);
			continue;
		}
		let end = index + 1;
		while (end < state.blocks.length && state.blocks[end]!.kind !== "user") end += 1;
		const span = state.blocks.slice(index + 1, end);
		let finalAssistant = -1;
		for (let offset = span.length - 1; offset >= 0; offset -= 1) {
			if (isFinalAssistant(span[offset]!)) {
				finalAssistant = offset;
				break;
			}
		}
		// Без финального ответа активный (последний) ход не сворачиваем.
		// Но если дальше уже есть следующий user-блок, прошлый ход был прерван:
		// его серии шагов тоже надо группировать, иначе Ctrl+H их не свернёт.
		const isLastTurn = end === state.blocks.length;
		if (finalAssistant < 0 && isLastTurn) {
			blocks.push(block, ...span);
			index = end - 1;
			continue;
		}
		// Группируем все серии шагов хода, в том числе после промежуточного
		// assistant-комментария: он не обязан быть финальным ответом.
		const groupable = new Set(span.filter(isGroupable));
		blocks.push(block);
		// Сворачиваем только непрерывные серии шагов: промежуточный текст
		// ассистента/activity остаётся на своём месте, без перестановок.
		let run: Block[] = [];
		const flush = (): void => {
			if (run.length === 0) return;
			if (shouldCollapseTurn(run)) {
				blocks.push(buildGroup(run, block, state.defaultToolsExpanded === true));
				changed = true;
			} else {
				blocks.push(...run);
			}
			run = [];
		};
		for (const entry of span) {
			if (groupable.has(entry)) {
				run.push(entry);
				continue;
			}
			flush();
			blocks.push(entry);
		}
		flush();
		index = end - 1;
	}
	return changed ? { ...state, blocks } : state;
}

/** Развернуть группы обратно в отдельные блоки (настройка выключена). */
export function expandTurnGroups(state: UiState): UiState {
	if (!state.blocks.some((block) => block.kind === "turnGroup")) return state;
	const blocks: Block[] = [];
	for (const block of state.blocks) {
		if (block.kind === "turnGroup") blocks.push(...block.steps);
		else blocks.push(block);
	}
	return { ...state, blocks };
}

/** Плоский список для поиска: шаги группы тоже ищутся. */
export function flattenTurnGroups(blocks: readonly Block[]): Block[] {
	const out: Block[] = [];
	for (const block of blocks) {
		out.push(block);
		if (block.kind === "turnGroup") out.push(...block.steps);
	}
	return out;
}
