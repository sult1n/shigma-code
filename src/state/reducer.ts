/** Чистый редьюсер: события бэкенда → блоки транскрипта. Без I/O и таймеров. */
import type { ActivityBlock, BackendEvent, Block, JobInfo, SubagentInfo, ToolBlock, UiState } from "./types.ts";

export const initialState = (): UiState => ({
	blocks: [],
	session: {},
	todos: [],
	subagents: [],
	jobs: [],
	dockExpanded: false,
	defaultToolsExpanded: false,
	defaultThinkingExpanded: false,
	steering: [],
	followUp: [],
});


function replace(state: UiState, id: string, update: (block: Block) => Block): UiState {
	const index = state.blocks.findIndex((block) => block.id === id);
	if (index < 0) return state;
	const blocks = [...state.blocks];
	blocks[index] = update(blocks[index]!);
	return { ...state, blocks };
}

/** Принудительно закрыть незавершённые thinking-блоки (abort/обрыв RPC). */
export function finishOpenBlocks(state: UiState, at: number = Date.now()): UiState {
	let changed = false;
	const blocks = state.blocks.map((block) => {
		if (block.kind !== "thinking" || block.endedAt !== undefined) return block;
		changed = true;
		return { ...block, endedAt: at, durationMs: Math.max(0, at - block.startedAt) };
	});
	return changed ? { ...state, blocks } : state;
}

/** Применяет одно событие. Возвращает тот же объект, если ничего не изменилось. */
export function applyEvent(state: UiState, event: BackendEvent): UiState {
	switch (event.type) {
		case "user_message":
			return { ...state, blocks: [...state.blocks, { kind: "user", id: event.id, text: event.text }] };

		case "thinking_start": {
			const index = state.blocks.findLastIndex(
				(block) => block.id === event.id && block.kind === "thinking" && block.endedAt === undefined,
			);
			if (index >= 0) {
				const blocks = [...state.blocks];
				const block = blocks[index]!;
				if (block.kind === "thinking") blocks[index] = { ...block, startedAt: Math.min(block.startedAt, event.at) };
				return { ...state, blocks };
			}
			return {
				...state,
				blocks: [
					...state.blocks,
					{ kind: "thinking", id: event.id, text: "", startedAt: event.at, expanded: state.defaultThinkingExpanded },
				],
			};
		}

		case "thinking_delta": {
			const index = state.blocks.findLastIndex(
				(block) => block.id === event.id && block.kind === "thinking" && block.endedAt === undefined,
			);
			if (index < 0) {
				// Провайдер может прислать delta без start: начинаем блок здесь.
				return {
					...state,
					blocks: [
						...state.blocks,
						{
							kind: "thinking",
							id: event.id,
							text: event.delta,
							startedAt: event.at,
							expanded: state.defaultThinkingExpanded,
						},
					],
				};
			}
			const blocks = [...state.blocks];
			const block = blocks[index]!;
			if (block.kind === "thinking") {
				blocks[index] = {
					...block,
					text: block.text + event.delta,
					startedAt: Math.min(block.startedAt, event.at),
				};
			}
			return { ...state, blocks };
		}

		case "thinking_end": {
			// `replace` берёт первый блок; при повторном id (mock/ретрай)
			// обновляем последний ещё не завершённый.
			const index = state.blocks.findLastIndex(
				(block) => block.id === event.id && block.kind === "thinking" && block.endedAt === undefined,
			);
			if (index < 0) return state;
			const blocks = [...state.blocks];
			const block = blocks[index]!;
			if (block.kind !== "thinking") return state;
			blocks[index] = {
				...block,
				endedAt: event.at,
				durationMs: Math.max(0, event.at - block.startedAt),
			};
			return { ...state, blocks };
		}

		case "assistant_start":
			return {
				...state,
				blocks: [
					...state.blocks,
					{ kind: "assistant", id: event.id, text: "", startedAt: event.at },
				],
			};

		case "assistant_text":
			return replace(state, event.id, (block) =>
				block.kind === "assistant" ? { ...block, text: block.text + event.delta } : block,
			);

		case "assistant_end":
			return replace(state, event.id, (block) =>
				block.kind === "assistant" ? { ...block, endedAt: event.at } : block,
			);

		case "tool_call": {
			// Повторный tool_call с тем же id обновляет args (компакция
			// присылает before/after уже после старта), а не дублирует блок.
			const index = state.blocks.findLastIndex((block) => block.kind === "tool" && block.id === event.id);
			if (index >= 0) {
				const blocks = [...state.blocks];
				const block = blocks[index]!;
				if (block.kind === "tool") blocks[index] = { ...block, name: event.name, args: event.args };
				return { ...state, blocks };
			}
			return {
				...state,
				blocks: [
					...state.blocks,
					{
						kind: "tool",
						id: event.id,
						name: event.name,
						args: event.args,
						startedAt: Date.now(),
						status: "pending",
						output: "",
						expanded: state.defaultToolsExpanded,
					},
				],
			};
		}

		case "tool_result":
			return replace(state, event.id, (block) => ({
				...(block as ToolBlock),
				status: event.ok ? "ok" : "error",
				output: event.output,
				details: event.details,
				durationMs: event.durationMs,
			}));

		case "todos_update":
			return { ...state, todos: event.phases };

		case "subagent_update": {
			const previous = state.subagents.find((agent) => agent.id === event.agent.id);
			const terminal = event.agent.status !== "running";
			const now = Date.now();
			const finishedAt = terminal ? (previous?.finishedAt ?? now) : previous?.finishedAt;
			const agent: SubagentInfo = {
				...event.agent,
				updatedAt: now,
				...(finishedAt !== undefined ? { finishedAt } : {}),
			};
			const others = state.subagents.filter((entry) => entry.id !== event.agent.id);
			return { ...state, subagents: [...others, agent] };
		}

		case "job_update": {
			const previous = state.jobs.find((job) => job.id === event.job.id);
			const terminal = event.job.status !== "running";
			const now = Date.now();
			const finishedAt = terminal ? (previous?.finishedAt ?? now) : previous?.finishedAt;
			const job: JobInfo = {
				...event.job,
				output: event.job.output ?? previous?.output,
				updatedAt: now,
				...(finishedAt !== undefined ? { finishedAt } : {}),
			};
			const others = state.jobs.filter((entry) => entry.id !== event.job.id);
			return { ...state, jobs: [...others, job] };
		}

		case "activity": {
			const block: ActivityBlock = {
				kind: "activity",
				id: event.id,
				label: event.label,
				detail: event.detail,
				tone: event.tone,
			};
			const index = state.blocks.findIndex((entry) => entry.id === event.id && entry.kind === "activity");
			if (index < 0) return { ...state, blocks: [...state.blocks, block] };
			const blocks = [...state.blocks];
			blocks[index] = block;
			return { ...state, blocks };
		}

		case "shell_result":
			return replace(state, event.id, (block) =>
				block.kind === "tool"
					? {
							...block,
							status: event.ok ? "ok" : "error",
							output: event.output,
							durationMs: event.durationMs,
							details: event.exitCode === undefined ? block.details : { exitCode: event.exitCode },
						}
					: block,
			);

		case "state_update":
			return { ...state, session: { ...state.session, ...event.state } };

		case "turn_metrics": {
			if (event.assistantId) {
				const target = state.blocks.find(
					(block) => block.kind === "assistant" && block.id === event.assistantId,
				);
				if (target) {
					return replace(state, event.assistantId, (block) =>
						block.kind === "assistant"
							? {
									...block,
									outputTokens: event.outputTokens,
									metrics: {
										mode: event.mode,
										agent: event.agent,
										model: event.model,
										durationMs: event.durationMs,
										outputTokens: event.outputTokens,
										contextUsed: event.contextUsed,
										contextLimit: event.contextLimit,
									},
								}
							: block,
					);
				}
			}
			const metrics: Block = {
				kind: "metrics",
				id: `metrics-${state.blocks.length}`,
				mode: event.mode,
				model: event.model,
				durationMs: event.durationMs,
				outputTokens: event.outputTokens,
				contextUsed: event.contextUsed,
				contextLimit: event.contextLimit,
			};
			return { ...state, blocks: [...state.blocks, metrics] };
		}

		case "queue":
			return { ...state, steering: [...event.steering], followUp: [...event.followUp] };

		case "turn_error": {
			if (event.duplicate) return state;
			// Ошибка хода видна даже при пустом content (0 токенов): omp
			// присылает её только в stopReason/errorMessage.
			const raw = event.message.trim() || "Unknown error";
			const text = /^error[:\s]/i.test(raw) ? raw : `Error: ${raw}`;
			const last = state.blocks[state.blocks.length - 1];
			if (last?.kind === "notice" && last.level === "error" && last.text === text) return state;
			return {
				...state,
				blocks: [
					...state.blocks,
					{ kind: "notice", id: `error-${state.blocks.length}`, level: "error", text },
				],
			};
		}

		case "notice":
			return {
				...state,
				blocks: [
					...state.blocks,
					{ kind: "notice", id: `notice-${state.blocks.length}`, level: event.level, text: event.text },
				],
			};

		default:
			return state;
	}
}

/** Клик по блоку ризонинга: раскрывает только этот. */
export function toggleThinking(state: UiState, id: string): UiState {
	return replace(state, id, (block) =>
		block.kind === "thinking" ? { ...block, expanded: !block.expanded } : block,
	);
}

/** Клик по тулзу: раскрывает только этот. */
export function toggleTool(state: UiState, id: string): UiState {
	return replace(state, id, (block) => (block.kind === "tool" ? { ...block, expanded: !block.expanded } : block));
}

/** Ctrl+D: раскрыть/свернуть dock над инпутом. */
export function toggleDock(state: UiState): UiState {
	return { ...state, dockExpanded: !state.dockExpanded };
}

/** Ctrl+T: показать/скрыть тело всех блоков ризонинга (заголовок остаётся). */
export function toggleThinkingVisibility(state: UiState): UiState {
	const expand = !state.defaultThinkingExpanded;
	return {
		...state,
		defaultThinkingExpanded: expand,
		blocks: state.blocks.map((block) => (block.kind === "thinking" ? { ...block, expanded: expand } : block)),
	};
}

/** Ctrl+O: только тулзы. Ризонингом управляет Ctrl+T. */
export function toggleAll(state: UiState): UiState {
	const expand = !state.defaultToolsExpanded;
	return {
		...state,
		defaultToolsExpanded: expand,
		blocks: state.blocks.map((block) => (block.kind === "tool" ? { ...block, expanded: expand } : block)),
	};
}
