/**
 * `/sessions`: список сессий, переключение, fork, новая сессия и сценарий
 * восстановления, когда сохранённая модель больше недоступна.
 */
import type { CliRenderer, KeyEvent } from "@opentui/core";
import type { ModelPickerResult, PickerItem, ThemeTokens } from "../types.ts";
import type { RpcActions } from "../services/rpc-actions.ts";
import {
	formatSessionRow,
	indexSessions,
	openSessionSafely,
	readSessionPromptText,
	type OpenSessionOutcome,
	type SessionSummary,
} from "../services/session-store.ts";
import { ModalPicker, type PreviewData } from "./modal-picker.ts";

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
	onSessionChanged?: (session: SessionSummary) => void;
	onNotice?: (message: string) => void;
	onClose?: () => void;
};

function previewSession(item: PickerItem): PreviewData | undefined {
	const session = item.payload as SessionSummary | undefined;
	if (!session || typeof session.path !== "string" || typeof session.cwd !== "string") return undefined;
	const date = session.timestamp ? session.timestamp.replace("T", " ").replace(/\..*$/, "Z") : new Date(session.modified).toISOString();
	const prompt = readSessionPromptText(session.path) ?? session.preview;
	const lines: PreviewData["lines"] = [
		{ key: "Model", value: session.model ?? "—" },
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

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: SessionPickerModalOptions) {
		super(renderer, theme, {
			title: "Sessions",
			items: [],
			height: 26,
			footer: "↑/↓ select · Enter open · n new · f fork · a all projects · r refresh · Esc",
			footerRight: "/resume",
			emptyText: "No sessions found",
			split: true,
			preview: previewSession,
			onActivate: (item) => void this.activateItem(item),
			onCancel: () => options.onClose?.(),
			onKey: (key) => this.customKey(key),
		});
		this.actions = options.actions;
		this.sessionOptions = options;
		this.allProjects = options.allProjects ?? false;
		this.ready = this.load();
	}

	private async load(): Promise<void> {
		try {
			const state = await this.actions.getState();
			this.currentFile = state.sessionFile;
		} catch {
			// без индикатора текущей сессии
		}
		try {
			this.sessions = indexSessions({
				cwd: this.sessionOptions.cwd,
				sessionsRoot: this.sessionOptions.sessionsRoot,
				all: this.allProjects,
			});
		} catch (error) {
			this.setFooter(`Не удалось прочитать сессии: ${error instanceof Error ? error.message : String(error)}`);
			this.sessions = [];
		}
		this.mode = "sessions";
		this.pendingFallback = undefined;
		this.setItems(this.toItems(), { keepSelection: true });
		const scope = this.allProjects ? "all projects" : "current project";
		this.setTitle("Sessions", `${scope} · ${this.sessions.length}`);
		this.setFooter("↑/↓ select · Enter open · n new · f fork · a all projects · r refresh · Esc");
	}

	private toItems(): PickerItem[] {
		return this.sessions.map((session) => {
			const { title, description } = formatSessionRow(session);
			return {
				id: session.id,
				title,
				description,
				current: Boolean(this.currentFile && session.path === this.currentFile),
				payload: session,
			};
		});
	}

	private customKey(key: KeyEvent): boolean {
		if (this.busy) return true;
		if (this.mode === "fallback") {
			if (key.name === "escape") {
				this.mode = "sessions";
				this.pendingFallback = undefined;
				this.setItems(this.toItems());
				this.setTitle("Sessions", `${this.allProjects ? "all projects" : "current project"} · ${this.sessions.length}`);
				return true;
			}
			return false;
		}
		if (key.ctrl || key.meta || key.option) return false;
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

	private async newSession(): Promise<void> {
		this.busy = true;
		this.setFooter("создаю сессию…");
		try {
			const result = await this.actions.newSession();
			if (result.cancelled) {
				this.setFooter("переход отменён расширением");
			} else {
				this.sessionOptions.onNotice?.("Новая сессия");
				this.dismiss();
				this.sessionOptions.onClose?.();
				return;
			}
		} catch (error) {
			this.setFooter(`Ошибка: ${error instanceof Error ? error.message : String(error)}`);
		}
		this.busy = false;
	}

	private async forkSession(): Promise<void> {
		this.busy = true;
		this.setFooter("форкаю сессию…");
		try {
			const result = await this.actions.fork();
			if (result.cancelled) this.setFooter("fork отменён (сессия не сохранена или занята)");
			else {
				this.sessionOptions.onNotice?.("Сессия форкнута");
				this.dismiss();
				this.sessionOptions.onClose?.();
				return;
			}
		} catch (error) {
			this.setFooter(`Ошибка fork: ${error instanceof Error ? error.message : String(error)}`);
		}
		this.busy = false;
	}

	private async activateItem(item: PickerItem): Promise<void> {
		if (this.busy) return;
		if (this.mode === "fallback") {
			await this.chooseFallback(item);
			return;
		}
		const summary = item.payload as SessionSummary | undefined;
		if (!summary) return;
		this.busy = true;
		this.setFooter(`открываю ${summary.id.slice(0, 8)}…`);
		const outcome = await openSessionSafely(
			{ sessionFile: summary.path, sessionDir: summary.path.slice(0, summary.path.lastIndexOf("/")) },
			{ actions: this.actions },
		);
		await this.handleOutcome(outcome, summary);
	}

	private async handleOutcome(outcome: OpenSessionOutcome, summary: SessionSummary): Promise<void> {
		this.busy = false;
		switch (outcome.status) {
			case "opened":
				this.sessionOptions.onSessionChanged?.(summary);
				this.sessionOptions.onNotice?.(`Session: ${summary.title || summary.preview || summary.id.slice(0, 8)}`);
				this.dismiss();
				this.sessionOptions.onClose?.();
				return;
			case "cancelled":
				this.setFooter("переключение отменено расширением");
				return;
			case "failed":
				this.setFooter(`Ошибка: ${outcome.error}`);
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
			this.setFooter(`Не удалось получить модели: ${error instanceof Error ? error.message : String(error)}`);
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
		this.setFooter(`открываю с ${row.provider}/${row.id}…`);
		const outcome = await request.chooseFallback(row.provider, row.id);
		const summary = this.sessions.find((session) => session.path === request.sessionFile);
		if (summary) await this.handleOutcome(outcome, summary);
		else {
			this.busy = false;
			if (outcome.status === "opened") {
				this.sessionOptions.onNotice?.(`Открыто с ${row.provider}/${row.id}`);
				this.dismiss();
				this.sessionOptions.onClose?.();
			} else if (outcome.status === "failed") this.setFooter(`Ошибка: ${outcome.error}`);
			else this.setFooter("Model is still unavailable");
		}
	}

	protected rowParts(item: PickerItem, selected: boolean): import("./styled.ts").Part[] {
		const parts = super.rowParts(item, selected);
		if (item.current) parts.push({ text: "  текущая", fg: this.theme.success });
		return parts;
	}
}
