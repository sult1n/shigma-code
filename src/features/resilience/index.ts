/**
 * Публичный API модуля resilience.
 */
export * from "./types.ts";

export {
	TextSelection,
	osc52,
	copyText,
	resolveCtrlCAction,
	performCtrlC,
	finishSelection,
	type SelectionPoint,
	type SelectionSpan,
	type SelectionText,
	type CopyResult,
	type CopyDeps,
	type CtrlCContext,
	type CtrlCAction,
	type CtrlCDeps,
} from "./selection.ts";

export {
	RingLog,
	RpcWatchdog,
	restartOnSameSession,
	createRestarter,
	requestFrame,
	waitForReady,
	type WatchdogStatus,
	type WatchdogState,
	type RestartReport,
	type WatchdogOptions,
	type RestartSameSessionOptions,
} from "./rpc-watchdog.ts";

export {
	findMatches,
	TranscriptSearch,
	formatSearchBar,
	SearchBarController,
	type SearchField,
	type SearchMatch,
	type SearchOptions,
	type SearchResult,
	type SearchBarState,
	type SearchKey,
} from "./transcript-search.ts";

export {
	TokenSmoother,
	type SmoothableTokenEvent,
	type TokenSmootherOptions,
} from "./token-smoother.ts";

export {
	truncateToolOutput,
	ThinkTagParser,
	closeOpenCodeFence,
	sanitizeAbortedText,
	toolOutputLines,
	type TruncateOptions,
	type Truncated,
	type SanitizedDelta,
} from "./stream-sanitizer.ts";

export {
	parseCliArgs,
	HELP_TEXT,
	configPath,
	loadConfig,
	saveConfig,
	ConfigStore,
	DEFAULT_CONFIG,
	nodeConfigIO,
	type CliOptions,
	type ShigmaConfig,
	type PermissionMode,
	type ConfigIO,
	type LoadConfigResult,
	type SaveConfigResult,
} from "./cli-config.ts";

export {
	DiagnosticLogger,
	defaultCrashPath,
	defaultFallbackLogPath,
	defaultLogPath,
	stateDir,
	type DiagnosticIO,
	type DiagnosticLevel,
	type DiagnosticLoggerOptions,
} from "./diagnostics.ts";
export { LogsModal, formatEntry, type LogsModalOptions } from "./ui/logs-modal.ts";
export { SearchBar } from "./ui/search-bar.ts";
export { highlightSegments, styled, type Part } from "./ui/styled.ts";
