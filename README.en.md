# shigma code

[English](README.en.md) · [Русский](README.md)

A minimal terminal UI for the **oh-my-pi** agent (`omp`).  
It is not an `omp` fork: it is a standalone TypeScript/OpenTUI application that talks to `omp --mode rpc-ui` over JSONL (protocol v2). A deterministic `--mock` backend is included for UI development and tests.

## Features

- **Transcript**: markdown, expandable `Thinking` blocks, one-line tool cards, colored diffs, collapsible long-turn step groups, per-response footer with model, duration, `tok/s`, and context usage.
- **Composer**: send, follow-up and steer while streaming, queued message editing/removal/promotion, multiline input, prompt history, `!cmd` / `!!cmd` direct shell.
- **Autocomplete**: `/` for built-in and dynamic `omp` commands (skills, MCP prompts), `@` for fuzzy file search honoring `.gitignore`.
- **Navigation**: mouse wheel and `PageUp`/`PageDown` scrolling, autoscroll pause, `Ctrl+F` transcript search, prompt jumps, `Esc+Esc` → `/prompts`.
- **Selection and copy**: mouse drag selection, `Ctrl+C` copy to the host clipboard via OSC 52, `/copy` for the last answer; spaces at soft-wrap boundaries are preserved when copying.
- **Management panels**: `/model`, `/thinking`, `/sessions`, `/tree`, `/mcp`, `/skills`, `/agents` (Agent Hub), `/settings`, `/theme`, `/logs`, `/prompts`.
- **Agent Hub**: live subagent roster, preview, transcript viewer, steering, and kill.
- **Plan mode**: read-only mode implemented in a custom `omp` extension; `>> plan mode` indicator in the info bar.
- **Animations**: restrained `Thinking`, tool, subagent, prompt flash, and cancel animations with an adjustable speed setting.
- **Resilience**: stall watchdog with automatic `omp resume` regeneration, RPC watchdog/restart, ring log, crash dump, and clean terminal restoration on exit.

## Requirements

- **Node.js >= 26.4.0** (required by OpenTUI).
- An installed **omp** binary (`$OMP_BIN`, `~/.local/bin/omp`, or `omp` in `PATH`) with configured models in `~/.omp/agent/models.json`.
- Provider access for real agent runs.

## Install and run

```bash
npm install

npm run mock                 # deterministic mock session, no network/model
npm start                    # real omp --mode rpc-ui
npm start -- --theme tokyo-night --cwd /path/to/project
```

CLI:

```text
Usage: shigma [options] [prompt]   (alias: shigma-code)

  -c, --continue            continue the latest session in this directory
  -r, --resume <id>         open a session by id or path
  -m, --model <provider/id> starting model
  -p, --print <prompt>      one-shot prompt (print mode)
      --theme <id>          color theme
      --mock                deterministic mock backend
      --config <path>       config.json path
  -h, --help                show help
  -v, --version             print version
```

## Keybindings

| Key | Action |
|---|---|
| `Enter` | Send; while streaming — queue a follow-up |
| `Alt+Enter` / `Ctrl+Enter` | Steer the current turn |
| `Shift+Enter` / `Ctrl+J` | Insert newline in the composer |
| `Alt+Up` | Return the first queued message to the composer |
| `Esc` | Close overlay / clear selection / abort turn; `Esc+Esc` on empty input opens `/prompts` |
| `Ctrl+C` | Copy selection → abort turn → clear input → exit (priority order) |
| `↑` / `↓` | Prompt history (preserving the current draft) |
| `Ctrl+↑` / `Ctrl+↓` | Jump to previous/next prompt |
| `PageUp` / `PageDown` / `End` | Scroll transcript / return to bottom |
| `Ctrl+F` | Transcript search |
| `Ctrl+T` | Hide/show all `Thinking` bodies |
| `Ctrl+O` | Expand/collapse all tools and turn groups |
| `Ctrl+H` | Collapse/expand turn groups |
| `Ctrl+D` | Expand/collapse the dock (todos, subagents, background jobs) |
| `Alt+P` | Model picker |
| `Alt+Shift+P` | Toggle plan mode |
| `Alt+A` / `Ctrl+S` | Open Agent Hub |
| `Tab` / `Enter` / `Esc` in autocomplete | Accept / run / hide the menu |

Clicking a `Thinking` header, tool row, or turn group toggles it; the mouse wheel scrolls the transcript.

## Slash commands and panels

Built-in commands: `/model` (`/models`, `/switch`), `/thinking` (`/effort`), `/plan`, `/sessions` (`/resume`), `/tree`, `/mcp`, `/skills`, `/agents` (`/subagents`), `/settings`, `/theme`, `/prompts` (`/rewind`), `/name`, `/new`, `/fork`, `/compact`, `/handoff`, `/export`, `/clear`, `/copy`, `/find`, `/logs`, `/help`, `/quit` (`/exit`).

The dynamic `omp` catalog (`available_commands_update`) adds skill and MCP-prompt commands. Commands not handled locally are forwarded to `omp` as prompts when present in that catalog.

- **`/sessions`** — select/switch sessions, fork, create a new session, delete (`d` + `y`), filter, all projects (`a`), refresh (`r`).
- **`/tree`** — session tree navigation, summary, labels, search.
- **`/mcp`** — inspect and toggle servers from `mcp.json`, restart the RPC worker.
- **`/skills`** — `search`, `install`, `installed`, `update`, `uninstall`, `learned`, `forget` via `omp skill`.
- **`/models`** — model and reasoning-level picker; add (`a`) and delete (`d` + `y`) custom models in `models.yml`.
- **`/settings`** — theme, animation speed, auto-compaction/retry, `keepMenusOpen`, long-turn collapsing, and other local settings.
- **`/prompts`** — user prompts list; `Enter` jumps, `R` rewinds via `navigate_tree` and restores text to the composer.

### Agent Hub

`/agents` (`/subagents`), `Alt+A`, or `Ctrl+S` opens the live subagent roster for the session (RPC `get_subagents`):

- status, agent, task, current tool, usage/preview;
- `Enter` — open the selected agent transcript (`get_subagent_messages`);
- `m` — send a steering message via `steer_subagent`;
- `x` — kill a running agent via `cancel_subagent`;
- `r` — refresh; `Esc` — back/close.

## Plan mode

`/plan [on|off]` or `Alt+Shift+P`.

`omp` does not expose native plan mode through its RPC contract, so `shigma-code` loads its own extension (`src/backend/plan-mode-extension.ts`): write tools (`write`, `edit`, `ast_edit`, `eval`) are removed from the active tool set and blocked by a hook, and a read-only planning instruction is appended to the system prompt. The info bar shows `>> plan mode`.

## Configuration

User config path: `$XDG_CONFIG_HOME/shigma-code/config.json` or `~/.config/shigma-code/config.json` (override with `--config`).

Main fields:

```json
{
  "theme": "claude-dark",
  "permissionMode": "default",
  "animationSpeed": 0.6,
  "hideThinking": false,
  "autoCollapseThinking": true,
  "copyOnSelect": false,
  "dockExpanded": false,
  "keepMenusOpen": false,
  "collapseLongTurns": true
}
```

Environment variables:

- `OMP_BIN` — path to the `omp` binary;
- `PI_CODING_AGENT_DIR` — `omp` config/session directory;
- `SHIGMA_STREAM_STALL_WARN_MS` / `SHIGMA_STREAM_STALL_ABORT_MS` — stall watchdog thresholds;
- `SHIGMA_CRASH_LOG` — crash dump path;
- `SHIGMA_RSS_LIMIT_MB` / `SHIGMA_HEAP_LIMIT_MB` — memory guard limits.

## Diagnostics

- **Stall watchdog**: after 45 s of silence in a pure LLM stream, the Gen Bar shows `Stalled (no tokens for Ns)`; after 90 s `shigma-code` automatically regenerates the answer with `omp resume` (up to 3 attempts). Active tools, `wait`, subagents, and the auto-retry timer do not trigger it.
- **Log**: `$XDG_STATE_HOME/shigma-code/shigma.log` (fallback `/tmp/shigma-code.log`), rotated to `.1`. View it with `/logs`.
- **Crash dump**: `/tmp/shigma-crash.log` (or `SHIGMA_CRASH_LOG`) containing stack, cause, memory stats, recent RPC events, and stderr.
- **Terminal restoration**: on `SIGINT`/`SIGTERM`/`SIGHUP`/`SIGQUIT`/errors, mouse tracking, Kitty keyboard, bracketed paste, alternate screen, and raw mode are synchronously reset.

## omp version

The RPC contract is pinned by `ompVersion` in `package.json` (currently `19.4.0`):

```bash
npm run check:omp
```

The script finds `omp` via `$OMP_BIN` / `~/.local/bin/omp` / `PATH` and verifies the version. Upgrading it is a deliberate change: bump `ompVersion`, review `docs/rpc.md` from `omp`, run the test suite, and run live checks.

> The project Docker image installs `omp` from `ARG OMP_VERSION` in `Dockerfile` (currently `19.6.1`) because the `19.4.0` build is no longer available from the `omp` build service.

## Architecture

| Layer | Files |
|---|---|
| Entry point / CLI / keys | `src/main.ts`, `src/features/resilience/cli-config.ts` |
| State and reducer | `src/state/{types,reducer,metrics,details,history,turn-groups}.ts` |
| Transcript and formatting | `src/ui/transcript.ts`, `src/format/{tools,commands,dock,paste,osc52}.ts` |
| TUI | `src/ui/app.ts`, `src/ui/{animation,generation-status,input-keymap,styled}.ts` |
| Backend | `src/backend/{rpc,mock,types,rpc-chunk,transport-proxy,plan-mode-extension}.ts` |
| Management and modals | `src/features/management/` |
| Resilience and diagnostics | `src/features/resilience/` |
| Themes | `src/themes/` |

Data flow: `omp --mode rpc-ui` (JSONL) → `OmpRpcBackend`/`RpcActions` → `BackendEvent` → reducer `UiState` → `App` (OpenTUI). `ManagementController` and modal panels use the same `RpcActions` transport.

## Development and tests

```bash
npm run typecheck     # tsc --noEmit
npm test              # unit + PTY tests (node:test)
npm run check:omp     # verify omp version pin
npm run bench         # render benchmark
```

UI/protocol testing rules are documented in [`AGENTS.md`](AGENTS.md):

- after UI changes — live `tui-test` scenarios with screenshots and visual inspection;
- for protocol/modal/session changes — also live tests against real `omp` without `--mock`;
- before a live run, sync `src/` into the installed copy if the app is launched through the `shigma`/`shigma-code` wrapper.

Test layout:

- `tests/**` — end-to-end PTY tests, layout, keys, sessions, menus, resize, stall/retry;
- `src/**/__tests__` — unit tests for state, formatting, RPC, management, resilience, and UI.

## Limitations

- **Agent Hub** works with live subagents through RPC (`get_subagents` / `get_subagent_messages` / `steer_subagent` / `cancel_subagent`); `omp` has no RPC for reviving parked/killed agents yet.
- `MCP: N servers` in the info bar counts enabled servers from `mcp.json` rather than live connections (`omp` does not expose live connections in the RPC contract used here).
- `% cached` and `cost` are collected from usage but are not shown in the info bar.
- Some TUI-only `omp` features (dedicated marketplace/Agent definitions panels, voice/dictation, Vim mode, custom keybindings) are not implemented in `shigma-code` yet; server-side slash commands from the `omp` catalog may still be forwarded as prompts.
