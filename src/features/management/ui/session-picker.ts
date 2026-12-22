/**
 * `/sessions`: список сессий, переключение, fork, новая сессия и сценарий
 * восстановления, когда сохранённая модель больше недоступна.
 */
import { rmSync } from "node:fs";
import type { CliRenderer, KeyEvent } from "@opentui/core";
import type { ModelPickerResult, PickerItem, ThemeTokens } from "../types.ts";
import type { RpcActions } from "../services/rpc-actions.ts";
import {
	formatSessionRow,
	indexSessions,
	openSessionSafely,
	shouldRestartForCwd,
	type OpenSessionOutcome,
	type SessionSummary,
} from "../services/session-store.ts";
import { ModalPicker, type PreviewData } from "./modal-picker.ts";
import type { Part } from "./styled.ts";
import { displayWidth, truncateText } from "./text-wrap.ts";
import { shortcutKeyName } from "../../../format/keyboard.ts";

export type SessionPickerActions = Pick<
	RpcActions,
	"newSession" | "fork" | "getModelPicker" | "getState" | "openSession" | "switchSession" | "waitForReady"
>;

export type SessionPickerModalOptions = {
	actions: SessionPickerActions;
	cwd: string;
	sessionsRoot?: string;
	/** Показывать сессии всех проектов. */
	allProjects?: boolean;
	onSessionChanged?: (session: SessionSummary | undefined) => void;
	onNotice?: (message: string) => void;
	onClose?: () => void;
	/** Не закрывать список после переключения сессии. */
	keepOpen?: boolean;
	/** true, пока идёт генерация. */
	isGenerating?: () => boolean;
	/** Прервать текущий ход перед сменой сессии, чтобы не залочить UI. */
	abortGeneration?: () => Promise<void>;
	/** Переключение на сессию из другого cwd (перезапуск backend). */
	onSwitchAcrossCwd?: (session: SessionSummary) => Promise<OpenSessionOutcome>;
};

function previewSession(item: PickerItem): PreviewData | undefined {
	const session = item.payload as SessionSummary | undefined;
	if (!session || typeof session.path !== "string" || typeof session.cwd !== "string") return undefined;
	const date = session.lastUserPromptAt !== undefined
		? new Date(session.lastUserPromptAt).toISOString().replace("T", " ").replace(/\..*$/, "Z")
		: session.timestamp
			? session.timestamp.replace("T", " ").replace(/\..*$/, "Z")
			: new Date(session.modified).toISOString();
	const prompt = session.prompt ?? session.preview;
	const lines: PreviewData["lines"] = [
		{ key: "Directory", value: session.cwd },
		{ key: "Messages", value: String(session.messageCount) },
	];
	if (prompt) lines.push({ value: prompt, color: "muted" });
	return { title: `${session.cwd} · ${date}`, lines };
}

type Mode = "sessions" | "fallback";

export class SessionPickerModal extends ModalPicker {
	readonly ready: Promise<void>;
	private readonly actions: SessionPickerActions;
	private readonly sessionOptions: SessionPickerModalOptions;
	private sessions: SessionSummary[] = [];
	private mode: Mode = "sessions";
	private allProjects: boolean;
	private pendingFallback: Extract<OpenSessionOutcome, { status: "model_unavailable" }> | undefined;
	private currentFile: string | undefined;
	private busy = false;
	private confirmingDelete: SessionSummary | undefined;
	private expandedId: string | undefined;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: SessionPickerModalOptions) {
		super(renderer, theme, {
			title: "Sessions",
			items: [],
			height: 26,
			footer: `↑/↓ select · Enter open · n new · f fork · ${(options.allProjects ?? true) ? "a current project" : "a all projects"} · r refresh · d/Del delete · Tab expand · Esc`,
			emptyText: "No sessions found",
			split: true,
			preview: previewSession,
			rowRenderer: (item, selected, picker) => this.sessionRowParts(item, selected, picker.innerWidth),
			onActivate: (item) => void this.activateItem(item),
			onCancel: () => options.onClose?.(),
			onKey: (key, picker) => this.customKey(key, picker),
		});
		this.actions = options.actions;
		this.sessionOptions = options;
		this.allProjects = options.allProjects ?? true;
		this.ready = this.load();
	}

	private defaultFooter(): string {
		const toggle = this.allProjects ? "a current project" : "a all projects";
		const expand = this.expandedId ? "Tab collapse" : "Tab expand";
		return `↑/↓ select · Enter open · n new · f fork · ${toggle} · r refresh · d/Del delete · ${expand} · Esc`;
	}

	private async load(): Promise<void> {
		// Сначала синхронно показываем список с диска, затем уточняем
		// current-маркер из RPC: модалка не должна висеть пустой, пока
		// get_state ещё не ответил.
		this.loadIndex();
		try {
			const state = await this.actions.getState();
			const next = state.sessionFile;
			if (next !== this.currentFile) {
				this.currentFile = next;
				// preferPath мог повлиять на выбор continuation-копии.
				if (this.mode === "sessions") this.loadIndex();
			}
		} catch {
			// без индикатора текущей сессии
		}
	}

	private loadIndex(): void {
		try {
			this.sessions = indexSessions({
				cwd: this.sessionOptions.cwd,
				sessionsRoot: this.sessionOptions.sessionsRoot,
				all: this.allProjects,
				preferPath: this.currentFile,
			});
		} catch (error) {
			this.setFooter(`Failed to read sessions: ${error instanceof Error ? error.message : String(error)}`);
			this.sessions = [];
		}
		this.mode = "sessions";
		this.pendingFallback = undefined;
		this.expandedId = undefined;
		this.setItems(this.toItems(), { keepSelection: true });
		const scope = this.allProjects ? "all projects" : "current project";
		this.setTitle("Sessions", `${scope} · ${this.sessions.length}`);
		this.setFooter(this.defaultFooter());
	}

	/** Одна строка на сессию в свёрнутом списке; Tab-раскрытие сохраняет полный prompt. */
	private sessionRowParts(item: PickerItem, selected: boolean, width: number): Part[] {
		const t = this.theme;
		const session = item.payload as SessionSummary | undefined;
		const expanded = Boolean(session && this.expandedId === session.id);
		if (expanded) {
			const parts: Part[] = [
				{ text: selected ? "▸ " : "  ", fg: t.accent, bold: selected },
				{ text: item.title, fg: item.disabled ? t.dim : t.fg, bold: selected || item.current },
			];
			if (item.description) parts.push({ text: `  ${item.description}`, fg: t.muted });
			return parts;
		}
		const total = Math.max(1, Math.floor(width));
		const contentWidth = Math.max(1, total - 2);
		const title = (item.title || "(empty session)").replace(/\s+/g, " ").trim() || "(empty session)";
		const description = item.description ? `  ${item.description}` : "";
		const titleWidth = displayWidth(title);
		const descriptionWidth = displayWidth(description);
		const minTitleWidth = Math.min(titleWidth, Math.max(8, Math.floor(contentWidth * 0.45)));
		const descriptionBudget = description ? Math.min(descriptionWidth, Math.max(0, contentWidth - minTitleWidth)) : 0;
		const titleText = truncateText(title, Math.max(1, contentWidth - descriptionBudget));
		const descriptionText =
			descriptionBudget > 0
				? truncateText(description, Math.max(0, contentWidth - displayWidth(titleText)))
				: "";
		const parts: Part[] = [
			{ text: selected ? "▸ " : "  ", fg: t.accent, bold: selected },
			{ text: titleText, fg: item.disabled ? t.dim : t.fg, bold: selected || item.current },
		];
		if (descriptionText) parts.push({ text: descriptionText, fg: t.muted });
		return parts;
	}

	private toItems(): PickerItem[] {
		return this.sessions.map((session) => {
			const { title, description } = formatSessionRow(session);
			const expanded = this.expandedId === session.id;
			const fullPrompt = session.prompt ?? session.preview;
			return {
				id: session.id,
				title: expanded ? (fullPrompt || title) : title,
				description,
				current: Boolean(this.currentFile && session.path === this.currentFile),
				payload: session,
			};
		});
	}

	private customKey(key: KeyEvent, picker: ModalPicker): boolean {
		if (this.confirmingDelete) {
			const confirmKey = shortcutKeyName(key.name);
			if (confirmKey === "y") {
				void this.confirmDelete();
				return true;
			}
			if (confirmKey === "n" || confirmKey === "escape") {
				this.confirmingDelete = undefined;
				this.setFooter(this.defaultFooter());
				return true;
			}
			return true;
		}
		if (this.busy) return true;
		if (this.mode === "sessions") {
			const deleteKey =
				key.name === "delete" || (key.ctrl && key.name === "d") || (key.name === "d" && picker.query === "");
			if (deleteKey) {
				this.askDelete(this.selectedItem);
				return true;
			}
			if (key.name === "tab") {
				const session = picker.selectedItem?.payload as SessionSummary | undefined;
				if (session) {
					this.expandedId = this.expandedId === session.id ? undefined : session.id;
					this.setItems(this.toItems(), { keepSelection: true });
					this.setFooter(this.defaultFooter());
				}
				return true;
			}
			if (this.expandedId && ["up", "down", "pageup", "pagedown", "home", "end"].includes(key.name)) {
				this.expandedId = undefined;
				this.setItems(this.toItems(), { keepSelection: true });
				this.setFooter(this.defaultFooter());
			}
		}
		if (this.mode === "fallback") {
			if (key.name === "escape") {
				this.mode = "sessions";
				this.pendingFallback = undefined;
				this.setItems(this.toItems());
				this.setTitle("Sessions", `${this.allProjects ? "all projects" : "current project"} · ${this.sessions.length}`);
				this.setFooter(this.defaultFooter());
				return true;
			}
			return false;
		}
		if (key.ctrl || key.meta || key.option) return false;
		if (picker.query !== "") return false;
		if (key.name === "n") {
			void this.newSession();
			return true;
		}
		if (key.name === "f") {
			void this.forkSession();
			return true;
		}
		if (key.name === "a") {
			this.allProjects = !this.allProjects;
			void this.load();
			return true;
		}
		if (key.name === "r") {
			void this.load();
			return true;
		}
		return false;
	}

	/** Остановить активный ход; false — он всё ещё не завершился. */
	private async stopIfBusy(): Promise<boolean> {
		if (!this.sessionOptions.isGenerating?.()) return true;
		this.setFooter("stopping current turn…");
		await this.sessionOptions.abortGeneration?.();
		for (let attempt = 0; attempt < 100 && this.sessionOptions.isGenerating?.(); attempt += 1) {
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		return !this.sessionOptions.isGenerating?.();
	}

	private async newSession(): Promise<void> {
		if (!(await this.stopIfBusy())) {
			this.setFooter("Current turn did not stop; press Shift+Esc and retry");
			return;
		}
		this.busy = true;
		this.setFooter("creating session…");
		try {
			const result = await this.actions.newSession();
			if (result.cancelled) {
				this.setFooter("switch cancelled");
			} else {
				this.sessionOptions.onSessionChanged?.(undefined);
				this.dismiss();
				this.sessionOptions.onClose?.();
				return;
			}
		} catch (error) {
			this.setFooter(`Error: ${error instanceof Error ? error.message : String(error)}`);
		}
		this.busy = false;
	}

	private async forkSession(): Promise<void> {
		if (!(await this.stopIfBusy())) {
			this.setFooter("Current turn did not stop; press Shift+Esc and retry");
			return;
		}
		this.busy = true;
		this.setFooter("forking session…");
		try {
			const result = await this.actions.fork();
			if (result.cancelled) this.setFooter("fork cancelled (session not saved or busy)");
			else {
				this.sessionOptions.onNotice?.("Session forked");
				this.dismiss();
				this.sessionOptions.onClose?.();
				return;
			}
		} catch (error) {
			this.setFooter(`Fork error: ${error instanceof Error ? error.message : String(error)}`);
		}
		this.busy = false;
	}

	private askDelete(item: PickerItem | undefined): void {
		const summary = item?.payload as SessionSummary | undefined;
		if (!summary) return;
		this.confirmingDelete = summary;
		this.setFooter(`Delete session? [y/n]  ${summary.title || summary.preview || summary.id.slice(0, 8)}`);
	}

	private async confirmDelete(): Promise<void> {
		const summary = this.confirmingDelete;
		this.confirmingDelete = undefined;
		if (!summary) return;
		const wasActive = this.currentFile === summary.path;
		if (wasActive && !(await this.stopIfBusy())) {
			this.setFooter("Current turn did not stop; press Shift+Esc and retry");
			return;
		}
		try {
			rmSync(summary.path, { force: true });
		} catch (error) {
			this.setFooter(`Delete failed: ${error instanceof Error ? error.message : String(error)}`);
			return;
		}
		this.sessions = this.sessions.filter((session) => session.path !== summary.path);
		this.setItems(this.toItems(), { keepSelection: false });
		const scopeLabel = this.allProjects ? "all projects" : "current project";
		this.setTitle("Sessions", `${scopeLabel} · ${this.sessions.length}`);
		this.setFooter(`Deleted ${summary.title || summary.preview || summary.id.slice(0, 8)}`);
		if (!wasActive) return;
		const next = this.toItems()[0];
		if (next) {
			await this.activateItem(next);
			return;
		}
		try {
			await this.actions.newSession();
			this.sessionOptions.onSessionChanged?.(undefined);
			this.dismiss();
			this.sessionOptions.onClose?.();
		} catch (error) {
			this.setFooter(`New session failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private async activateItem(item: PickerItem): Promise<void> {
		if (this.busy) return;
		if (!(await this.stopIfBusy())) {
			this.setFooter("Current turn did not stop; press Shift+Esc and retry");
			return;
		}
		if (this.mode === "fallback") {
			await this.chooseFallback(item);
			return;
		}
		const summary = item.payload as SessionSummary | undefined;
		if (!summary) return;
		this.busy = true;
		this.setFooter(`opening ${summary.id.slice(0, 8)}…`);
		const sessionDir = summary.path.slice(0, summary.path.lastIndexOf("/"));
		let outcome: OpenSessionOutcome;
		try {
			outcome =
				this.sessionOptions.onSwitchAcrossCwd && shouldRestartForCwd(this.sessionOptions.cwd, summary.cwd)
					? await this.sessionOptions.onSwitchAcrossCwd(summary)
					: await openSessionSafely({ sessionFile: summary.path, sessionDir }, { actions: this.actions });
		} catch (error) {
			outcome = {
				status: "failed",
				sessionDir,
				sessionFile: summary.path,
				error: error instanceof Error ? error.message : String(error),
			};
		}
		await this.handleOutcome(outcome, summary);
	}

	private async handleOutcome(outcome: OpenSessionOutcome, summary: SessionSummary): Promise<void> {
		this.busy = false;
		switch (outcome.status) {
			case "opened":
				this.sessionOptions.onSessionChanged?.(summary);
				this.sessionOptions.onNotice?.(`Session: ${summary.title || summary.preview || summary.id.slice(0, 8)}`);
				if (this.sessionOptions.keepOpen) {
					this.setFooter(`Opened: ${summary.title || summary.preview || summary.id.slice(0, 8)}`);
					return;
				}
				this.dismiss();
				this.sessionOptions.onClose?.();
				return;
			case "cancelled":
				this.setFooter("switch cancelled");
				return;
			case "failed":
				this.setFooter(`Error: ${outcome.error}`);
				return;
			case "model_unavailable":
				await this.showFallback(outcome);
		}
	}

	/** Сохранённая модель недоступна: показываем список fallback-моделей. */
	private async showFallback(outcome: Extract<OpenSessionOutcome, { status: "model_unavailable" }>): Promise<void> {
		this.busy = true;
		this.mode = "fallback";
		this.pendingFallback = outcome;
		this.setTitle("Model unavailable", outcome.requestedModel ? `not found: ${outcome.requestedModel}` : "choose a fallback");
		this.setFooter("↑/↓ fallback · Enter open with this model · Esc back");
		let result: ModelPickerResult;
		try {
			result = await this.actions.getModelPicker(undefined, 30);
		} catch (error) {
			this.busy = false;
			this.setFooter(`Failed to load models: ${error instanceof Error ? error.message : String(error)}`);
			return;
		}
		const items: PickerItem[] = result.rows.map((row) => ({
			id: `${row.provider}/${row.id}`,
			title: `${row.provider}/${row.id}`,
			description: row.name && row.name !== row.id ? row.name : undefined,
			current: row.current,
			payload: row,
		}));
		this.setItems(items);
		this.busy = false;
		if (items.length === 0) this.setFooter("No fallback models available");
	}

	private async chooseFallback(item: PickerItem): Promise<void> {
		const request = this.pendingFallback;
		const row = item.payload as { provider?: string; id?: string } | undefined;
		if (!request || !row?.provider || !row.id) return;
		this.busy = true;
		this.setFooter(`opening with ${row.provider}/${row.id}…`);
		const outcome = await request.chooseFallback(row.provider, row.id);
		const summary = this.sessions.find((session) => session.path === request.sessionFile);
		if (summary) await this.handleOutcome(outcome, summary);
		else {
			this.busy = false;
			if (outcome.status === "opened") {
				this.sessionOptions.onNotice?.(`Opened with ${row.provider}/${row.id}`);
				this.dismiss();
				this.sessionOptions.onClose?.();
			} else if (outcome.status === "failed") this.setFooter(`Error: ${outcome.error}`);
			else this.setFooter("Model is still unavailable");
		}
	}

	protected rowParts(item: PickerItem, selected: boolean): import("./styled.ts").Part[] {
		const parts = super.rowParts(item, selected);
		if (item.current) parts.push({ text: "  current", fg: this.theme.success });
		return parts;
	}
}
