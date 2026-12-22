/** Встроенный каталог слэш-команд shigma code (для автокомплита и /help). */
import type { SlashCommandInfo } from "../features/management/types.ts";

type Builtin = { name: string; aliases?: string[]; description: string };

const BUILTINS: readonly Builtin[] = [
	{ name: "model", aliases: ["models", "switch"], description: "select model and thinking level (Alt+P)" },
	{ name: "plan", description: "toggle plan mode (agent plans before executing)" },
	{ name: "vibe", description: "toggle vibe mode (use tools directly or delegate work to worker subagents)" },
	{ name: "precise", description: "toggle precise mode (rigorous, verified answers)" },
	{ name: "loop", description: "repeat a prompt until a count, duration, or condition" },
	{ name: "fresh", description: "reset provider stream state without clearing the transcript" },
	{ name: "goal", description: "toggle goal mode (persistent autonomous objective for this session)" },
	{ name: "guided-goal", description: "Have the agent interview you in chat, then set up goal mode" },
	{ name: "btw", description: "ask a side question, or browse this session's BTW history" },
	{ name: "thinking", aliases: ["effort"], description: "reasoning effort level" },
	{ name: "sessions", aliases: ["resume"], description: "list and switch sessions" },
	{ name: "name", description: "rename current session" },
	{ name: "new", description: "new session" },
	{ name: "fork", description: "fork current session" },
	{ name: "tree", description: "session tree and rollback" },
	{ name: "prompts", aliases: ["rewind"], description: "your prompts, R to rewind" },
	{ name: "mcp", description: "MCP servers: status, toggle, restart" },
	{ name: "agents", aliases: ["subagents"], description: "live subagent hub (Alt+A)" },
	{ name: "skills", description: "skills: search, install, update, learned" },
	{ name: "theme", description: "switch theme: /theme <name>" },
	{ name: "title", description: "terminal title preset (1-6) and speed: /title <1-6|id> [speed]" },
	{ name: "image", aliases: ["attach"], description: "attach image files to the next prompt: /image <path...>" },
	{ name: "settings", description: "settings: theme, compaction, thinking" },
	{ name: "compact", description: "compact context" },
	{ name: "handoff", description: "hand off session to another agent" },
	{ name: "export", description: "export transcript" },
	{ name: "clear", description: "clear screen" },
	{ name: "copy", description: "copy last response (OSC 52)" },
	{ name: "find", description: "search transcript (Ctrl+F)" },
	{ name: "logs", description: "RPC and error log" },
	{ name: "help", description: "command help" },
	{ name: "quit", aliases: ["exit"], description: "quit application" },
];

/** Каталог для автокомплита: встроенные команды (+ алиасы как отдельные пункты). */
export function builtinCatalog(): SlashCommandInfo[] {
	const items: SlashCommandInfo[] = [];
	for (const command of BUILTINS) {
		items.push({ name: command.name, source: "builtin", description: command.description, aliases: command.aliases });
		for (const alias of command.aliases ?? []) {
			items.push({ name: alias, source: "builtin", description: `${command.description} (alias /${command.name})` });
		}
	}
	return items;
}

/** Встроенные команды, которые реально поддержаны обработчиком. */
export const SUPPORTED_COMMANDS = new Set(
	BUILTINS.flatMap((command) => [command.name, ...(command.aliases ?? [])]),
);

export const COMMAND_HELP = BUILTINS.map(
	(command) => `/${command.name}${command.aliases?.length ? ` (${command.aliases.map((a) => `/${a}`).join(", ")})` : ""} — ${command.description}`,
).join("\n");
