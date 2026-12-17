# shigma code

Минималистичный TUI поверх бэкенда **oh-my-pi** (`omp`). Не форк: отдельное приложение,
которое говорит с `omp --mode rpc-ui` по JSONL (protocol v2), плюс `--mock` для UI-разработки.

## Запуск

```bash
npm install

npm run mock          # детерминированная тестовая сессия, без модели
npm start             # omp --mode rpc-ui; промпт → реальный агент
npm start -- --theme tokyo-night --cwd /path
```

`omp` ищется по `$OMP_BIN`, затем `~/.local/bin/omp`, затем `PATH`.
Модель и ключ — из конфига omp (`~/.omp/agent/models.json`).

## Версия omp

RPC-контракт закреплён на **omp 19.4.0** — это поле `ompVersion` в `package.json`.
Проверка установленной версии:

```bash
npm run check:omp
```

Скрипт читает `ompVersion`, берёт `$OMP_BIN` / `~/.local/bin/omp` / `omp` и падает
при несовпадении. Обновление версии — осознанное изменение: поднять `ompVersion`,
сверить `docs/rpc.md`, прогнать `npm run typecheck`, `npm test` и `npm run test:live`.

## Тесты

```bash
npm run typecheck
npm test              # юнит + PTY (клавиши, SGR-мышь, темы) на 100x34 и 80x24
npm run test:live     # живой omp + модель: bash-вызов, клик-раскрытие
```

## Архитектура

| Слой | Файлы |
|---|---|
| Состояние | `src/state/{types,reducer,metrics}.ts` — чистый редьюсер, tok/s, контекст |
| Формат | `src/format/tools.ts` — однострочные резюме `Read/Edited/Ran/Searched` |
| Темы | `src/themes/` — 6 встроенных + пользовательские JSON с валидацией |
| UI | `src/ui/app.ts` (OpenTUI flexbox, `onMouseDown` на блоках), `src/ui/styled.ts` |
| Бэкенды | `src/backend/mock.ts`, `src/backend/rpc.ts` (`OmpRpcBackend`) |
| Вход | `src/main.ts` — CLI, слэш-команды, клавиши |

## Что реализовано

- Alternate screen, фон `#111111` из темы, транскрипт скроллится, композер и статус-бар закреплены снизу.
- Шапка в ленте: маскот, имя+версия, модель, cwd.
- Плашка пользователя на всю ширину (`userBg`), без боковых рамок.
- `✻ Thinking · 4.8s · N tokens · ▸ expand`, без курсива, один цвет/кегль в свёрнутом и раскрытом виде;
  клик раскрывает **один** блок, `Ctrl+T` скрывает все.
- Тулзы однострочные жирные: `● Read ~/.zshrc (lines 110–118)`, `● Edited ~/.zshrc (+1 -1)`,
  `● Ran …`; цвет точки по статусу; клик раскрывает **один** тулз, `Ctrl+O` — все, без тостов.
- Длинный завершённый ход сворачивает промежуточные шаги в `✻ Thought for … · ▸ expand`;
  клик и `Ctrl+O` раскрывают, `Ctrl+H` сворачивает/раскрывает серии шагов.
- Ответ: нейтральная точка `●` (`--fg`) + Markdown (OpenTUI); под каждым ответом футер
  `└ mode · model · duration · tok/s` слева и `N% context used` справа. Зелёная точка — только тулзы.
- Композер: две линии `#343432`, `> ` без плейсхолдера, Enter — отправка, `Shift+Enter`/`Ctrl+J` — перенос,
  `Esc`/`Ctrl+C` — выход или abort.
- **Анимации (сдержанные)**: вращающаяся звезда активного `Thinking` (`· ✢ ✳ ✶ ✻ ✽`, каждые 2 базовых тика;
  у завершённого — статичный оранжевый `✻`), пульс `●` выполняющегося тулза и `~400ms` `--success`-вспышка
  строки резюме после успеха (упавшие остаются `--warn`), мини-спиннеры `◐ ◓ ◑ ◒` активных субагентов
  в инспекторе (после завершения — статичная зелёная `●`), `~420ms` подсветка выбранной плашки промпта
  при `Ctrl+↑`/`Ctrl+↓` и `/prompts` jump, плавное `--warn → --rule` затухание верхней линии композера
  при отмене по `Esc`. В полном простое анимационный таймер остановлен. Скорость:
  `/settings → Animation speed` (`animationSpeed` в `config.json`,
  диапазон `0.20–2.00`, по умолчанию `0.60x` ≈ `83ms`; `1.00x` = `50ms`, пресеты `0.35x / 0.60x / 1.00x / 1.60x`),
  применяется на лету без перезапуска.
- **Plan mode**: `/plan [on|off]` или `Alt+Shift+P`. omp 19.4.0 не отдаёт plan mode в RPC, поэтому
  shigma-code подключает собственное расширение (`src/backend/plan-mode-extension.ts`): на время режима
  write/edit/ast_edit/eval убираются из активных тулзов и блокируются хуком, а в системный промпт
  добавляется read-only инструкция планирования. В инфобаре появляется `>> plan mode`.
- **Agent Hub**: `/agents` (`/subagents`), `Alt+A`, `Ctrl+S` — живой ростер субагентов через RPC
  `get_subagents`: статус, задача, текущий инструмент, preview, `Enter` — транскрипт
  (`get_subagent_messages`), `m` — steer (`steer_subagent`), `x` — kill (`cancel_subagent`), `r` — refresh.
- Нижний 2-строчный инфобар из реального состояния: `model • thinking | ▓░░░░░░░░░░░ pct / окно`
  (бар всегда 12 клеток: заполнено `▓`, пусто `░`; при 1% — ровно одна клетка, без `(auto)`, `% cached` и `$cost`)
  и `проект | MCP: N servers [| >> plan mode] | ctrl+o ctrl+t ctrl+f ctrl+h`. Весь UI-хром — на английском.
- Диффы `edit`/`write`: из `result.details.diff` omp (` 1|…`, `-2|…`, `+2|…`) с номерами строк,
  `-` красным (`--warn`), `+` зелёным (`--success`); у `write` без diff показывается содержимое файла.
- `/plan [on|off]` (Alt+Shift+P) — настоящий plan mode; `/theme <name>`, `/clear`, `/help`, `/quit`; `/settings` меняет `Animation speed`; `/model` и `/models` открывают пикер моделей;
  `/thinking [level]` меняет/циклит уровень; `/sessions`/`/resume`, `/tree`, `/mcp`, `/skills`, `/settings`,
  `/fork`, `/handoff`, `/export` — модалки и RPC-команды модуля `features/management`.
- **Автокомплит `/`**: как только ввод начинается с `/`, над композером появляется список команд
  (встроенные + динамический каталог `available_commands_update`/`get_available_commands`: скиллы,
  MCP-промпты). `↑/↓` — выбор, `Tab` — вставить, `Enter` — выполнить, клик — выполнить, `Esc` — скрыть
  (ввод не очищается). Видимое окно скользит за курсором, снизу индикатор `N/M`. `@` — fuzzy-поиск файлов
  с учётом `.gitignore`.
- **`/sessions`**: реальные JSONL-сессии (`prompt · model · N msgs`), Enter переключает сессию и
  перезагружает ленту через `get_messages`; `d` + `y` удаляет файл сессии (активную — с переходом
  на соседнюю или новую).
- **`/skills`**: `search`, `install`, `installed`, `update`, `uninstall`, `learned`, `forget`;
  команды выполняются через `omp skill` и показываются в отдельной шторке.
- **`/models`**: `a` добавляет пользовательскую модель в `models.yml` (provider, id, baseUrl,
  key/env/!command, contextWindow, reasoning), `d` + `y` удаляет её; RPC-воркер перезапускается
  на том же `sessionFile`.

## Ограничения (честно)

- `rpc_chunk` (v2-фрагментация кадров >1 MiB) собирается до 64 MiB; этого хватает для истории
  сессий, но гигантские tool-результаты всё ещё могут не поместиться.
- `extension_ui_request` уходит в хендлер и рисует TUI-диалоги (`select`/`confirm`/`input`/`editor`).
- `MCP: N servers` — RPC не отдаёт список подключений, поэтому считаются **включённые серверы из mcp.json**
  (user + project), а не живые соединения.
- `% cached` и `cost` по-прежнему собираются из `usage`, но в первую строку инфобара не выводятся.
- Очередь/steer во время стриминга не реализованы: `sendPrompt` всегда стартует новый ход.
- `PageUp/PageDown` не привязаны; скролл — колесом мыши (ScrollBox OpenTUI) и автопрокрутка к низу.

## Dock, шелл и повседневное (новое)

- **Dock над инпутом**: строка `☑ Todos 2/4: задача · ⚡ N agents (Xs) · ⚙ N bg jobs: cmd (Xs)  ▸ details`,
  авто-скрытие, `Ctrl+D` или клик раскрывают секции (`✓/●/○` todos, живые субагенты, фоновые джобы с `[kill]`, очередь).
- **`!cmd` / `!!cmd`**: прямой shell через RPC `bash`, `!!` — с `excludeFromContext` (проверяется
  `supportsBashExcludeFromContext` из `ready`); `Esc` шлёт `abort_bash`. В ленте — `● ! cmd` (+ `no-context`).
- **История промптов**: `↑`/`↓` с сохранением черновика.
- **Автоскролл**: `PageUp`/`PageDown` листают ленту и ставят паузу, появляется `↓ New output`, `End` возвращает вниз.
- **`/copy`**: последний ответ ассистента в буфер хоста через OSC 52 (+ DCS-обёртка в tmux).
- **Bell**: `\x07` по завершении хода дольше 5 с.

## Esc / Ctrl+C (сейчас)

- `Esc` никогда не выходит: закрывает оверлей (`/prompts`), снимает выделение, отменяет стрим
  (`abort_and_restore_queue` / `abort_bash`) со статусом `Cancelled`; `Esc+Esc` на пустом инпуте открывает `/prompts`.
- Выход — только `/quit` (`/exit`) или `Ctrl+C`: при пустом инпуте и простое — сразу; при стриме/тексте —
  первый `Ctrl+C` отменяет и пишет `Press Ctrl+C again to exit`, второй в течение 1.5 с выходит.
- Колесо мыши (`SGR 64/65`) листает ленту и включает паузу автоскролла (`↓ New output`).
- `/prompts`: список своих промптов, `Enter` — к сообщению, `R` — `navigate_tree`-откат с возвратом текста в инпут.

## Диагностика и падения

- **Stall watchdog**: если чистый LLM-стрим молчит 45 с — в Gen Bar появляется `Stalled (no tokens for Ns)`;
  через 90 с shigma автоматически перегенерирует ответ через `omp resume` (до 3 попыток), не завершая ход
  ошибкой `Stream stalled`. Активные тулзы/`wait`/субагенты и auto-retry таймер не запускают.

- Лог: `$XDG_STATE_HOME/shigma-code/shigma.log` (fallback `/tmp/shigma-code.log`), ротация ~1.5 MB в `.1`.
- Crash-dump: `/tmp/shigma-crash.log` (переопределяется `SHIGMA_CRASH_LOG`), содержит stack, cause,
  `rss`/`heapUsed`, последние RPC-события и stderr.
- `/logs` показывает кольцевой лог RPC и хвост файлового лога.
- На `SIGINT`/`SIGTERM`/`SIGHUP`/`SIGQUIT`/`uncaughtException`/`unhandledRejection` синхронно сбрасываются
  mouse tracking, Kitty keyboard, bracketed paste, alternate screen и raw mode.
- Раз в 10 секунд во время долгого хода пишется телеметрия (`rss`, `heapUsed`, `external`, блоки, таймеры).
