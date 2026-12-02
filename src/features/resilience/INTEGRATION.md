# Интеграция `src/features/resilience/` в shigma code

Модуль не импортирует `App`, `OmpRpcBackend`, тему или редьюсер проекта: всё
подключается через структурные типы и колбэки. Ничего в существующих файлах
этот модуль не меняет.

## 1. Что экспортирует `index.ts`

| Экспорт | Назначение |
|---|---|
| `TextSelection`, `finishSelection` | drag-выделение по строкам, извлечение текста с гуттером |
| `copyText`, `osc52` | OSC 52, UTF-8, tmux-DCS, короткий статус `Copied N chars` |
| `resolveCtrlCAction`, `performCtrlC` | матрица Ctrl+C: copy → abort → clear input → exit |
| `buildTranscriptLines`, `transcriptText` | блоки ленты → `TranscriptLine[]` для выделения |
| `RingLog`, `RpcWatchdog`, `restartOnSameSession`, `createRestarter`, `requestFrame`, `waitForReady` | stderr-буфер, состояние обрыва, рестарт на той же сессии |
| `LogsModal` | `/logs` и `L` при падении (рамка `--rule`, фон `--bg`, скролл) |
| `findMatches`, `TranscriptSearch`, `SearchBarController`, `formatSearchBar`, `SearchBar` | Ctrl+F поиск по ленте и однострочная панель |
| `truncateToolOutput`, `toolOutputLines` | лимит 500 строк / 64 KB и маркер `... truncated N lines` |
| `ThinkTagParser` | fallback ` thinking…</think>` внутри `text_delta`, включая тег, разрезанный посимвольно |
| `closeOpenCodeFence`, `sanitizeAbortedText` | закрытие оборванного ``` перед Markdown-рендером |
| `parseCliArgs`, `HELP_TEXT` | `-c/--continue`, `-r/--resume`, `-m/--model`, `-p/--print`, `--theme`, `--mock`, `--config`, `-h`, `-v` |
| `ConfigStore`, `loadConfig`, `saveConfig`, `configPath` | `~/.config/shigma-code/config.json`, graceful read-only |
| `styled`, `highlightSegments` | части StyledText и подсветка выделения |

## 2. `OmpRpcBackend` (read-only контракт)

Добавить в backend (или в обёртку вокруг него) три вещи:

1. **stderr в кольцо.** Там, где уже есть `child.stderr.on("data")`:

```ts
child.stderr.on("data", (chunk) => {
  watchdog.noteStderr(String(chunk));
  options.log?.(String(chunk).trimEnd()); // не парсить stderr как протокол
});
```

2. **кадры и ready.** В `handleFrame`:

```ts
watchdog.noteFrame(frame);            // ready → markReady(), success:false → error-лог
if (frame.type === "ready") {
  this.supportsExclude = frame.supportsBashExcludeFromContext === true;
  // ...
}
```

3. **выход процесса.**

```ts
child.on("exit", (code, signal) => {
  watchdog.handleExit(code, signal, this.disposed);
  if (!this.disposed) this.emit({ type: "notice", level: code === 0 ? "info" : "error", text: `omp завершился (код ${code})` });
});
```

4. **sessionFile.** Backend уже получает `get_state`; сохраняйте
`data.sessionFile` в поле `sessionFile`, чтобы рестартер открыл ту же сессию без
дополнительного запроса. Если поля нет — `restartOnSameSession` сам отправит
`get_state` перед остановкой.

5. **рестарт.** `OmpRpcBackend.start()` создаёт новый процесс; для повторных
рестартов нужен актуальный воркер:

```ts
let current: RpcWorker = backend;
const restarter = () => restartOnSameSession({
  current,
  start: () => {
    backend = new OmpRpcBackend(options);
    backend.start();
    current = backend;
    return backend;
  },
  log: watchdog.log,
});
watchdog = new RpcWatchdog({ log, restarter, onState: (state) => app.setRpcState(state) });
```

`restartOnSameSession` проходит `negotiate_protocol` v2, затем
`open_session(<dirname(sessionFile)>)`; если в директории открылась другая
сессия — добивает `switch_session(<точный файл>)`. Экранный транскрипт не
очищается: это забота `App`, рестартер только возвращает процесс в ту же сессию.

## 3. `App` / `main.ts`

### Ctrl+C

Вызывать **до** старых обработчиков выхода:

```ts
const extracted = selection.extract(transcriptLines);
performCtrlC(
  { selectionText: extracted.text, isStreaming: state.streaming, inputText: app.getInput() },
  {
    copy: (text) => copyText(text, { env: process.env }),
    clearSelection: () => { selection.clear(); app.clearSelectionHighlight(); },
    abort: () => backend.abort(),
    clearInput: () => app.setInput(""),
    exit: () => shutdown(0),
    status: (text) => app.setNotice(text),
  },
);
```

Правило жёсткое: при непустом выделении копируется **только** текст; `abort` и
`exit` не вызываются.

### Выделение мышью

`App` рендерит строки сам. Нужно построить те же строки в `TranscriptLine[]`
(одна строка = один экранный ряд, `gutter` — ширина номеров/гуттера):

```ts
const lines = buildTranscriptLines(state.blocks, {
  thinkingVisible: !state.thinkingHidden,
  expandedThinking: new Set(state.blocks.filter((b) => b.kind === "thinking" && b.expanded).map((b) => b.id)),
  expandedTools: new Set(state.blocks.filter((b) => b.kind === "tool" && b.expanded).map((b) => b.id)),
  gutter: 6,
});
```

На каждый интерактивный ряд (Box):

```ts
box.onMouseDown = (event) => selection.begin({ row: rowOf(event.y), col: event.x });
box.onMouseDrag = (event) => { selection.update({ row: rowOf(event.y), col: event.x }); rerenderHighlights(); };
box.onMouseUp = (event) => {
  selection.finish({ row: rowOf(event.y), col: event.x });
  const result = finishSelection(selection, lines, {
    copyOnSelect: config.copyOnSelect,
    copy: (text) => copyText(text),
    clear: () => selection.clear(),
  });
  if (result.status) app.setNotice(result.status);
  rerenderHighlights();
};
```

`highlightSegments(line.text, selection.spansForRow(lines, row))` даёт части с
`bg` для подсветки. Строки с `selectable: false` и гуттер не копируются.

### Поиск Ctrl+F

```ts
const search = new SearchBarController(state.blocks, {
  onChange: (s) => { searchBar.setState(s); app.requestRender(); },
});
const searchBar = new SearchBar(renderer, theme);
```

- В общем `keypress`: `if (search.isOpen && search.handleKey(key)) return;`
- `Ctrl+F` → `search.open()`, `Esc` закрывает, `Enter`/`n` — следующее,
  `Shift+Enter`/`N` — предыдущее.
- `search.search.current` содержит `blockId`, `field`, `line`, `start/end`,
  `collapsed`; по `blockId` App скроллит к блоку и рисует подсветку.
- На `app.setState(next)` вызывать `search.setBlocks(next.blocks)`.

### Логи и падение RPC

```ts
const openLogs = () => new LogsModal(renderer, theme, {
  entries: watchdog.log.entries(),
  onCopy: (text) => copyText(text),
  onClose: () => { logs = undefined; app.requestRender(); },
});
```

- `/logs` и `L` при `watchdog.stateValue.status === "disconnected"`.
- В инфобаре показывать `watchdog.statusLine()`:
  `RPC disconnected (code 7) · [R] Restart on same session · [L] Logs`.
- `R` → `await watchdog.restart()`. После `ready` спиннер больше не висит,
  `restarts` увеличивается.
- `LogsModal.handleKey` уже принимает `↑/↓`, `PgUp/PgDn`, `Home/End`, `c`, `Esc`.

### Стрим и тулзы

- Вместо прямого `assistant_text` из `text_delta`:

```ts
const routed = thinkParser.push(delta);          // только если провайдер шлёт  thinking в text_delta
if (routed.thinking) applyEvent({ type: "thinking_delta", id, delta: routed.thinking });
if (routed.text) applyEvent({ type: "assistant_text", id, delta: routed.text });
```

На `assistant_end`/`agent_end` вызвать `thinkParser.flush()` и сбросить парсер.
`thinking`-события от omp обрабатывать как раньше; fallback нужен только для
локальных моделей.

- Перед сохранением `tool_result.output`:

```ts
const safe = truncateToolOutput(output, { maxLines: 500, maxBytes: 64 * 1024 });
block.output = safe.text; // маркер "... truncated N lines" уже внутри
```

- Перед Markdown-рендером оборванного ответа: `sanitizeAbortedText(text)`.

## 4. CLI и конфиг

```ts
const options = parseCliArgs(process.argv.slice(2));
if (options.help) { console.log(HELP_TEXT); return; }
if (options.version) { console.log("shigma-code 0.1.0"); return; }
const store = new ConfigStore({ path: options.configPath });
if (store.loadWarning) watchdog.log.push("warn", store.loadWarning); // → /logs
```

- `-c/--continue`: после `ready` вызвать `open_session` для cwd (не CLI `-r`).
- `-r/--resume <id>`: `switch_session` по id/пути.
- `-m/--model`: `set_model` после `ready`.
- `-p/--print <prompt>`: один prompt и выход.
- `--theme`, `--mock`, `--config` — локальные флаги.
- `ConfigStore.set({...})` не бросает: при read-only возвращает
  `{ ok:false, warning }`; значение остаётся в памяти. Warning показывать в `/logs`.

Config keys: `theme`, `permissionMode`, `hideThinking`, `autoCollapseThinking`,
`copyOnSelect`, `dockExpanded`.

## 5. Тесты

```bash
# unit + PTY только этого модуля
node --experimental-strip-types --test src/features/resilience/__tests__/*.test.ts
# если установлен bun
bun test src/features/resilience/

# типы только модуля
./node_modules/.bin/tsc -p src/features/resilience/tsconfig.json --noEmit
```

`demo-harness.ts` запускается без omp:

```bash
node --experimental-ffi --experimental-strip-types \
  src/features/resilience/demo-harness.ts --mode selection
# mode: selection | search | logs | crash
```

## 6. Чеклист переименования `shigma` → `shigma code`

Скан репозитория (read-only, без node_modules) показывает: часть уже
переименована, часть осталась. Ниже полный список мест.

### Уже сделано (проверить перед merge)

| Файл | Строка | Значение |
|---|---|---|
| `package.json` | 2 | `"name": "shigma-code"` |
| `package.json` | 7 | `"bin": { "shigma-code": "./src/main.ts" }` |
| `README.md` | 1 | `# shigma code` |
| `src/main.ts` | 3, 5 | doc-комментарий `shigma-code` |
| `src/ui/app.ts` | 511 | заголовок шапки `shigma code` |
| `tests/pty.test.ts` | 68 | `/shigma code v19\.4\.0/` |

### Осталось/требует решения

| Файл | Строка | Что сделать |
|---|---|---|
| `package-lock.json` | 2, 8 | `"name": "shigma-tui"` → `"shigma-code"` (лучше `npm install --package-lock-only`) |
| `package-lock.json` | 14 | bin-ключ `"shigma"` → `"shigma-code"` |
| `tests/pty.test.ts` | 76 | ожидает `shigma-tui` как имя проекта в инфобаре; зависит от имени каталога репозитория, а не от бинарника. Если каталог остаётся `shigma-tui` — не менять; если переименовывается — обновить |
| `tests/pty.test.ts` | 164 | слишком общий `/shigma/`; заменить на `/shigma code/` |
| `tests/live.test.ts` | 16 | temp-файл `/tmp/shigma-live-diff.txt` → `/tmp/shigma-code-live-diff.txt` (опционально) |
| `tests/live.test.ts` | 40, 82 | `line.includes("shigma")` → `includes("shigma code")` |
| `tests/live.test.ts` | 44 | regex пути `/tmp/shigma-live-diff.txt` синхронно с строкой 16 |
| `src/features/management/{index,types}.ts` | 2 | комментарии «модуля управления shigma» (чужой модуль; координация) |
| `src/features/management/demo-harness.ts` | 267, 403, 520 | temp-пути и заголовок `shigma management` (чужой модуль; координация) |

### Проверено и не требует правок

- `Dockerfile`, `.dockerignore`, `omp-config/`, `plan` — вхождений `shigma` нет.
- `src/themes/*`, `src/state/*`, `src/format/*` — вхождений нет.
- `src/features/resilience/*` уже использует `shigma-code` в CLI, help и путях
  конфига (`~/.config/shigma-code/config.json`).
- `README.md` после строки 1 больше не содержит `shigma`; команды `npm run`
  сами по себе переименования не требуют.

### Финальный прогон после переименования

```bash
./node_modules/.bin/tsc -p src/features/resilience/tsconfig.json --noEmit
node --experimental-strip-types --test src/features/resilience/__tests__/*.test.ts
# плюс тесты первого/третьего агента, когда их правки завершены
```
