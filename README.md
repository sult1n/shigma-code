# shigma code

[Русский](README.md) · [English](README.en.md)

Минималистичный терминальный интерфейс для агента **oh-my-pi** (`omp`).  
Это не форк `omp`: отдельное приложение на TypeScript/OpenTUI, которое общается с `omp --mode rpc-ui` по JSONL (protocol v2). Для разработки и UI-тестов есть полностью детерминированный `--mock`-режим.

## Возможности

- **Транскрипт**: markdown, блоки `Thinking` с раскрытием, однострочные карточки инструментов, раскрашенные diff'ы, сворачиваемые серии шагов длинного хода, футер с моделью, временем хода, `tok/s` и контекстом.
- **Композер**: отправка, follow-up и steer во время стрима, очередь сообщений с edit/remove/promote, многострочный ввод, история промптов, `!cmd` / `!!cmd` для прямого shell.
- **Автодополнение**: `/` — встроенные и динамические команды `omp` (скиллы, MCP-промпты), `@` — fuzzy-поиск файлов с учётом `.gitignore`.
- **Навигация**: прокрутка колесом и `PageUp`/`PageDown`, пауза автопрокрутки, поиск `Ctrl+F`, переходы между промптами, `Esc+Esc` → `/prompts`.
- **Выделение и копирование**: drag-выделение мышью, `Ctrl+C` в буфер через OSC 52, `/copy` последнего ответа; пробелы на границах мягкого переноса сохраняются при копировании.
- **Панели управления**: `/model`, `/thinking`, `/sessions`, `/tree`, `/mcp`, `/skills`, `/agents` (Agent Hub), `/settings`, `/theme`, `/logs`, `/prompts`.
- **Agent Hub**: живой ростер субагентов, preview, просмотр транскрипта, steer и kill.
- **Plan mode**: `/plan [on|off|task]`; на `omp >= 19.8.3` — нативный RPC plan mode с approval плана, на старых версиях — fallback-расширение с промпт-инструкцией; индикатор `>> plan mode` в инфобаре.
- **Vibe mode**: `/vibe [on|off|task]` — режим директора: промпт-инструкция делегировать работу воркерам через `task`; индикатор `>> vibe mode` в инфобаре.
- **Анимации**: сдержанные анимации `Thinking`, тулзов, субагентов, плашек промптов и отмены; скорость настраивается на лету.
- **Раскладка**: горячие клавиши (`Ctrl+C`, `Ctrl+W`, `Ctrl+A/E/U/K`, `Alt+P` и другие) работают и при русской раскладке (ЙЦУКЕН).
- **Устойчивость**: stall watchdog с авто-перегенерацией зависшего стрима, ретраи RPC, кольцевой лог, crash-dump, аккуратный сброс терминала при выходе.

## Требования

- **Node.js >= 26.4.0** (требование OpenTUI).
- Установленный **omp** (`$OMP_BIN`, `~/.local/bin/omp` или `omp` в `PATH`) с настроенными моделями (основной конфиг — `~/.omp/agent/models.yml`, legacy `models.json` поддерживается как fallback).
- Для работы с реальным агентом — доступ к выбранному провайдеру модели.

## Установка и запуск

```bash
npm install

npm run mock                 # детерминированная mock-сессия, без сети и модели
npm start                    # реальный omp --mode rpc-ui
npm start -- --theme tokyo-night --cwd /path/to/project
```

CLI:

```text
Usage: shigma [options]   (alias: shigma-code)

  -c, --continue            продолжить последнюю сессию в текущем каталоге
  -r, --resume <id>         открыть сессию по id или пути
  -m, --model <provider/id> стартовая модель
  -p, --print <prompt>      запустить интерактивный TUI сразу с этим prompt
      --cwd <dir>           рабочая директория
      --theme <id>          цветовая тема
      --mock                детерминированный mock backend
      --config <path>       путь к config.json
  -h, --help                справка
  -v, --version             версия
```

## Клавиши

| Клавиша | Действие |
|---|---|
| `Enter` | Отправить; во время стрима — поставить follow-up в очередь |
| `Alt+Enter` / `Ctrl+Enter` | Steer в текущий ход |
| `Shift+Enter` / `Ctrl+J` | Перенос строки в композере |
| `Alt+↑` | Вернуть первый элемент очереди в инпут |
| `Esc` | Закрыть оверлей / снять выделение; `Esc+Esc` на пустом инпуте — `/prompts` |
| `Shift+Esc` | Отменить активный ход/генерацию (по умолчанию; `cancelWithEsc: true` возвращает отмену по `Esc`) |
| `Ctrl+C` | Копировать выделение → отменить ход → очистить ввод → выйти (по приоритету) |
| `↑` / `↓` | История промптов (с сохранением черновика) |
| `Ctrl+↑` / `Ctrl+↓` | Переход к предыдущему/следующему промпту |
| `PageUp` / `PageDown` / `End` | Прокрутка ленты / возврат к низу |
| `Ctrl+F` | Поиск по транскрипту |
| `Ctrl+T` | Скрыть/показать тело всех `Thinking` |
| `Ctrl+O` | Раскрыть/свернуть все тулзы и серии шагов |
| `Ctrl+H` | Свернуть/раскрыть серии шагов |
| `Ctrl+D` | Раскрыть/свернуть dock с todos, субагентами и фоновыми джобами |
| `Alt+P` | Пикер моделей |
| `Alt+Shift+P` | Переключить plan mode |
| `Alt+A` / `Ctrl+S` | Открыть Agent Hub |
| `Tab` / `Enter` / `Esc` в автокомплите | Вставить / выполнить / скрыть меню |

Клик мышью раскрывает отдельный `Thinking`, инструмент или серию шагов; колесо мыши листает ленту.

## Слэш-команды и панели

Встроенные команды: `/model` (`/models`, `/switch`), `/thinking` (`/effort`), `/plan`, `/vibe`, `/goal`, `/btw`, `/sessions` (`/resume`), `/tree`, `/mcp`, `/skills`, `/agents` (`/subagents`), `/settings`, `/theme`, `/prompts` (`/rewind`), `/name`, `/new`, `/fork`, `/compact`, `/handoff`, `/export`, `/clear`, `/copy`, `/find`, `/logs`, `/help`, `/quit` (`/exit`).

Динамический каталог `omp` (`available_commands_update`) добавляет команды скиллов и MCP-промптов. Команды, которых нет в локальном обработчике `shigma-code`, отправляются в `omp` как prompt, если они присутствуют в его каталоге.

- **`/sessions`** — выбор сессии, переключение, fork, новая сессия, удаление (`d` + `y`), фильтр. По умолчанию показывает сессии всех проектов; `a` переключает на текущий проект, `r` — refresh.
- **`/tree`** — дерево сессии: переход, summary, метки, поиск.
- **`/mcp`** — просмотр и переключение серверов из `mcp.json`, перезапуск RPC-воркера.
- **`/skills`** — `search`, `install`, `installed`, `update`, `uninstall`, `learned`, `forget` через `omp skill`.
- **`/models`** — выбор модели и уровня reasoning; добавление (`a`) пользовательских моделей в `models.yml` (provider, id, endpoint, key/env, context window, reasoning).
- **`/settings`** — тема, скорость анимаций, auto-compaction/retry, `keepMenusOpen`, сворачивание длинных ходов, клавиша отмены генерации (`Shift+Esc` по умолчанию) и другие локальные настройки.
- **`/prompts`** — список пользовательских промптов; `Enter` — переход, `R` — откат через `navigate_tree` с возвратом текста в инпут.
- **`/goal`** — цель сессии через RPC `goal`: `/goal <objective>`, `/goal set <objective>`, `/goal show`, `/goal pause`, `/goal resume`, `/goal drop`. Без аргумента открывает меню активной/приостановленной цели или запрашивает objective. В инфобаре показывается `Goal` с расходом токенов.
- **`/btw`** — побочный вопрос через RPC `btw`: `/btw <question>` стримит ответ в панели, `/btw` открывает историю. В панели: `f` — follow-up, `c` — копировать, `Esc` — отменить выполняющийся ответ или закрыть.

### Agent Hub

`/agents` (`/subagents`), `Alt+A` или `Ctrl+S` открывают ростер субагентов текущей сессии (RPC `get_subagents`):

- статус, агент, задача, текущий инструмент, usage/preview;
- `Enter` — транскрипт выбранного агента (`get_subagent_messages`);
- `m` — отправить сообщение через `steer_subagent`;
- `x` — остановить running-агента через `cancel_subagent`;
- `r` — обновить список; `Esc` — назад/закрыть.

## Plan mode

`/plan [on|off|task]` или `Alt+Shift+P`.

Начиная с `omp 19.8.3` используется нативный RPC plan mode: `/plan on|off`, `get_state.planModeEnabled`, инструмент `propose` и approval-select с preview плана. Состояние синхронизируется с `omp`, `/plan <task>` включает режим и сразу отправляет задачу.

На `omp < 19.8.3` (включая 19.6.1) подключается fallback-расширение `src/backend/plan-mode-extension.ts`: в системный промпт добавляется read-only инструкция, инструменты не фильтруются и не блокируются. В инфобаре появляется `>> plan mode`.

## Vibe mode

`/vibe [on|off|task]`.

`omp` не отдаёт `/vibe` в RPC-режиме (это TUI-only режим), поэтому `shigma-code` подключает расширение `src/backend/vibe-mode-extension.ts`. Оно добавляет в системный промпт инструкцию директора: делегировать работу воркерам через `task`, проверять результат через `read`, не менять файлы самому и не запускать shell; инструменты не фильтруются и не блокируются. Воркеры-субагенты получают промпт без инструкции директора. В инфобаре появляется `>> vibe mode`. Режим сбрасывается при смене сессии (`/new`, `/fork`, `/sessions`).

## Конфигурация

Пользовательский конфиг: `$XDG_CONFIG_HOME/shigma-code/config.json` или `~/.config/shigma-code/config.json` (переопределяется `--config`).

Основные поля:

```json
{
  "theme": "claude-dark",
  "permissionMode": "default",
  "animationSpeed": 0.6,
  "copyOnSelect": false,
  "keepMenusOpen": false,
  "collapseLongTurns": true,
  "cancelWithEsc": false
}
```

Переменные окружения:

- `OMP_BIN` — путь к бинарю `omp`;
- `PI_CODING_AGENT_DIR` — каталог конфига/сессий `omp`;
- `SHIGMA_STREAM_STALL_WARN_MS` / `SHIGMA_STREAM_STALL_ABORT_MS` (алиас `SHIGMA_STREAM_STALL_RETRY_MS`) — порог `Stalled` и интервал бесконечных попыток `resume` после зависшего стрима; ход не завершается ошибкой, пока его не прервёт пользователь;
- `SHIGMA_CRASH_LOG` — путь crash-dump;
- `SHIGMA_RSS_LIMIT_MB` / `SHIGMA_HEAP_LIMIT_MB` — аварийные лимиты памяти.

## Диагностика

- **Stall watchdog**: при 45 с тишины чистого LLM-стрима в Gen Bar появляется `Stalled (no tokens for Ns)`; через 90 с `shigma-code` автоматически перегенерирует ответ через `omp resume` и повторяет попытки бесконечно, пока пользователь не прервёт ход (`Shift+Esc`/`Ctrl+C`). Активные тулзы, `wait`, субагенты и auto-retry таймер не запускают watchdog.
- **Лог**: `$XDG_STATE_HOME/shigma-code/shigma.log` (fallback `/tmp/shigma-code.log`), ротация в `.1`. Смотреть можно через `/logs`.
- **Crash-dump**: `/tmp/shigma-crash.log` (или `SHIGMA_CRASH_LOG`) со stack, cause, памятью, последними RPC-событиями и stderr.
- **Терминал**: на `SIGINT`/`SIGTERM`/`SIGHUP`/`SIGQUIT`/ошибках синхронно сбрасываются mouse tracking, Kitty keyboard, bracketed paste, alternate screen и raw mode.

## Версия omp

RPC-контракт закреплён полем `ompVersion` в `package.json` (сейчас `19.6.1`):

```bash
npm run check:omp
```

Скрипт ищет `omp` по `$OMP_BIN` / `~/.local/bin/omp` / `PATH` и проверяет соответствие версии. Обновление версии — осознанное изменение: поднять `ompVersion`, сверить `docs/rpc.md` из `omp`, прогнать тесты и живые проверки.

## Архитектура

| Слой | Файлы |
|---|---|
| Точка входа / CLI / клавиши | `src/main.ts`, `src/features/resilience/cli-config.ts` |
| Состояние и редьюсер | `src/state/{types,reducer,metrics,details,history,turn-groups}.ts` |
| Транскрипт и форматирование | `src/ui/transcript.ts`, `src/format/{tools,commands,dock,paste,osc52}.ts` |
| TUI | `src/ui/app.ts`, `src/ui/{animation,generation-status,input-keymap,styled}.ts` |
| Backend | `src/backend/{rpc,mock,types,rpc-chunk,transport-proxy,plan-mode-extension}.ts` |
| Управление и модалки | `src/features/management/` |
| Устойчивость и диагностика | `src/features/resilience/` |
| Темы | `src/themes/` |

Поток данных: `omp --mode rpc-ui` (JSONL) → `OmpRpcBackend`/`RpcActions` → события `BackendEvent` → reducer `UiState` → `App` (OpenTUI). `ManagementController` и модалки работают через тот же транспорт `RpcActions`.

## Разработка и тесты

```bash
npm run typecheck     # tsc --noEmit
npm test              # юнит + PTY-тесты (node:test)
npm run check:omp     # проверка версии omp
npm run bench         # бенчмарк рендера
```

Правила тестирования UI и протокола описаны в [`AGENTS.md`](AGENTS.md):

- после UI-изменений — живые сценарии в `tui-test` со скриншотами и визуальной проверкой;
- для изменений протокола/модалок/сессий — также живые тесты с **реальным `omp`** без `--mock`;
- перед живым запуском синхронизировать `src/` в установленную копию, если приложение запускается через wrapper `shigma`/`shigma-code`.

Структура тестов:

- `tests/**` — сквозные PTY-тесты, layout, клавиши, сессии, меню, resize, stall/retry;
- `src/**/__tests__` — юнит-тесты состояния, форматирования, RPC, менеджмента, resilience и UI.

## Ограничения

- `Agent Hub` работает с live-субагентами через RPC (`get_subagents` / `get_subagent_messages` / `steer_subagent` / `cancel_subagent`); отдельного RPC для revive parked/killed агентов в `omp` нет.
- `MCP: N servers` в инфобаре считает включённые серверы из `mcp.json`, а не живые соединения (`omp` не отдаёт список соединений в используемом RPC-контракте).
- `% cached` и `cost` собираются из usage, но не выводятся в инфобар.
- Часть TUI-only фич `omp` (например, отдельные панели marketplace/Agent definitions, voice/dictation, Vim mode, кастомные keybindings) в `shigma-code` пока не реализована; серверные slash-команды из каталога `omp` при этом могут пробрасываться как prompt.
