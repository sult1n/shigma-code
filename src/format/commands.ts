/** Встроенный каталог слэш-команд shigma code (для автокомплита и /help). */
import type { SlashCommandInfo } from "../features/management/types.ts";

type Builtin = { name: string; aliases?: string[]; description: string };

const BUILTINS: readonly Builtin[] = [
	{ name: "model", aliases: ["models"], description: "выбрать модель и thinking level (Alt+P)" },
	{ name: "thinking", description: "уровень рассуждений" },
	{ name: "sessions", aliases: ["resume"], description: "список сессий и переключение" },
	{ name: "new", description: "новая сессия" },
	{ name: "fork", description: "ответвить текущую сессию" },
	{ name: "tree", description: "дерево сессии и откат" },
	{ name: "prompts", aliases: ["rewind"], description: "список своих промптов, R — откат" },
	{ name: "mcp", description: "MCP-серверы: статус, включение, рестарт" },
	{ name: "theme", description: "сменить тему: /theme <name>" },
	{ name: "settings", description: "настройки: тема, compaction, thinking" },
	{ name: "compact", description: "сжать контекст" },
	{ name: "handoff", description: "передать сессию другому агенту" },
	{ name: "export", description: "экспорт транскрипта" },
	{ name: "clear", description: "очистить экран" },
	{ name: "copy", description: "скопировать последний ответ (OSC 52)" },
	{ name: "find", description: "поиск по ленте (Ctrl+F)" },
	{ name: "logs", description: "лог RPC и ошибок" },
	{ name: "help", description: "справка по командам" },
	{ name: "quit", aliases: ["exit"], description: "выйти из приложения" },
];

/** Каталог для автокомплита: встроенные команды (+ алиасы как отдельные пункты). */
export function builtinCatalog(): SlashCommandInfo[] {
	const items: SlashCommandInfo[] = [];
	for (const command of BUILTINS) {
		items.push({ name: command.name, source: "builtin", description: command.description, aliases: command.aliases });
		for (const alias of command.aliases ?? []) {
			items.push({ name: alias, source: "builtin", description: `${command.description} (алиас /${command.name})` });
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
