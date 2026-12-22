# shigma code

[Русский](README.md) · [English](README.en.md)

Минималистичный терминальный интерфейс для агента **oh-my-pi** (`omp`).  
Это не форк `omp`: отдельное приложение на TypeScript/OpenTUI, которое общается с `omp --mode rpc-ui` по JSONL (protocol v2). Для разработки и UI-тестов есть полностью детерминированный `--mock`-режим.

## Возможности

- **Транскрипт**: markdown, блоки `Thinking` с раскрытием, однострочные карточки инструментов, раскрашенные diff'ы, сворачиваемые серии шагов длинного хода, футер с моделью, временем хода, `tok/s` и контекстом.
- **Стриминг инструментов**: 4 варианта live-отображения аргументов tool call — `1` live 1-line, `2` auto-tail (последние 3 строки, по умолчанию), `3` full stream, `4` gen bar only. Настраивается полем `toolDisplayVariant` в `config.json` (`1`–`4` или id: `live-line`, `auto-tail`, `full-stream`, `gen-bar`) и в `/settings → Tool display`.
- **Композер**: отправка, follow-up и steer во время стрима, очередь сообщений с edit/remove/promote, многострочный ввод, история промптов, `!cmd` / `!!cmd` для прямого shell, вложения-картинки (`Ctrl+V` из буфера, вставка пути к файлу или `/image <path>`; `Backspace` в начале ввода или клик по `×` убирает последнюю, не стирая текст).
- **Автодополнение**: `/` — встроенные и динамические команды `omp` (скиллы, MCP-промпты), `@` — fuzzy-поиск файлов с учётом `.gitignore`.
- **Навигация**: прокрутка колесом и `PageUp`/`PageDown` (полстраницы; `Shift` — полная страница), пауза автопрокрутки, поиск `Ctrl+F`, переходы между промптами, `Esc+Esc` → `/prompts`.
- **Запуск**: стартовая градиентная анимация маскота и `shigma code` прямо в заголовке приложения, как welcome-intro в omp; отключается `SHIGMA_NO_SPLASH=1`.
- **Заголовок терминала**: 6 анимированных пресетов (`omp Classic`, `Claude Sparkle`, `Scanner Wave`, `Quiet Pulse`, `Rich Telemetry`, `Shigma Geometric`) с состояниями idle/thinking/writing/tool/agents/ask/done/error, таймером и папкой. По умолчанию пресет 2 (`Claude Sparkle`) со скоростью `0.60x`; выбор в `/settings` или `/title <1-6|id> [speed]`; при выходе заголовок шелла восстанавливается; отключается `SHIGMA_NO_TITLE=1`.
- **Выделение и копирование**: drag-выделение мышью в транскрипте и выделение текста в prompt (`Shift+стрелки`, `Ctrl+Shift+A` — весь prompt); `Ctrl+C` копирует выделение в буфер через OSC 52, без выделения очищает prompt; одиночный левый клик сбрасывает выделение; `/copy` последнего ответа; пробелы на границах мягкого переноса сохраняются при копировании.
- **Панели управления**: `/model`, `/thinking`, `/sessions`, `/tree`, `/mcp`, `/skills`, `/agents` (Agent Hub), `/settings`, `/theme`, `/logs`, `/prompts`.
- **Agent Hub**: живой ростер субагентов, preview, просмотр транскрипта, steer и kill.
- **Plan mode**: `/plan [on|off|task]`; на `omp >= 19.8.3` — нативный RPC plan mode с approval плана, на старых версиях — fallback-расширение с промпт-инструкцией; индикатор `>> plan mode` в инфобаре.
- **Vibe mode**: `/vibe [on|off|task]` — режим директора: расширение регистрирует persistent worker tools `vibe_spawn`/`vibe_send`/`vibe_wait`/`vibe_kill`/`vibe_list` (headless `omp --mode rpc-ui` subprocess'ы) и добавляет их в активный набор при включении; prompt директора разрешает использовать доступные инструменты самому (включая `read`/`edit`/`bash`) и делегировать независимые или крупные потоки работы этим tools, `task` — fallback; flavor `fast`/`good` — роль-метка, воркер использует настроенную модель omp; индикатор `>> vibe mode` в инфобаре.
- **Precise mode**: `/precise [on|off|task]` — prompt-only fallback с требованием точных, проверенных ответов (без Jev-классификатора в RPC 19.6.1); индикатор `>> precise mode` в инфобаре.
- **Автопереключение режимов**: plan, vibe и precise взаимно исключаются — включение одного тихо выключает другой; goal по-прежнему блокирует vibe/precise с `Exit goal mode first.`
- **Loop**: `/loop [count|duration] [--while|--until '<cmd>'] [prompt]` — локальная оркестрация повторных ходов с лимитами, shell-условиями, паузой при отмене текущего хода (`Shift+Esc`, или `Esc` при `cancelWithEsc: true`) и опциональной компакцией между итерациями; индикатор `>> loop`, `>> loop 2/10`, `>> loop paused`.
- **Fresh**: `/fresh` сбрасывает состояние provider-сессии через встроенную slash-команду omp, не очищая транскрипт.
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
| `Ctrl+C` | Копировать выделение в транскрипте/prompt → отменить ход → очистить ввод → выйти (по приоритету) |
| `Ctrl+V` | Прикрепить картинку из системного буфера (нативный clipboard OpenTUI, fallback `wl-paste`/`xclip`/`pngpaste`) |
| `Backspace` в начале ввода / `×` | Убрать последнюю прикреплённую картинку (или конкретную по клику `×`), сохраняя текст prompt |
| `Ctrl+Shift+A` | Выделить весь текст prompt (для копирования через `Ctrl+C`) |
| `↑` / `↓` | История промптов (с сохранением черновика) |
| `Ctrl+↑` / `Ctrl+↓` | Переход к предыдущему/следующему промпту |
| `PageUp` / `PageDown` / `End` | Прокрутка ленты на полстраницы / возврат к низу; `Shift+PageUp`/`Shift+PageDown` — полная страница |
| `Ctrl+F` | Поиск по транскрипту |
| `Ctrl+T` | Скрыть/показать тело всех `Thinking` |
| `Ctrl+O` | Раскрыть/свернуть все тулзы и серии шагов |
| `Ctrl+H` | Свернуть/раскрыть серии шагов |
| `Ctrl+D` | Раскрыть/свернуть dock с todos, субагентами и фоновыми джобами; `Esc` сворачивает раскрытую панель, `PageUp`/`PageDown` прокручивают её содержимое |
| `Alt+P` | Пикер моделей |
| `Alt+Shift+P` | Переключить plan mode |
| `Alt+A` / `Ctrl+S` | Открыть Agent Hub |
| `Tab` / `Enter` / `Esc` в автокомплите | Вставить / выполнить / скрыть меню |

Клик мышью раскрывает отдельный `Thinking`, инструмент или серию шагов; колесо мыши листает ленту.

В модальных инпут-окнах (`InputModal`: `/goal`, `/tree` rename, extension input/editor, custom instructions; `/ask`; `/btw` follow-up; форма добавления модели; `/find`/search bar) работают `Ctrl+A`/`Ctrl+E`/`Ctrl+W`/`Ctrl+U`/`Ctrl+K`, `Alt+Backspace`, `Ctrl+Left`/`Ctrl+Right`, `Alt+B`/`Alt+F`, `Home`/`End`, стрелки и `Delete`, а также русская раскладка. Главный композер использует собственные `TEXTAREA_KEY_BINDINGS`.

## Слэш-команды и панели

Встроенные команды: `/model` (`/models`, `/switch`), `/image` (`/attach`), `/thinking` (`/effort`), `/plan`, `/vibe`, `/precise`, `/loop`, `/fresh`, `/goal`, `/guided-goal`, `/btw`, `/sessions` (`/resume`), `/tree`, `/mcp`, `/skills`, `/agents` (`/subagents`), `/settings`, `/theme`, `/title`, `/prompts` (`/rewind`), `/name`, `/new`, `/fork`, `/compact`, `/handoff`, `/export`, `/clear`, `/copy`, `/find`, `/logs`, `/help`, `/quit` (`/exit`).

Динамический каталог `omp` (`available_commands_update`) добавляет команды скиллов и MCP-промптов. Команды, которых нет в локальном обработчике `shigma-code`, отправляются в `omp` как prompt, если они присутствуют в его каталоге.

- **`/sessions`** — выбор сессии, переключение, fork, новая сессия, удаление (`d` + `y`), фильтр. Строки списка всегда однострочные (модель не показывается, длинный prompt обрезается с `…`); `Tab` раскрывает полный prompt выбранной сессии. По умолчанию показывает сессии всех проектов; `a` переключает на текущий проект, `r` — refresh. Сессии субагентов `task` скрываются; сессии persistent vibe-воркеров хранятся в отдельном `vibe-sessions` и в список не попадают.
- **`/image`** (`/attach`) — прикрепить картинки к следующему prompt: `/image <path...>` (пути с пробелами в кавычках), `/image` — список, `/image rm` — убрать последнюю, `/image clear` — очистить. Картинка также прикрепляется при вставке пути к файлу в композер и по `Ctrl+V` из системного буфера обмена; вложения уходят в omp в RPC-поле `images` и отображаются строкой `[image N]` над вводом (с `×` для удаления) и `[image] mime` в транскрипте.
- **`/tree`** — дерево сессии: переход, summary, метки, поиск.
- **`/mcp`** — просмотр и переключение серверов из `mcp.json`, перезапуск RPC-воркера.
- **`/skills`** — `search`, `install`, `installed`, `update`, `uninstall`, `learned`, `forget` через `omp skill`.
- **`/models`** — выбор модели и уровня reasoning; добавление (`a`) пользовательских моделей в `models.yml` (provider, id, endpoint, key/env, context window, reasoning).
- **`/settings`** — тема, скорость анимаций, пресет и скорость заголовка терминала, auto-compaction/retry, `keepMenusOpen`, сворачивание длинных ходов, клавиша отмены генерации (`Shift+Esc` по умолчанию) и другие локальные настройки.
- **`/title`** — пресет заголовка терминала и скорость: `/title <1-6|id> [speed]`; без аргументов показывает текущий пресет.
- **`/prompts`** — список пользовательских промптов; `Enter` — переход, `R` — откат через `navigate_tree` с возвратом текста в инпут.
- **`/goal`** — цель сессии через RPC `goal`: `/goal <objective>`, `/goal set <objective>`, `/goal show`, `/goal pause`, `/goal resume`, `/goal drop`. Без аргумента открывает меню активной/приостановленной цели или запрашивает objective. В инфобаре показывается `Goal` с расходом токенов.
- **`/guided-goal`** — интервью в чате перед созданием цели: агент задаёт вопросы по 5 полям (бинарные критерии успеха, метод проверки, лимит попыток, границы scope, условия остановки/эскалации), затем сам вызывает скрытый tool `goal` с `op: "create"`. Аргумент — черновая цель.
- **`/btw`** — побочный вопрос через RPC `btw`: `/btw <question>` стримит ответ в панели, `/btw` открывает историю. В панели: `f` — follow-up, `c` — копировать, `Esc` — отменить выполняющийся ответ или закрыть.
- **`/loop`** — повтор промпта: `/loop` (или `off`/`stop`) выключает; `/loop compact` переключает компакцию между итерациями; `/loop reset` сбрасывает счётчик и таймер; `/loop resume` продолжает после паузы; `/loop [count|duration] [--while|--until '<cmd>'] [prompt]` запускает цикл. `count` — положительное целое (`10`), `duration` — `30s`, `10m`, `1h`. Без prompt цикл `armed`: следующий обычный пользовательский промпт становится loop prompt. Команда условия выполняется shell'ом в cwd сессии: `0` — continue, `1` — stop, `>=2`/ошибка/сигнал — ошибка и выключение; для `--until` `0` останавливает цикл (условие выполнено), для `--while` `1` останавливает (условие больше не держится). Отмена текущего хода (`Shift+Esc`, или `Esc` при `cancelWithEsc: true`) ставит `>> loop paused`; `/loop resume` продолжает (сразу, если idle). Во время активного loop обычный ввод во время хода уходит как steer один раз.
- **`/fresh`** — сброс provider stream state без очистки транскрипта; в mock показывает notice, в реальном RPC пробрасывает `/fresh` в omp (`command_output` отображается notice).
- **`/precise`** — prompt-only режим точности; в RPC-режиме omp 19.6.1 нет классификатора/Jev-режима, поэтому используется расширение с инструкцией в системном промпте (инструменты не фильтруются).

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

`omp` не отдаёт `/vibe` в RPC-режиме (это TUI-only режим), поэтому `shigma-code` подключает расширение `src/backend/vibe-mode-extension.ts`. При включении расширение регистрирует persistent worker tools `vibe_spawn`, `vibe_send`, `vibe_wait`, `vibe_kill`, `vibe_list` (воркеры — headless `omp --mode rpc-ui` subprocess'ы с JSONL RPC) и добавляет их в активный набор tools, не фильтруя и не блокируя существующие инструменты. Flavor `fast`/`good` — роль-метка воркера; воркер использует настроенную модель omp. В системный промпт top-level сессии добавляется инструкция директора: использовать доступные инструменты самому (включая `read`, `edit` и `bash`), когда это уместно, делегировать независимые или крупные потоки работы воркерам через `vibe_*` tools и проверять результат чтением файлов; `task` — fallback, если `vibe_*` tools недоступны. Воркеры-субагенты получают промпт без инструкции директора. В инфобаре появляется `>> vibe mode`; режим и worker-процессы сбрасываются при смене/очистке сессии (`/new`, `/fork`, `/sessions`, `/clear`).

## Precise mode

`/precise [on|off|task]`.

В RPC-режиме omp 19.6.1 нет нативного precise/Jev-классификатора, поэтому `shigma-code` подключает prompt-only расширение `src/backend/precise-mode-extension.ts`: в системный промпт добавляется требование точных проверенных ответов и минимальных изменений; инструменты не фильтруются и не блокируются. В инфобаре появляется `>> precise mode`. Режим сбрасывается при смене/очистке сессии.

## Контекст и промпт

Расширение `src/backend/harness-tuning-extension.ts` подключается ко всем RPC-сессиям и уменьшает лишний контекст модели:
- в системный промпт добавляется запрет смайликов/эмодзи в ответах (`Do not use emojis or emoticons in your responses.`);
- из описания `bash` убирается MCP-блок (`o2ctl mcp mount|unmount|...`), если в запросе нет активных MCP-tools; при наличии MCP-серверов блок остаётся;
- из `# Available Agents` описания `task` убираются раздутые цепочки `(configured models: ... else ...; your model if none is usable)`, при этом имена агентов, read-only/инструменты/описания и доступность сохраняются;
- после каждого ответа (`agent_end`) из контекста следующих запросов убираются уже доставленные/отработанные служебные сообщения: результаты субагентов и фоновых задач (`async-result`, `async-notify`, `launch-completion`), IRC (`irc:incoming`, `irc:relay`, `irc:workpool`), устаревшие `eval-state-context`, `mid-run-todo-nudge`, `todo-error-reminder` и `date-cwd-reminder`;
- из `goal-mode-context`/`todo_context` удаляются завершённые/брошенные цели и пункты todo (`completed`, `abandoned`, `cancelled`): активная цель и открытые todo остаются, пустые фазы и целиком закрытые todo-блоки убираются. Сама история сессии в UI и JSONL не изменяется — фильтруется только то, что отправляется модели.

## Автопереключение режимов

Plan, vibe и precise взаимно исключаются: включение vibe выключает plan/precise (без ошибки `Exit plan mode first.` и без лишнего notice), включение plan или precise тихо выключает остальные. Активная цель сессии (`/goal`) по-прежнему блокирует vibe/precise с notice `Exit goal mode first.`. При смене сессии (`/new`, `/fork`, `/sessions`) и `/clear` сбрасываются vibe, precise и loop; plan сохраняется (как `permissionMode` в конфиге). `/loop reset` сбрасывает только счётчик и таймер loop.

## Loop

Локальная оркестрация в `src/features/management/services/loop.ts` (omp 19.6.1 не имеет loop mode в RPC). Синтаксис и семантика — в разделе слэш-команд выше: лимиты count/duration, shell-условия `--while`/`--until`, пауза при отмене текущего хода (`Shift+Esc`, или `Esc` при `cancelWithEsc: true`), `/loop resume`, `/loop compact` (компакция между итерациями с продолжением после `compaction_end`, включая skipped/no-op). Loop сбрасывается при смене сессии, `/new`, `/fork` и `/clear`.

## Fresh

`/fresh` — встроенная slash-команда omp, которая сбрасывает provider stream state без очистки транскрипта. В `--mock` показывается детерминированное notice, в реальном RPC команда пробрасывается в omp и её `command_output` выводится как notice.

## Guided goal

`/guided-goal [rough objective]` — интервью в чате, после которого агент создаёт цель через скрытый tool `goal`. Команду регистрирует расширение `src/backend/guided-goal-extension.ts` (в RPC-ui omp 19.6.1 встроенный `/guided-goal` не исполняется). Расширение добавляет `goal` в активный набор tools, сохраняя остальные, и отправляет hidden custom сообщение с шаблоном интервью (в чате оно не показывается как пользовательский bubble).

Шаблон требует уточнить 5 полей: бинарные/детерминированные критерии успеха, метод проверки, лимит попыток, границы scope и условия остановки/эскалации. Когда все поля согласованы, агент вызывает `goal(op: "create")` с objective в структуре `## Objective`, `## Success criteria`, `## Verification`, `## Boundaries`, `## Stop conditions`. После `goal_updated` с созданной целью интервью завершается и `goal` остаётся активным; при dropped/completed/смене или очистке сессии расширение убирает `goal`, если добавляло его само.

Перед стартом доступны проверки: активные plan/vibe/precise требуют выйти из режима (`Exit plan mode first.` и т.п.); активная цель даёт `Goal mode is already active...`, приостановленная — `Resume the current goal first...`; при недоступном goal tool — `Goal mode is disabled. Enable it in settings (goal.enabled).`. В `--mock` показывается детерминированный вопрос интервью.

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
  "toolDisplayVariant": 2,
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
| Backend | `src/backend/{rpc,mock,types,rpc-chunk,transport-proxy,plan-mode-extension,precise-mode-extension}.ts` |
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
