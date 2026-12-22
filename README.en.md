# shigma code

[English](README.en.md) · [Русский](README.md)

A minimal terminal UI for the **oh-my-pi** agent (`omp`).  
It is not an `omp` fork: it is a standalone TypeScript/OpenTUI application that talks to `omp --mode rpc-ui` over JSONL (protocol v2). A deterministic `--mock` backend is included for UI development and tests.

## Features

- **Transcript**: markdown, expandable `Thinking` blocks, one-line tool cards, colored diffs, collapsible long-turn step groups, per-response footer with model, duration, `tok/s`, and context usage.
- **Streaming tools**: 4 live display variants for tool-call arguments — `1` live 1-line, `2` auto-tail (last 3 lines, default), `3` full stream, `4` gen bar only. Configured via `toolDisplayVariant` in `config.json` (`1`–`4` or id: `live-line`, `auto-tail`, `full-stream`, `gen-bar`) and `/settings → Tool display`.
- **Composer**: send, follow-up and steer while streaming, queued message editing/removal/promotion, multiline input, prompt history, `!cmd` / `!!cmd` direct shell, image attachments (`Ctrl+V` from the clipboard, paste an image path, or `/image <path>`; `Backspace` on empty input removes the last).
- **Autocomplete**: `/` for built-in and dynamic `omp` commands (skills, MCP prompts), `@` for fuzzy file search honoring `.gitignore`.
- **Navigation**: mouse wheel and `PageUp`/`PageDown` scrolling (half-page; `Shift` — full page), autoscroll pause, `Ctrl+F` transcript search, prompt jumps, `Esc+Esc` → `/prompts`.
- **Startup**: a gradient intro animation of the mascot and `shigma code` right in the app header, like omp's welcome intro; `SHIGMA_NO_SPLASH=1` disables it.
- **Terminal title**: 6 animated presets (`omp Classic`, `Claude Sparkle`, `Scanner Wave`, `Quiet Pulse`, `Rich Telemetry`, `Shigma Geometric`) with idle/thinking/writing/tool/agents/ask/done/error states, timer and folder. Default is preset 2 (`Claude Sparkle`) at `0.60x`; choose in `/settings` or `/title <1-6|id> [speed]`; the shell title is restored on exit; `SHIGMA_NO_TITLE=1` disables it.
- **Selection and copy**: mouse drag selection, `Ctrl+C` copy to the host clipboard via OSC 52, `/copy` for the last answer; spaces at soft-wrap boundaries are preserved when copying.
- **Management panels**: `/model`, `/thinking`, `/sessions`, `/tree`, `/mcp`, `/skills`, `/agents` (Agent Hub), `/settings`, `/theme`, `/logs`, `/prompts`.
- **Agent Hub**: live subagent roster, preview, transcript viewer, steering, and kill.
- **Plan mode**: `/plan [on|off|task]`; native RPC plan mode with plan approval on `omp >= 19.8.3`, fallback extension that adds a planning instruction to the system prompt on older versions; `>> plan mode` indicator in the info bar.
- **Vibe mode**: `/vibe [on|off|task]` — director mode: the extension registers persistent worker tools `vibe_spawn`/`vibe_send`/`vibe_wait`/`vibe_kill`/`vibe_list` (headless `omp --mode rpc-ui` subprocesses) and adds them to the active tool set on enable; the director prompt allows using available tools directly (including `read`/`edit`/`bash`) and delegating independent or large workstreams to these tools, with `task` as fallback; `fast`/`good` flavor is a role label and workers use omp's configured model; `>> vibe mode` indicator in the info bar.
- **Precise mode**: `/precise [on|off|task]` — prompt-only fallback requiring rigorous, verified answers (no Jev classifier in RPC 19.6.1); `>> precise mode` indicator in the info bar.
- **Mode auto-switch**: plan, vibe and precise are mutually exclusive — enabling one silently disables another; goal still blocks vibe/precise with `Exit goal mode first.`
- **Loop**: `/loop [count|duration] [--while|--until '<cmd>'] [prompt]` — local orchestration of repeated turns with limits, shell conditions, pause on cancelling the current turn (`Shift+Esc`, or `Esc` with `cancelWithEsc: true`) and optional compaction between iterations; `>> loop`, `>> loop 2/10`, `>> loop paused` indicators.
- **Fresh**: `/fresh` resets provider stream state through the built-in omp slash command without clearing the transcript.
- **Animations**: restrained `Thinking`, tool, subagent, prompt flash, and cancel animations with an adjustable speed setting.
- **Keyboard layout**: hotkeys (`Ctrl+C`, `Ctrl+W`, `Ctrl+A/E/U/K`, `Alt+P`, etc.) work with the Russian (ЙЦУКЕН) layout as well.
- **Resilience**: stall watchdog with automatic `omp resume` regeneration, RPC watchdog/restart, ring log, crash dump, and clean terminal restoration on exit.

## Requirements

- **Node.js >= 26.4.0** (required by OpenTUI).
- An installed **omp** binary (`$OMP_BIN`, `~/.local/bin/omp`, or `omp` in `PATH`) with configured models (primary config: `~/.omp/agent/models.yml`; legacy `models.json` is supported as a fallback).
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
Usage: shigma [options]   (alias: shigma-code)

  -c, --continue            continue the latest session in this directory
  -r, --resume <id>         open a session by id or path
  -m, --model <provider/id> starting model
  -p, --print <prompt>      start the interactive TUI with this initial prompt
      --cwd <dir>           working directory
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
| `Esc` | Close overlay / clear selection; `Esc+Esc` on empty input opens `/prompts` |
| `Shift+Esc` | Abort the active turn/generation (default; `cancelWithEsc: true` restores plain `Esc`) |
| `Ctrl+C` | Copy selection → abort turn → clear input → exit (priority order) |
| `Ctrl+V` | Attach an image from the system clipboard (native OpenTUI clipboard, fallback `wl-paste`/`xclip`/`pngpaste`); `Backspace` on empty input removes the last |
| `↑` / `↓` | Prompt history (preserving the current draft) |
| `Ctrl+↑` / `Ctrl+↓` | Jump to previous/next prompt |
| `PageUp` / `PageDown` / `End` | Scroll transcript by half a page / return to bottom; `Shift+PageUp`/`Shift+PageDown` — full page |
| `Ctrl+F` | Transcript search |
| `Ctrl+T` | Hide/show all `Thinking` bodies |
| `Ctrl+O` | Expand/collapse all tools and turn groups |
| `Ctrl+H` | Collapse/expand turn groups |
| `Ctrl+D` | Expand/collapse the dock (todos, subagents, background jobs); `Esc` collapses the expanded panel, `PageUp`/`PageDown` scroll its content |
| `Alt+P` | Model picker |
| `Alt+Shift+P` | Toggle plan mode |
| `Alt+A` / `Ctrl+S` | Open Agent Hub |
| `Tab` / `Enter` / `Esc` in autocomplete | Accept / run / hide the menu |

Clicking a `Thinking` header, tool row, or turn group toggles it; the mouse wheel scrolls the transcript.

In modal input windows (`InputModal`: `/goal`, `/tree` rename, extension input/editor, custom instructions; `/ask`; `/btw` follow-up; add-model form; `/find`/search bar) these keys work: `Ctrl+A`/`Ctrl+E`/`Ctrl+W`/`Ctrl+U`/`Ctrl+K`, `Alt+Backspace`, `Ctrl+Left`/`Ctrl+Right`, `Alt+B`/`Alt+F`, `Home`/`End`, arrows and `Delete`, plus the Russian keyboard layout. The main composer uses its own `TEXTAREA_KEY_BINDINGS`.

## Slash commands and panels

Built-in commands: `/model` (`/models`, `/switch`), `/image` (`/attach`), `/thinking` (`/effort`), `/plan`, `/vibe`, `/precise`, `/loop`, `/fresh`, `/goal`, `/guided-goal`, `/btw`, `/sessions` (`/resume`), `/tree`, `/mcp`, `/skills`, `/agents` (`/subagents`), `/settings`, `/theme`, `/title`, `/prompts` (`/rewind`), `/name`, `/new`, `/fork`, `/compact`, `/handoff`, `/export`, `/clear`, `/copy`, `/find`, `/logs`, `/help`, `/quit` (`/exit`).

The dynamic `omp` catalog (`available_commands_update`) adds skill and MCP-prompt commands. Commands not handled locally are forwarded to `omp` as prompts when present in that catalog.

- **`/sessions`** — select/switch sessions, fork, create a new session, delete (`d` + `y`), filter. Shows sessions from all projects by default; `a` switches to the current project, `r` refreshes. `task` subagent sessions are hidden; persistent vibe worker sessions are stored in a separate `vibe-sessions` directory and are not listed.
- **`/image`** (`/attach`) — attach images to the next prompt: `/image <path...>` (quote paths with spaces), `/image` lists attachments, `/image rm` removes the last, `/image clear` clears all. Images are also attached when an image file path is pasted into the composer or via `Ctrl+V` from the system clipboard; attachments are sent to omp in the RPC `images` field and shown as `[image N]` above the composer and `[image] mime` in the transcript.
- **`/tree`** — session tree navigation, summary, labels, search.
- **`/mcp`** — inspect and toggle servers from `mcp.json`, restart the RPC worker.
- **`/skills`** — `search`, `install`, `installed`, `update`, `uninstall`, `learned`, `forget` via `omp skill`.
- **`/models`** — model and reasoning-level picker; add (`a`) custom models to `models.yml` (provider, id, endpoint, key/env, context window, reasoning).
- **`/settings`** — theme, animation speed, terminal title preset and speed, auto-compaction/retry, `keepMenusOpen`, long-turn collapsing, abort-generation key (`Shift+Esc` by default), and other local settings.
- **`/title`** — terminal title preset and speed: `/title <1-6|id> [speed]`; with no argument shows the current preset.
- **`/prompts`** — user prompts list; `Enter` jumps, `R` rewinds via `navigate_tree` and restores text to the composer.
- **`/goal`** — session goal mode via RPC `goal`: `/goal <objective>`, `/goal set <objective>`, `/goal show`, `/goal pause`, `/goal resume`, `/goal drop`. With no argument it opens the active/paused goal menu or prompts for an objective. The info bar shows `Goal` with token usage.
- **`/guided-goal`** — in-chat interview before creating a goal: the agent probes 5 fields (binary success criteria, verification method, attempt cap, scope boundaries, stop/escalation conditions), then calls the hidden `goal` tool with `op: "create"`. The argument is a rough objective.
- **`/btw`** — side question via RPC `btw`: `/btw <question>` streams the answer in a sheet; `/btw` opens history. Keys: `f` follow-up, `c` copy, `Esc` cancel a running answer or close.
- **`/loop`** — repeat a prompt: `/loop` (or `off`/`stop`) disables; `/loop compact` toggles compaction between iterations; `/loop reset` resets the counter and timer; `/loop resume` continues after a pause; `/loop [count|duration] [--while|--until '<cmd>'] [prompt]` starts a loop. `count` is a positive integer (`10`), `duration` is `30s`, `10m`, or `1h`. With no prompt the loop is `armed`: the next ordinary user prompt becomes the loop prompt. The condition command runs through a shell in the session cwd: `0` — continue, `1` — stop, `>=2`/error/signal — error and disable; for `--until` `0` stops the loop (condition satisfied), for `--while` `1` stops it (condition no longer holds). Cancelling the current turn (`Shift+Esc`, or `Esc` with `cancelWithEsc: true`) sets `>> loop paused`; `/loop resume` continues (immediately when idle). While a loop is active, ordinary typing during a turn is sent as a single steer.
- **`/fresh`** — resets provider stream state without clearing the transcript; mock shows a notice, real RPC forwards `/fresh` to omp and renders `command_output` as a notice.
- **`/precise`** — prompt-only precision mode; omp 19.6.1 has no classifier/Jev mode over RPC, so an extension injects a system-prompt instruction (tools are not filtered).

### Agent Hub

`/agents` (`/subagents`), `Alt+A`, or `Ctrl+S` opens the live subagent roster for the session (RPC `get_subagents`):

- status, agent, task, current tool, usage/preview;
- `Enter` — open the selected agent transcript (`get_subagent_messages`);
- `m` — send a steering message via `steer_subagent`;
- `x` — kill a running agent via `cancel_subagent`;
- `r` — refresh; `Esc` — back/close.

## Plan mode

`/plan [on|off|task]` or `Alt+Shift+P`.

Starting with `omp 19.8.3`, the native RPC plan mode is used: `/plan on|off`, `get_state.planModeEnabled`, the `propose` tool and an approval-select with a plan preview. State stays in sync with `omp`, and `/plan <task>` enables the mode and immediately sends the task.

On `omp < 19.8.3` (including 19.6.1), shigma-code loads the fallback extension `src/backend/plan-mode-extension.ts`: a read-only planning instruction is appended to the system prompt; tools are not filtered or blocked. The info bar shows `>> plan mode`.

## Vibe mode

`/vibe [on|off|task]`.

`omp` does not expose `/vibe` in RPC mode (it is TUI-only), so shigma-code loads `src/backend/vibe-mode-extension.ts`. On enable the extension registers persistent worker tools `vibe_spawn`, `vibe_send`, `vibe_wait`, `vibe_kill`, `vibe_list` (workers are headless `omp --mode rpc-ui` subprocesses over JSONL RPC) and adds them to the active tool set without filtering or blocking existing tools. `fast`/`good` flavor is a worker role label; the worker uses omp's configured model. A director instruction is appended to the top-level session's system prompt: use available tools directly (including `read`, `edit`, and `bash`) when appropriate, delegate independent or large workstreams to workers via `vibe_*` tools, and verify results by reading files; `task` is a fallback when `vibe_*` tools are unavailable. Worker subagents get the prompt without the director instruction. The info bar shows `>> vibe mode`; the mode and worker processes reset on session switch/clear (`/new`, `/fork`, `/sessions`, `/clear`).

## Precise mode

`/precise [on|off|task]`.

omp 19.6.1 has no native precise/Jev classifier over RPC, so shigma-code loads the prompt-only extension `src/backend/precise-mode-extension.ts`: it appends a requirement for rigorous, verified answers and minimal changes to the system prompt; tools are not filtered or blocked. The info bar shows `>> precise mode`. The mode resets on session switch/clear.

## Context and prompt trimming

The `src/backend/harness-tuning-extension.ts` extension is loaded into every RPC session and trims avoidable model context:
- appends a no-emoji instruction to the system prompt (`Do not use emojis or emoticons in your responses.`);
- removes the MCP mount section (`o2ctl mcp mount|unmount|...`) from the `bash` description when the request has no active MCP tools; with MCP servers present the block stays;
- removes long `(configured models: ... else ...; your model if none is usable)` fallback chains from the `task` description's `# Available Agents` list while preserving agent names, read-only/tools/descriptions and availability;
- after each response (`agent_end`), drops already-delivered/ephemeral context for subsequent requests: subagent/background results (`async-result`, `async-notify`, `launch-completion`), IRC messages (`irc:incoming`, `irc:relay`, `irc:workpool`), stale `eval-state-context`, `mid-run-todo-nudge`, `todo-error-reminder` and `date-cwd-reminder`;
- removes completed/dropped goals and completed/abandoned/cancelled todo items from `goal-mode-context`/`todo_context`: active goals and open todos stay, empty phases and fully closed todo blocks are dropped. The session history in the UI and JSONL is left intact; only what is sent to the model is filtered.

## Mode auto-switch

Plan, vibe and precise are mutually exclusive: enabling vibe disables plan/precise silently (no `Exit plan mode first.` error and no extra notice), and enabling plan or precise silently disables the others. An active session goal (`/goal`) still blocks vibe/precise with the `Exit goal mode first.` notice. On session switch (`/new`, `/fork`, `/sessions`) and `/clear`, vibe, precise, and loop reset; plan persists (as `permissionMode` in config). `/loop reset` resets only the loop counter and timer.

## Loop

Local orchestration lives in `src/features/management/services/loop.ts` (omp 19.6.1 has no loop mode via RPC). Syntax and semantics are listed with the slash commands above: count/duration limits, `--while`/`--until` shell conditions, pause on cancelling the current turn (`Shift+Esc`, or `Esc` with `cancelWithEsc: true`), `/loop resume`, `/loop compact` (compaction between iterations continues after `compaction_end`, including skipped/no-op). Loop state resets on session switch, `/new`, `/fork`, and `/clear`.

## Fresh

`/fresh` is omp's built-in slash command that resets provider stream state without clearing the transcript. In `--mock` a deterministic notice is shown; with a real backend the command is forwarded to omp and its `command_output` is shown as a notice.

## Guided goal

`/guided-goal [rough objective]` — an in-chat interview after which the agent creates a goal via the hidden `goal` tool. The command is registered by the `src/backend/guided-goal-extension.ts` extension (omp 19.6.1 does not execute the built-in `/guided-goal` over RPC-ui). The extension adds `goal` to the active tool set while preserving the rest, and sends a hidden custom message with the interview template (it is not shown as a user bubble).

The template pins down 5 fields: binary/deterministic success criteria, verification method, attempt cap, scope boundaries, and stop/escalation conditions. Once all are settled, the agent calls `goal(op: "create")` with the objective structured as `## Objective`, `## Success criteria`, `## Verification`, `## Boundaries`, `## Stop conditions`. A `goal_updated` with the created goal ends the interview and keeps `goal` active; on dropped/completed or session switch/clear the extension removes `goal` if it added it itself.

Pre-start checks: active plan/vibe/precise require leaving the mode (`Exit plan mode first.` etc.); an active goal reports `Goal mode is already active...`, a paused one reports `Resume the current goal first...`; an unavailable goal tool reports `Goal mode is disabled. Enable it in settings (goal.enabled).`. In `--mock` a deterministic interview question is shown.

## Configuration

User config path: `$XDG_CONFIG_HOME/shigma-code/config.json` or `~/.config/shigma-code/config.json` (override with `--config`).

Main fields:

```json
{
  "theme": "claude-dark",
  "permissionMode": "default",
  "animationSpeed": 0.6,
  "copyOnSelect": false,
  "keepMenusOpen": false,
  "collapseLongTurns": true,
  "toolDisplayVariant": 2,
  "cancelWithEsc": false
}
```

Environment variables:

- `OMP_BIN` — path to the `omp` binary;
- `PI_CODING_AGENT_DIR` — `omp` config/session directory;
- `SHIGMA_STREAM_STALL_WARN_MS` / `SHIGMA_STREAM_STALL_ABORT_MS` (alias `SHIGMA_STREAM_STALL_RETRY_MS`) — `Stalled` warning and the interval between unlimited `resume` attempts after a silent stream; the turn ends only when the user interrupts it;
- `SHIGMA_CRASH_LOG` — crash dump path;
- `SHIGMA_RSS_LIMIT_MB` / `SHIGMA_HEAP_LIMIT_MB` — memory guard limits.

## Diagnostics

- **Stall watchdog**: after 45 s of silence in a pure LLM stream, the Gen Bar shows `Stalled (no tokens for Ns)`; after 90 s `shigma-code` automatically regenerates the answer with `omp resume` and keeps retrying indefinitely until the user interrupts the turn (`Shift+Esc`/`Ctrl+C`). Active tools, `wait`, subagents, and the auto-retry timer do not trigger it.
- **Log**: `$XDG_STATE_HOME/shigma-code/shigma.log` (fallback `/tmp/shigma-code.log`), rotated to `.1`. View it with `/logs`.
- **Crash dump**: `/tmp/shigma-crash.log` (or `SHIGMA_CRASH_LOG`) containing stack, cause, memory stats, recent RPC events, and stderr.
- **Terminal restoration**: on `SIGINT`/`SIGTERM`/`SIGHUP`/`SIGQUIT`/errors, mouse tracking, Kitty keyboard, bracketed paste, alternate screen, and raw mode are synchronously reset.

## omp version

The RPC contract is pinned by `ompVersion` in `package.json` (currently `19.6.1`):

```bash
npm run check:omp
```

The script finds `omp` via `$OMP_BIN` / `~/.local/bin/omp` / `PATH` and verifies the version. Upgrading it is a deliberate change: bump `ompVersion`, review `docs/rpc.md` from `omp`, run the test suite, and run live checks.

## Architecture

| Layer | Files |
|---|---|
| Entry point / CLI / keys | `src/main.ts`, `src/features/resilience/cli-config.ts` |
| State and reducer | `src/state/{types,reducer,metrics,details,history,turn-groups}.ts` |
| Transcript and formatting | `src/ui/transcript.ts`, `src/format/{tools,commands,dock,paste,osc52}.ts` |
| TUI | `src/ui/app.ts`, `src/ui/{animation,generation-status,input-keymap,styled}.ts` |
| Backend | `src/backend/{rpc,mock,types,rpc-chunk,transport-proxy,plan-mode-extension,precise-mode-extension}.ts` |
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
