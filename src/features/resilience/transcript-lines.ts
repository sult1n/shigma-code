/**
 * Разворачивание блоков ленты в `TranscriptLine[]` для выделения мышью.
 * App должен рендерить ровно те же строки (или передать собственные), иначе
 * координаты выделения разъедутся.
 */
import type { SearchableBlock, TranscriptLine } from "./types.ts";

export type TranscriptLineOptions = {
	/** Показывать thinking-блоки. */
	thinkingVisible?: boolean;
	/** Раскрытые thinking-блоки. */
	expandedThinking?: ReadonlySet<string>;
	/** Раскрытые tool-блоки. */
	expandedTools?: ReadonlySet<string>;
	/** Номера строк в tool-выводе. */
	gutter?: number;
	/** Максимум строк tool-вывода (после truncate). */
	maxToolLines?: number;
};

function pushBlock(lines: TranscriptLine[], block: SearchableBlock, text: string, kind: string, gutter = 0): void {
	for (const line of text.split("\n")) {
		lines.push({ text: line, kind, blockId: block.id, gutter });
	}
}

/** Построить строки для текущего состояния ленты. */
export function buildTranscriptLines(blocks: readonly SearchableBlock[], options: TranscriptLineOptions = {}): TranscriptLine[] {
	const lines: TranscriptLine[] = [];
	const thinkingVisible = options.thinkingVisible ?? true;
	const gutter = options.gutter ?? 0;
	for (const block of blocks) {
		switch (block.kind) {
			case "user":
				pushBlock(lines, block, `› ${String(block.text ?? "")}`, "user");
				break;
			case "thinking": {
				if (!thinkingVisible) break;
				lines.push({ text: "✻ Thinking", kind: "thinking", blockId: block.id });
				const expanded = options.expandedThinking?.has(block.id) ?? block.expanded === true;
				const text = String(block.text ?? "");
				pushBlock(lines, block, expanded ? text : text.split("\n").slice(0, 1).join("\n"), "thinking");
				break;
			}
			case "tool": {
				lines.push({ text: `● ${block.name ?? "tool"}`, kind: "tool", blockId: block.id });
				const expanded = options.expandedTools?.has(block.id) ?? block.expanded === true;
				if (!expanded) break;
				const output = String(block.output ?? "");
				const sliced = options.maxToolLines ? output.split("\n").slice(0, options.maxToolLines).join("\n") : output;
				if (sliced) pushBlock(lines, block, sliced, "tool-output", gutter);
				break;
			}
			case "assistant":
				pushBlock(lines, block, `● ${String(block.text ?? "")}`, "assistant");
				break;
			case "activity":
				pushBlock(lines, block, `● ${String(block.label ?? "")}${block.detail ? `  ${String(block.detail)}` : ""}`, "activity");
				break;
			case "notice":
				pushBlock(lines, block, block.level === "error" ? `● ${String(block.text ?? "")}` : String(block.text ?? ""), "notice");
				break;
			default:
				break;
		}
	}
	return lines;
}

/** Полный текст ленты (для копирования «всё»). */
export function transcriptText(blocks: readonly SearchableBlock[]): string {
	return buildTranscriptLines(blocks)
		.map((line) => line.text.slice(line.gutter ?? 0))
		.join("\n");
}
