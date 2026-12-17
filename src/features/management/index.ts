/**
 * Публичный API модуля управления shigma.
 * Всё, что нужно для подключения к App, описано в INTEGRATION.md.
 */

export * from "./types.ts";

export {
	RpcActions,
	createRpcActions,
	type RpcActionsOptions,
	type RpcOpenSessionResult,
	type RpcMessagesPage,
	type RpcRequestOptions,
} from "./services/rpc-actions.ts";

export {
	defaultSessionsRoot,
	canonicalPath,
	encodeSessionCwd,
	sessionDirForCwd,
	indexSessions,
	readSessionSummary,
	findSession,
	formatSessionRow,
	openSessionSafely,
	splitModelRef,
	flattenEntries,
	type SessionSummary,
	type SessionIndexOptions,
	type OpenSessionOutcome,
	type OpenSessionTarget,
	type OpenSessionDeps,
} from "./services/session-store.ts";

export {
	buildTreeFromEntries,
	activePathIds,
	flattenTree,
	entryKind,
	entryPreview,
	treePrefix,
	formatTreeRow,
	treeLines,
	loadSessionTree,
	TreeController,
	type TreeRow,
	type TreeJumpOutcome,
	type EntryKind,
} from "./services/tree.ts";

export {
	resolveMcpPaths,
	readMcpConfigFile,
	loadMcpLayers,
	effectiveMcpServers,
	readMcpSnapshot,
	setMcpServerEnabled,
	writeJsonAtomic,
	applyMcpAndRestart,
	countActiveMcpServers,
	type McpConfigPaths,
	type McpConfigFile,
	type McpEffectiveServer,
	type McpSnapshot,
	type McpScope,
	type McpSource,
	type ManagedRpcWorker,
	type McpRestartOptions,
	type McpRestartResult,
	type SetMcpEnabledResult,
} from "./services/mcp-manager.ts";

export {
	BUILTIN_COMMANDS,
	buildCommandIndex,
	searchCommands,
	commandItems,
	buildFileIndex,
	searchFiles,
	fileItems,
	isIgnored,
	detectTrigger,
	applyCompletion,
	AutocompleteController,
	type CommandIndex,
	type FileEntry,
	type FileSearchResult,
	type AutocompleteTrigger,
	type AutocompleteState,
	type AutocompleteOptions,
	type FileIndexOptions,
} from "./services/autocomplete.ts";

export {
	SettingsStore,
	DEFAULT_SETTINGS,
	SETTING_ROWS,
	describeSettings,
	cycleTheme,
	type ManagementSettings,
	type SettingsChange,
	type SettingsStorage,
	type BooleanSettingKey,
} from "./services/settings-store.ts";

export {
	normalizeUiRequest,
	normalizeAskQuestions,
	buildUiResponse,
	isDialogRequest,
	isPresentationRequest,
	presentationText,
	isSheetDialog,
	type UiDialogResult,
} from "./services/extension-ui.ts";

export { fuzzyScore, fuzzyRank, fuzzyAllTokens, type FuzzyResult } from "./services/fuzzy.ts";

export { ModalFrame, type ModalFrameOptions, type RowView } from "./ui/frame.ts";
export { AskSheet, type AskSheetOptions } from "./ui/ask-sheet.ts";
export { AgentHubModal, agentStatusKey, formatSubagentTranscript, type AgentHubActions, type AgentHubModalOptions } from "./ui/agent-hub.ts";
export { ModalPicker, fitParts, type ModalPickerOptions, type PickerActivation } from "./ui/modal-picker.ts";
export { InputModal, type InputModalOptions } from "./ui/input-modal.ts";
export { ModelPickerModal, type ModelPickerActions, type ModelPickerModalOptions } from "./ui/model-picker.ts";
export {
	SessionPickerModal,
	type SessionPickerActions,
	type SessionPickerModalOptions,
} from "./ui/session-picker.ts";
export { TreeModal, type TreeModalActions, type TreeModalOptions } from "./ui/tree-modal.ts";
export { McpModal, type McpModalOptions, type McpReconnectResult } from "./ui/mcp-modal.ts";
export { SettingsModal, type SettingsModalOptions, type SettingsModalActions } from "./ui/settings-modal.ts";
export { AutocompletePopup, type AutocompletePopupOptions } from "./ui/autocomplete-popup.ts";
export {
	ExtensionDialogModal,
	type ExtensionDialogOptions,
} from "./ui/extension-dialog.ts";

export {
	ManagementController,
	type ManagementControllerOptions,
	type ManagementModal,
} from "./controller.ts";
