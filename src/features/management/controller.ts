/**
 * Единая точка подключения модуля к App:
 *   const management = new ManagementController({ renderer, theme, actions, cwd, ... });
 *   // в keypress: if (management.handleKey(key)) return;
 *   // в слэш-командах: if (await management.handleSlashCommand(name, arg)) return;
 */
import type { CliRenderer, KeyEvent, PasteEvent } from "@opentui/core";
import type {
	ExtensionUiRequest,
	ExtensionUiResponse,
	RpcFrame,
	SlashCommandInfo,
	ThemeTokens,
} from "./types.ts";
import { AgentHubModal } from "./ui/agent-hub.ts";
import { AutocompletePopup } from "./ui/autocomplete-popup.ts";
import { ExtensionDialogModal } from "./ui/extension-dialog.ts";
import { McpModal, type McpReconnectResult } from "./ui/mcp-modal.ts";
import { ModelPickerModal } from "./ui/model-picker.ts";
import { SessionPickerModal } from "./ui/session-picker.ts";
import { SkillsOutputModal } from "./ui/skills-output.ts";
import { SettingsModal } from "./ui/settings-modal.ts";
import { TreeModal } from "./ui/tree-modal.ts";
import {
	AutocompleteController,
	buildFileIndex,
	type AutocompleteState,
} from "./services/autocomplete.ts";
import { isPresentationRequest, normalizeUiRequest, presentationText } from "./services/extension-ui.ts";
import type { McpConfigPaths } from "./services/mcp-manager.ts";
import { SKILLS_USAGE, SkillManager, type SkillReport } from "./services/skill-manager.ts";
import type { RpcActions } from "./services/rpc-actions.ts";
import { SettingsStore } from "./services/settings-store.ts";

export type ManagementModal = "model" | "sessions" | "tree" | "mcp" | "settings" | "skills" | "extension" | "agents";

/** Lifecycle `ask`/`form` для строки в ленте. */
export type AskEvent =
	| { phase: "start"; id: string; request: ExtensionUiRequest }
	| {
			phase: "done";
			id: string;
			request: ExtensionUiRequest;
			response: ExtensionUiResponse;
			/** `n`-заметки: в RPC-ответе их нет, но в ленте показываем. */
			notes?: Record<string, string>;
	  };

export type ManagementControllerOptions = {
	renderer: CliRenderer;
	theme: ThemeTokens;
	actions: RpcActions;
	settings?: SettingsStore;
	cwd: string;
	sessionsRoot?: string;
	mcpPaths?: McpConfigPaths;
	themes?: readonly string[];
	onTheme?: (theme: string) => void;
	onNotice?: (message: string) => void;
	onEditorText?: (text: string) => void;
	/** Колбэк перед открытием любой шторки: скрыть autocomplete App. */
	onSheetOpen?: () => void;
	/** Колбэк после закрытия шторки: вернуть autocomplete/инспектор в layout. */
	onSheetClose?: () => void;
	/** `ask`/`form` начался или получил ответ — для ленты и bell. */
	onAskEvent?: (event: AskEvent) => void;
	/** Called after a session is opened/created; undefined = new session. */
	onSessionChanged?: (session: import("./services/session-store.ts").SessionSummary | undefined) => void;
	/** true, пока идёт генерация/стрим. */
	isGenerating?: () => boolean;
	/** Безопасно прервать текущий ход и дождаться сброса таймеров. */
	abortGeneration?: () => Promise<void>;
	/** Перезапуск RPC после изменения models.yml. */
	onModelsChanged?: () => Promise<void> | void;
	/** Перезапуск RPC-воркера с сохранением сессии (см. applyMcpAndRestart). */
	onMcpReconnect?: () => Promise<McpReconnectResult>;
	/** После установки/удаления скиллов перечитать их в RPC-воркере. */
	onSkillsChanged?: () => Promise<void> | void;
};

type AnyModal = {
	dismiss(): void;
	handleKey(key: KeyEvent): boolean;
	handlePaste?(event: PasteEvent): boolean;
	setTheme?(theme: ThemeTokens): void;
};

export class ManagementController {
	private readonly options: ManagementControllerOptions;
	private readonly actions: RpcActions;
	private readonly skills: SkillManager;
	private readonly autocomplete: AutocompleteController;
	private readonly popup: AutocompletePopup;
	private themeValue: ThemeTokens;
	private modal: AnyModal | undefined;
	private modalKind: ManagementModal | undefined;
	private agentsHub: AgentHubModal | undefined;
	private extension: ExtensionDialogModal | undefined;
	private extensionQueue: ExtensionUiRequest[] = [];
	private autocompleteState: AutocompleteState | null = null;
	private filesLoaded = false;
	private unsubscribeFrame: (() => void) | undefined;
	private catalog: SlashCommandInfo[] = [];
	private disposed = false;

	constructor(options: ManagementControllerOptions) {
		this.options = options;
		this.actions = options.actions;
		this.skills = new SkillManager({ cwd: options.cwd });
		this.themeValue = options.theme;
		this.autocomplete = new AutocompleteController({ cwd: options.cwd });
		this.popup = new AutocompletePopup(options.renderer, options.theme, {
			onPick: (item) => {
				const accepted = this.autocomplete.accept(this.lastText());
				void item;
				if (accepted) this.options.onEditorText?.(accepted.text);
				this.hideAutocomplete();
			},
			onWheel: (delta) => {
				this.autocomplete.move(delta);
				this.refreshAutocomplete();
			},
		});
		// Файлы индексируются лениво при первом `@`.
		this.subscribe();
		void this.loadCatalog();
	}

	get activeModal(): ManagementModal | undefined {
		return this.modalKind;
	}

	get activeExtension(): ExtensionUiRequest | undefined {
		return this.extension?.request;
	}

	get settingsStore(): SettingsStore | undefined {
		return this.options.settings;
	}

	/** Тема App поменялась — обновляем открытую модалку, extension и popup. */
	setTheme(theme: ThemeTokens): void {
		this.themeValue = theme;
		this.popup.setTheme(theme);
		this.modal?.setTheme?.(theme);
		this.extension?.setTheme?.(theme);
	}

	/** Слэш-команды управления. false — команда не наша. */
	async handleSlashCommand(name: string, argument = ""): Promise<boolean> {
		switch (name) {
			case "model":
			case "models":
			case "switch":
				void this.openModel(argument || undefined);
				return true;
			case "sessions":
			case "resume":
				this.openSessions();
				return true;
			case "tree":
				void this.options.abortGeneration?.().then(() => this.openTree());
				return true;
			case "mcp":
				this.openMcp();
				return true;
			case "skills":
				this.openSkills(argument);
				return true;
			case "settings":
				this.openSettings();
				return true;
			case "agents":
			case "subagents":
				this.openAgents();
				return true;
			case "new":
				return this.run(async () => {
					await this.options.abortGeneration?.();
					if (this.options.isGenerating?.()) {
						this.notice("Current turn did not stop; press Esc and retry");
						return;
					}
					const result = await this.actions.newSession();
					this.notice(result.cancelled ? "New session cancelled by extension" : "New session");
				});
			case "fork":
				return this.run(async () => {
					await this.options.abortGeneration?.();
					if (this.options.isGenerating?.()) {
						this.notice("Current turn did not stop; press Esc and retry");
						return;
					}
					const result = await this.actions.fork();
					this.notice(result.cancelled ? "Fork cancelled" : "Session forked");
				});
			case "clear":
				return this.run(async () => {
					const result = await this.actions.clearContext();
					this.notice(`Context cleared (${result.droppedCount} messages)`);
				});
			case "export":
				return this.run(async () => {
					const result = await this.actions.exportHtml(argument || undefined);
					this.notice(`Export: ${result.path}`);
				});
			case "handoff":
				return this.run(async () => {
					const result = await this.actions.handoff(argument || undefined);
					this.notice(result?.savedPath ? `Handoff: ${result.savedPath}` : "Handoff complete");
				});
			default:
				return false;
		}
	}

	/**
	 * Роутинг клавиш. Вызывать ПЕРЕД обработчиками App.
	 * true — клавиша поглощена.
	 */
	handleKey(key: KeyEvent): boolean {
		if (this.disposed) return false;
		if (this.extension) {
			this.extension.handleKey(key);
			return true;
		}
		if (this.modal) {
			this.modal.handleKey(key);
			return true;
		}
		// Alt+P — выбор модели.
		if ((key.meta || key.option) && key.name.toLowerCase() === "p") {
			void this.openModel();
			return true;
		}
		if (this.autocompleteState) {
			if (key.name === "escape") {
				this.hideAutocomplete();
				return true;
			}
			if (key.name === "up" || (key.ctrl && key.name === "p")) {
				this.autocomplete.move(-1);
				this.refreshAutocomplete();
				return true;
			}
			if (key.name === "down" || (key.ctrl && key.name === "n")) {
				this.autocomplete.move(1);
				this.refreshAutocomplete();
				return true;
			}
			if (key.name === "return" || key.name === "enter" || key.name === "tab") {
				const accepted = this.autocomplete.accept(this.lastText());
				this.hideAutocomplete();
				if (accepted) {
					this.options.onEditorText?.(accepted.text);
					return true;
				}
				return false;
			}
		}
		return false;
	}

	/** Роутинг bracketed paste: ввод модалок не связан с textarea композера. */
	handlePaste(event: PasteEvent): boolean {
		if (this.disposed) return false;
		if (this.extension) {
			this.extension.handlePaste(event);
			return true;
		}
		if (this.modal) {
			this.modal.handlePaste?.(event);
			return true;
		}
		return false;
	}

	/** Вызывать после каждого изменения текста композера. */
	onInputChanged(text: string, cursor = text.length): AutocompleteState | null {
		if (this.modal || this.extension) {
			this.hideAutocomplete();
			return null;
		}
		// Файлы для `@` грузим ДО update: иначе пустой список даёт state=null
		// и ленивая загрузка не срабатывает никогда.
		if (!this.filesLoaded && this.autocomplete.detect(text, cursor)?.kind === "mention") {
			this.autocomplete.ensureFiles(this.options.cwd);
			this.filesLoaded = true;
		}
		let state = this.autocomplete.update(text, cursor);
		this.inputText = text;
		this.autocompleteState = state;
		this.popup.update(state);
		return state;
	}

	/** Текст композера хранит App; контроллеру он нужен для accept. */
	private inputText = "";
	setInputText(text: string): void {
		this.inputText = text;
	}
	private lastText(): string {
		return this.inputText;
	}

	// ── модалки ──────────────────────────────────────────────────────────────

	openModel(initialQuery?: string): void {
		this.resetModal();
		const modal = new ModelPickerModal(this.options.renderer, this.themeValue, {
			actions: this.actions,
			initialQuery,
			keepOpen: this.options.settings?.current.keepMenusOpen ?? true,
			onModelsChanged: this.options.onModelsChanged,
			onChanged: (row, thinking) => this.notice(`Model: ${row.provider}/${row.id}${thinking ? ` · ${thinking}` : ""}`),
			onClose: () => this.clearModal("model"),
			onError: (message) => this.notice(`Model: ${message}`),
		});
		this.modal = modal;
		this.modalKind = "model";
	}

	openSessions(): void {
		this.resetModal();
		const modal = new SessionPickerModal(this.options.renderer, this.themeValue, {
			actions: this.actions,
			cwd: this.options.cwd,
			sessionsRoot: this.options.sessionsRoot,
			keepOpen: this.options.settings?.current.keepMenusOpen ?? true,
			isGenerating: this.options.isGenerating,
			abortGeneration: this.options.abortGeneration,
			onSessionChanged: (session) => this.options.onSessionChanged?.(session),
			onNotice: (message) => this.notice(message),
			onClose: () => this.clearModal("sessions"),
		});
		this.modal = modal;
		this.modalKind = "sessions";
	}

	openTree(): void {
		this.resetModal();
		const modal = new TreeModal(this.options.renderer, this.themeValue, {
			actions: this.actions,
			onEditorText: (text) => this.options.onEditorText?.(text),
			onNotice: (message) => this.notice(message),
			onClose: () => this.clearModal("tree"),
		});
		this.modal = modal;
		this.modalKind = "tree";
	}

	openMcp(): void {
		this.resetModal();
		const modal = new McpModal(this.options.renderer, this.themeValue, {
			cwd: this.options.cwd,
			paths: this.options.mcpPaths,
			onReconnect: this.options.onMcpReconnect,
			onNotice: (message) => this.notice(message),
			onSnapshot: (snapshot) => this.notice(`MCP: ${snapshot.activeCount} активных`),
			onClose: () => this.clearModal("mcp"),
		});
		this.modal = modal;
		this.modalKind = "mcp";
	}

	openSkills(argument = ""): void {
		const [verb = "", ...rest] = argument.trim().split(/\s+/).filter(Boolean);
		const report = (title: string, task: () => Promise<SkillReport>): void => {
			this.resetModal();
			const modal = new SkillsOutputModal(this.options.renderer, this.themeValue, {
				title,
				subtitle: "Running…",
				onClose: () => this.clearModal("skills"),
			});
			this.modal = modal;
			this.modalKind = "skills";
			void (async () => {
				try {
					const result = await task();
					if (modal.isClosed) return;
					modal.setTitle(result.title, result.ok ? undefined : "failed");
					modal.setLines(result.lines);
					if (result.restart) {
						if (this.options.isGenerating?.()) {
							modal.setBusy("Skills saved; restart after the current turn");
						} else if (this.options.onSkillsChanged) {
							modal.setBusy("Restarting RPC worker to reload skills…");
							await this.options.onSkillsChanged();
							modal.setBusy("RPC restarted; skills reloaded");
						} else {
							modal.setBusy("Restart the app to reload skills");
						}
					}
				} catch (error) {
					if (modal.isClosed) return;
					const message = error instanceof Error ? error.message : String(error);
					modal.setTitle(title, "failed");
					modal.setLines([`Skills: ${message}`]);
				}
			})();
		};
		switch (verb) {
			case "":
			case "help":
				this.showSkillsUsage();
				return;
			case "search":
				report("Skills search", () => this.skills.search(rest.join(" ")));
				return;
			case "install":
				report("Skills install", () => this.skills.install(rest));
				return;
			case "update":
				report("Skills update", () => this.skills.update(rest));
				return;
			case "uninstall":
				report("Skills uninstall", () => this.skills.uninstall(rest));
				return;
			case "installed":
				report("Installed skills", () => this.skills.installed());
				return;
			case "learned":
				report("Learned skills", () => this.skills.learned());
				return;
			case "forget":
				report("Skills forget", async () => this.skills.forget(rest[0] ?? ""));
				return;
			default:
				this.showSkillsUsage(`Unknown /skills subcommand: ${verb}`);
		}
	}

	private showSkillsUsage(status?: string): void {
		this.resetModal();
		const modal = new SkillsOutputModal(this.options.renderer, this.themeValue, {
			title: "Skills",
			subtitle: status,
			lines: SKILLS_USAGE.split("\n"),
			onClose: () => this.clearModal("skills"),
		});
		this.modal = modal;
		this.modalKind = "skills";
	}

	openAgents(): void {
		this.resetModal();
		const modal = new AgentHubModal(this.options.renderer, this.themeValue, {
			actions: this.actions,
			onNotice: (message) => this.notice(message),
			onClose: () => this.clearModal("agents"),
		});
		this.agentsHub = modal;
		this.modal = modal;
		this.modalKind = "agents";
	}

	openSettings(): void {
		this.resetModal();
		const store = this.options.settings ?? new SettingsStore();
		const modal = new SettingsModal(this.options.renderer, this.themeValue, {
			store,
			themes: this.options.themes ?? ["claude-dark", "tokyo-night", "catppuccin", "gruvbox"],
			actions: this.actions,
			onTheme: (theme) => this.options.onTheme?.(theme),
			onNotice: (message) => this.notice(message),
			onClose: () => this.clearModal("settings"),
		});
		this.modal = modal;
		this.modalKind = "settings";
	}

	/** `extension_ui_request` из транспорта. */
	handleFrame(frame: RpcFrame): void {
		if (frame.type.startsWith("subagent_")) {
			this.agentsHub?.onSubagentFrame(frame);
			return;
		}
		if (frame.type === "available_commands_update" && Array.isArray(frame.commands)) {
			this.catalog = frame.commands as SlashCommandInfo[];
			this.autocomplete.setCatalog(this.catalog);
			return;
		}
		if (frame.type === "extension_ui_request") {
			const request = normalizeUiRequest(frame);
			if (!request) return;
			if (request.method === "cancel" && request.targetId) {
				if (this.extension?.request.id === request.targetId) this.closeExtension();
				return;
			}
			this.enqueueExtension(request);
		}
	}

	/** Открыть/поставить в очередь extension-диалог. */
	enqueueExtension(request: ExtensionUiRequest): void {
		if (request.method === "cancel") {
			if (this.extension?.request.id === request.targetId) this.closeExtension();
			return;
		}
		// Presentation-запросы (notify/setStatus/setWidget/...) не открывают
		// шторку и не должны трогать modalKind/activeModal уже открытой модалки.
		if (isPresentationRequest(request)) {
			this.handlePresentation(request);
			return;
		}
		if (this.extension) {
			this.extensionQueue.push(request);
			return;
		}
		this.openExtension(request);
	}

	private handlePresentation(request: ExtensionUiRequest): void {
		this.options.onNotice?.(presentationText(request));
		if (request.method === "set_editor_text" && typeof request.text === "string") {
			this.options.onEditorText?.(request.text);
		}
	}

	private openExtension(request: ExtensionUiRequest): void {
		this.options.onSheetOpen?.();
		const isAsk = request.method === "ask" || request.method === "form";
		if (isAsk) this.options.onAskEvent?.({ phase: "start", id: request.id, request });
		let askNotes: Record<string, string> | undefined;
		const dialog = new ExtensionDialogModal(this.options.renderer, this.themeValue, {
			request,
			onRespond: (response: ExtensionUiResponse) => {
				if (isAsk) {
					this.options.onAskEvent?.({ phase: "done", id: request.id, request, response, notes: askNotes });
					askNotes = undefined;
				}
				this.actions.respondUi(response);
			},
			onClose: () => this.finishExtension(request.id),
			onNotice: (message) => this.notice(message),
			onEditorText: (text) => this.options.onEditorText?.(text),
			onNotes: (notes) => {
				askNotes = notes;
			},
		});
		this.extension = dialog;
		this.modalKind = "extension";
		if (!dialog.isOpen) this.finishExtension(request.id);
	}

	private finishExtension(id: string): void {
		if (this.extension?.request.id === id) this.extension = undefined;
		if (this.modalKind === "extension") this.modalKind = undefined;
		const next = this.extensionQueue.shift();
		if (next) this.openExtension(next);
		else this.options.onSheetClose?.();
	}

	private closeExtension(): void {
		const id = this.extension?.request.id;
		this.extension?.destroy();
		if (id) this.finishExtension(id);
	}

	private clearModal(kind: ManagementModal): void {
		if (this.modalKind === kind) {
			if (kind === "agents") this.agentsHub = undefined;
			this.modal = undefined;
			this.modalKind = undefined;
			this.options.onSheetClose?.();
		}
	}

	private resetModal(): void {
		this.options.onSheetOpen?.();
		if (this.modal) {
			this.modal.dismiss();
			this.modal = undefined;
		}
		if (this.modalKind === "agents") this.agentsHub = undefined;
		this.modalKind = undefined;
		this.hideAutocomplete();
	}

	private hideAutocomplete(): void {
		this.autocompleteState = null;
		this.autocomplete.close();
		this.popup.hide();
	}

	private refreshAutocomplete(): void {
		this.autocompleteState = this.autocomplete.state;
		this.popup.update(this.autocompleteState);
	}

	private async loadCatalog(): Promise<void> {
		try {
			await this.actions.waitForReady(10_000);
			// Включаем extension `ui.askDialog`; старые omp просто вернут ошибку.
			void this.actions.setAskDialog(true).catch(() => undefined);
			const { commands } = await this.actions.getAvailableCommands();
			this.catalog = commands;
			this.autocomplete.setCatalog(commands);
		} catch {
			// каталог — необязательное украшение
		}
	}

	/** Ленивая индексация файлов для `@` (можно вызвать заранее). */
	ensureFileIndex(): void {
		this.autocomplete.setFiles(buildFileIndex({ cwd: this.options.cwd }));
	}

	private subscribe(): void {
		this.unsubscribeFrame = this.actions.onFrame((frame) => this.handleFrame(frame));
	}

	private run(task: () => Promise<void>): true {
		void task().catch((error: unknown) => this.notice(error instanceof Error ? error.message : String(error)));
		return true;
	}

	private notice(message: string): void {
		this.options.onNotice?.(message);
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.resetModal();
		this.closeExtension();
		this.popup.destroy();
		this.unsubscribeFrame?.();
		this.unsubscribeFrame = undefined;
	}
}
