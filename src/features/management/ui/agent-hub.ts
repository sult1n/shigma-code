/**
 * Agent Hub: живой ростер субагентов сессии, просмотр транскрипта,
 * steer и kill через RPC (`get_subagents` / `get_subagent_messages` /
 * `steer_subagent` / `cancel_subagent`).
 */
import type { KeyEvent } from "@opentui/core";
import type {
	PickerItem,
	RpcSubagentSnapshot,
	ThemeTokens,
} from "../types.ts";
import type { RpcActions } from "../services/rpc-actions.ts";
import { ModalPicker, type PickerActivation, type PreviewData } from "./modal-picker.ts";
import { truncate, type Part } from "./styled.ts";

export type AgentHubActions = Pick<
	RpcActions,
	"getSubagents" | "getSubagentMessages" | "cancelSubagent" | "steerSubagent"
>;

export type AgentHubModalOptions = {
	actions: AgentHubActions;
	onNotice?: (message: string) => void;
	onClose?: () => void;
};

type Rec = Record<string, unknown>;

const ROSTER_FOOTER = "↑/↓ select · Enter transcript · m steer · x kill · r refresh · Esc";
const TRANSCRIPT_FOOTER = "↑/↓ scroll · r refresh · Esc back";
const STEER_FOOTER = "Type message · Enter send · Esc cancel";

function rec(value: unknown): Rec | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : undefined;
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const raw of content) {
		const part = rec(raw);
		if (!part) continue;
		if (typeof part.text === "string") parts.push(part.text);
		else if (typeof part.thinking === "string" && part.type === "thinking") continue;
	}
	return parts.join("\n").trim();
}

function shortJson(value: unknown, limit = 120): string {
	if (value === undefined) return "";
	try {
		const text = typeof value === "string" ? value : JSON.stringify(value);
		return truncate(text ?? "", limit);
	} catch {
		return "";
	}
}

function wrapPlain(text: string, width: number): string[] {
	const limit = Math.max(8, width);
	const out: string[] = [];
	for (const logical of text.split(/\r?\n/)) {
		if (logical.length <= limit) {
			out.push(logical);
			continue;
		}
		let rest = logical;
		while (rest.length > limit) {
			let cut = rest.lastIndexOf(" ", limit);
			if (cut <= 0) cut = limit;
			out.push(rest.slice(0, cut));
			rest = rest.slice(cut).replace(/^ /, "");
		}
		out.push(rest);
	}
	return out.length > 0 ? out : [""];
}

function pushPrefixed(out: string[], prefix: string, text: string, width: number): void {
	const lines = wrapPlain(text, Math.max(8, width - prefix.length));
	lines.forEach((line, index) => out.push(`${index === 0 ? prefix : " ".repeat(prefix.length)}${line}`));
}

/** Превратить `messages` субагента в текстовые строки для просмотра. */
export function formatSubagentTranscript(messages: readonly unknown[], width = 100): string[] {
	const out: string[] = [];
	for (const raw of messages) {
		const message = rec(raw);
		if (!message) continue;
		const role = typeof message.role === "string" ? message.role : "";
		if (role === "user") {
			const text = textOf(message.content);
			if (text) pushPrefixed(out, "> ", text, width);
			continue;
		}
		if (role === "toolResult") {
			const name = typeof message.toolName === "string" ? message.toolName : "tool";
			const text = textOf(message.content);
			pushPrefixed(out, `└ ${name}: `, text || "(no output)", width);
			continue;
		}
		if (role !== "assistant") continue;
		const content = Array.isArray(message.content) ? message.content : typeof message.content === "string" ? [{ type: "text", text: message.content }] : [];
		for (const partRaw of content) {
			const part = rec(partRaw);
			if (!part) continue;
			const type = typeof part.type === "string" ? part.type : "";
			if (type === "thinking" && typeof part.thinking === "string" && part.thinking.trim()) {
				pushPrefixed(out, "✻ ", part.thinking, width);
			} else if (type === "text" && typeof part.text === "string" && part.text.trim()) {
				pushPrefixed(out, "● ", part.text, width);
			} else if (type === "toolCall") {
				const name = typeof part.name === "string" ? part.name : "tool";
				const args = shortJson(part.arguments);
				pushPrefixed(out, "→ ", args ? `${name} ${args}` : name, width);
			}
		}
	}
	return out;
}

type AgentStatusKey = "running" | "done" | "error" | "aborted" | "idle" | "parked" | "unknown";

export function agentStatusKey(snapshot: RpcSubagentSnapshot): AgentStatusKey {
	const raw = String(snapshot.status ?? snapshot.progress?.status ?? "unknown").toLowerCase();
	if (raw === "running" || raw === "started" || raw === "in_progress") return "running";
	if (raw === "completed" || raw === "done" || raw === "success") return "done";
	if (raw === "failed" || raw === "error") return "error";
	if (raw === "aborted" || raw === "cancelled" || raw === "canceled") return "aborted";
	if (raw === "idle") return "idle";
	if (raw === "parked") return "parked";
	return "unknown";
}

function statusMeta(snapshot: RpcSubagentSnapshot): { key: AgentStatusKey; glyph: string; label: string; color: "accent" | "success" | "warn" | "muted" | "dim" } {
	switch (agentStatusKey(snapshot)) {
		case "running":
			return { key: "running", glyph: "●", label: "running", color: "accent" };
		case "done":
			return { key: "done", glyph: "✓", label: "done", color: "success" };
		case "error":
			return { key: "error", glyph: "✗", label: "error", color: "warn" };
		case "aborted":
			return { key: "aborted", glyph: "■", label: "aborted", color: "warn" };
		case "idle":
			return { key: "idle", glyph: "○", label: "idle", color: "muted" };
		case "parked":
			return { key: "parked", glyph: "◌", label: "parked", color: "dim" };
		default:
			return { key: "unknown", glyph: "·", label: String(snapshot.status ?? "unknown"), color: "dim" };
	}
}

function agentAction(snapshot: RpcSubagentSnapshot): string | undefined {
	const progress = snapshot.progress;
	const tool = progress?.currentTool;
	if (tool) {
		const args = shortJson(progress.currentToolArgs, 80);
		return args ? `${tool} ${args}` : tool;
	}
	return progress?.lastIntent ?? progress?.stage ?? snapshot.task ?? snapshot.description;
}

function agentUpdatedAt(snapshot: RpcSubagentSnapshot): number | undefined {
	if (typeof snapshot.lastUpdate === "number") return snapshot.lastUpdate;
	const duration = snapshot.progress?.durationMs;
	return typeof duration === "number" ? Date.now() - Math.max(0, duration) : undefined;
}

function previewAgent(snapshot: RpcSubagentSnapshot | undefined): PreviewData | undefined {
	if (!snapshot) return undefined;
	const status = statusMeta(snapshot);
	const progress = snapshot.progress;
	const logs = Array.isArray(progress?.recentOutput) ? progress!.recentOutput.map(String).filter(Boolean).slice(-8) : [];
	const lines: PreviewData["lines"] = [
		{ key: "Status", value: status.label, color: status.color === "dim" ? "dim" : status.color },
		{ key: "Agent", value: snapshot.agent ?? snapshot.agentSource ?? "—" },
		{ key: "Parent", value: snapshot.parentToolCallId ?? "main" },
		{ key: "Task", value: snapshot.task ?? snapshot.description ?? "—" },
		{ key: "Action", value: agentAction(snapshot) ?? "—" },
		{ key: "Tools", value: String(progress?.toolCount ?? progress?.requests ?? "—") },
		{ key: "Session", value: snapshot.sessionFile ?? "—" },
	];
	const updated = agentUpdatedAt(snapshot);
	if (updated !== undefined) lines.push({ key: "Updated", value: new Date(updated).toISOString().replace("T", " ").replace(/\..*$/, "Z") });
	if (logs.length > 0) {
		lines.push({ value: "" });
		for (const line of logs) lines.push({ value: line, color: "muted" });
	}
	return { title: snapshot.id, lines };
}

function toItem(snapshot: RpcSubagentSnapshot): PickerItem {
	const status = statusMeta(snapshot);
	const action = agentAction(snapshot);
	const description = [snapshot.agent ?? snapshot.agentSource, status.label, action ? truncate(action.replace(/\s+/g, " "), 56) : undefined]
		.filter(Boolean)
		.join(" · ");
	return {
		id: snapshot.id,
		title: `${status.glyph} ${snapshot.id}`,
		description,
		badge: snapshot.parentToolCallId ? `parent ${snapshot.parentToolCallId}` : undefined,
		current: status.key === "running",
		payload: snapshot,
	};
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function frameAgentId(frame: unknown): string | undefined {
	const payload = rec(rec(frame)?.payload);
	if (!payload) return undefined;
	const progress = rec(payload.progress);
	const event = rec(payload.event);
	for (const value of [payload.id, progress?.id, payload.agentId, payload.subagentId, event?.id]) {
		if (typeof value === "string" && value) return value;
	}
	return undefined;
}

export class AgentHubModal extends ModalPicker {
	private readonly hubOptions: AgentHubModalOptions;
	private readonly actions: AgentHubActions;
	private agents: RpcSubagentSnapshot[] = [];
	private view: "roster" | "transcript" = "roster";
	private transcriptAgent?: RpcSubagentSnapshot;
	private steerMode = false;
	private steerAgent?: RpcSubagentSnapshot;
	private busy = false;
	private refreshTimer?: ReturnType<typeof setTimeout>;
	private refreshInFlight = false;
	private refreshQueued = false;

	constructor(renderer: ConstructorParameters<typeof ModalPicker>[0], theme: ThemeTokens, options: AgentHubModalOptions) {
		super(renderer, theme, {
			title: "Agents",
			items: [],
			height: 26,
			footer: ROSTER_FOOTER,
			emptyText: "No subagents in this session",
			split: true,
			filter: (item, query) => {
				if (this.steerMode) return true;
				const haystack = `${item.title} ${item.description ?? ""} ${item.badge ?? ""}`.toLowerCase();
				return query
					.toLowerCase()
					.split(/\s+/)
					.filter(Boolean)
					.every((token) => haystack.includes(token));
			},
			preview: (item) => previewAgent(item.payload as RpcSubagentSnapshot | undefined),
			onActivate: (item, activation) => void this.activateItem(item, activation),
			onCancel: () => options.onClose?.(),
			onKey: (key, picker) => this.customKey(key, picker),
		});
		this.hubOptions = options;
		this.actions = options.actions;
		this.setFooter("Loading agents…");
		void this.refresh();
	}

	/** Событие субагента из backend: обновляем ростер/транскрипт с debounce. */
	onSubagentFrame(frame: unknown): void {
		if (this.isClosed || this.steerMode) return;
		const id = frameAgentId(frame);
		const interesting = this.view === "roster" || (this.transcriptAgent !== undefined && id === this.transcriptAgent.id);
		if (!interesting) return;
		if (this.refreshTimer) clearTimeout(this.refreshTimer);
		this.refreshTimer = setTimeout(() => {
			this.refreshTimer = undefined;
			if (this.isClosed) return;
			if (this.view === "transcript") void this.loadTranscript();
			else void this.refresh(false);
		}, 100);
		this.refreshTimer.unref?.();
	}

	override destroy(): void {
		if (this.refreshTimer) clearTimeout(this.refreshTimer);
		this.refreshTimer = undefined;
		super.destroy();
	}

	private async refresh(showError = true): Promise<void> {
		if (this.isClosed) return;
		if (this.refreshInFlight) {
			this.refreshQueued = true;
			return;
		}
		this.refreshInFlight = true;
		try {
			const result = await this.actions.getSubagents();
			if (this.isClosed) return;
			this.agents = Array.isArray(result.subagents) ? result.subagents : [];
			if (this.view === "roster" && !this.steerMode) this.renderRoster();
		} catch (error) {
			if (!this.isClosed && showError) this.setFooter(`Agents failed: ${errorText(error)}`);
		} finally {
			this.refreshInFlight = false;
			if (this.refreshQueued) {
				this.refreshQueued = false;
				if (!this.isClosed) void this.refresh(false);
			}
		}
	}

	private setSplitMode(enabled: boolean): void {
		this.pickerOptions.split = enabled;
		this.setSplit(enabled);
	}

	private renderRoster(): void {
		if (this.isClosed || this.view !== "roster" || this.steerMode) return;
		this.setSplitMode(true);
		this.setItems(this.agents.map(toItem), { keepSelection: true });
		const running = this.agents.filter((agent) => agentStatusKey(agent) === "running").length;
		this.setTitle("Agents", `${running} running · ${this.agents.length} total`);
		this.setFooter(ROSTER_FOOTER);
	}

	private customKey(key: KeyEvent, picker: ModalPicker): boolean {
		if (this.busy) return true;
		if (this.steerMode) {
			if (key.name === "escape") {
				this.exitSteer();
				return true;
			}
			if (key.name === "return" || key.name === "enter") {
				void this.sendSteer();
				return true;
			}
			return false;
		}
		const mods = Boolean(key.ctrl || key.meta || key.option);
		const name = (key.name ?? "").toLowerCase();
		if (this.view === "transcript") {
			if (name === "escape") {
				this.backToRoster();
				return true;
			}
			if (name === "r" && !mods && picker.query === "") {
				void this.loadTranscript();
				return true;
			}
			return false;
		}
		if (mods) return false;
		if (name === "r" && picker.query === "") {
			void this.refresh();
			return true;
		}
		if (name === "x" && picker.query === "") {
			void this.cancelSelected(picker);
			return true;
		}
		if (name === "m" && picker.query === "") {
			this.startSteer(picker.selectedItem);
			return true;
		}
		return false;
	}

	private async activateItem(item: PickerItem, _activation: PickerActivation): Promise<void> {
		if (this.view !== "roster" || this.steerMode) return;
		const agent = item.payload as RpcSubagentSnapshot | undefined;
		if (!agent) return;
		await this.openTranscript(agent);
	}

	private startSteer(item: PickerItem | undefined): void {
		const agent = item?.payload as RpcSubagentSnapshot | undefined;
		if (!agent) {
			this.setFooter("No agent selected");
			return;
		}
		if (agentStatusKey(agent) !== "running") {
			this.setFooter(`${agent.id} is not running`);
			return;
		}
		this.steerMode = true;
		this.steerAgent = agent;
		this.setSplitMode(false);
		this.setQuery("");
		this.setItems([
			{
				id: "steer-hint",
				title: `Message for ${agent.id}`,
				description: "Type message above · Enter send · Esc cancel",
				disabled: true,
			},
		]);
		this.setTitle("Steer agent", agent.id);
		this.setFooter(STEER_FOOTER);
	}

	private exitSteer(): void {
		this.steerMode = false;
		this.steerAgent = undefined;
		this.setSplitMode(true);
		this.setQuery("");
		this.renderRoster();
	}

	private async sendSteer(): Promise<void> {
		const agent = this.steerAgent;
		if (!agent) return;
		const message = this.query.trim();
		if (!message) {
			this.setFooter("Message is empty");
			return;
		}
		this.busy = true;
		this.setFooter(`Sending to ${agent.id}…`);
		try {
			await this.actions.steerSubagent(agent.id, message);
			this.hubOptions.onNotice?.(`Steered ${agent.id}`);
			this.busy = false;
			this.exitSteer();
			void this.refresh(false);
		} catch (error) {
			this.busy = false;
			this.setFooter(`Steer failed: ${errorText(error)}`);
		}
	}

	private async cancelSelected(picker: ModalPicker): Promise<void> {
		const agent = picker.selectedItem?.payload as RpcSubagentSnapshot | undefined;
		if (!agent) return;
		if (agentStatusKey(agent) !== "running") {
			this.setFooter(`${agent.id} is not running`);
			return;
		}
		this.busy = true;
		this.setFooter(`Cancelling ${agent.id}…`);
		try {
			const result = await this.actions.cancelSubagent(agent.id);
			this.hubOptions.onNotice?.(result.cancelled ? `Cancelled ${agent.id}` : `${agent.id} is not running`);
		} catch (error) {
			this.setFooter(`Cancel failed: ${errorText(error)}`);
		} finally {
			this.busy = false;
		}
		if (!this.isClosed) await this.refresh(false);
	}

	private async openTranscript(agent: RpcSubagentSnapshot): Promise<void> {
		this.view = "transcript";
		this.transcriptAgent = agent;
		this.steerMode = false;
		this.setSplitMode(false);
		this.setQuery("");
		this.setTitle("Transcript", agent.id);
		this.setFooter("Loading transcript…");
		this.setItems([{ id: "transcript-loading", title: "Loading transcript…", disabled: true }], { keepSelection: false });
		await this.loadTranscript();
	}

	private async loadTranscript(): Promise<void> {
		const agent = this.transcriptAgent;
		if (!agent || this.isClosed) return;
		try {
			const result = await this.actions.getSubagentMessages({ subagentId: agent.id });
			if (this.isClosed || this.view !== "transcript" || this.transcriptAgent?.id !== agent.id) return;
			const width = Math.max(40, this.renderer.width - 8);
			const lines = formatSubagentTranscript(Array.isArray(result.messages) ? result.messages : [], width);
			const visible = lines.length > 0 ? lines : ["(empty transcript)"];
			this.setItems(
				visible.map((line, index) => ({ id: `transcript:${index}`, title: line })),
				{ keepSelection: true },
			);
			this.setTitle("Transcript", `${agent.id} · ${visible.length} lines`);
			this.setFooter(TRANSCRIPT_FOOTER);
		} catch (error) {
			if (this.isClosed || this.view !== "transcript") return;
			this.setItems([{ id: "transcript-error", title: `Transcript error: ${errorText(error)}`, disabled: true }]);
			this.setFooter("Esc back · r retry");
		}
	}

	private backToRoster(): void {
		this.view = "roster";
		this.transcriptAgent = undefined;
		this.setSplitMode(true);
		this.setQuery("");
		this.renderRoster();
		void this.refresh(false);
	}

	protected override rowParts(item: PickerItem, selected: boolean): Part[] {
		if (this.steerMode) {
			return [
				{ text: selected ? "▸ " : "  ", fg: this.theme.accent, bold: selected },
				{ text: item.title, fg: this.theme.fg, bold: true },
				...(item.description ? [{ text: `  ${item.description}`, fg: this.theme.muted }] : []),
			];
		}
		if (this.view === "transcript") {
			return [{ text: item.title, fg: item.disabled ? this.theme.muted : this.theme.fg }];
		}
		const t = this.theme;
		const payload = item.payload as RpcSubagentSnapshot | undefined;
		const status = payload ? statusMeta(payload) : undefined;
		const color =
			status?.color === "success"
				? t.success
				: status?.color === "warn"
					? t.warn
					: status?.color === "muted"
						? t.muted
						: status?.color === "accent"
							? t.accent
							: t.dim;
		const glyph = item.title.slice(0, 1);
		const rest = item.title.slice(2);
		const parts: Part[] = [
			{ text: selected ? "▸ " : "  ", fg: t.accent, bold: selected },
			{ text: glyph, fg: color, bold: status?.key === "running" },
			{ text: ` ${rest}`, fg: t.fg, bold: selected || item.current },
		];
		if (item.description) parts.push({ text: `  ${item.description}`, fg: t.muted });
		if (item.badge) parts.push({ text: `  ${item.badge}`, fg: t.dim });
		return parts;
	}
}
