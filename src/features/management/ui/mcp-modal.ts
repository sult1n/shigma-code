/**
 * `/mcp`: MCP-серверы со статусом и источником, Space/клик — вкл/выкл,
 * `r` — переподключение с бесшовным рестартом RPC-воркера.
 */
import type { CliRenderer, KeyEvent } from "@opentui/core";
import type { PickerItem, ThemeTokens } from "../types.ts";
import {
	countActiveMcpServers,
	readMcpSnapshot,
	resolveMcpPaths,
	setMcpServerEnabled,
	type McpConfigPaths,
	type McpEffectiveServer,
	type McpSnapshot,
} from "../services/mcp-manager.ts";
import { ModalPicker, type PreviewData } from "./modal-picker.ts";
import type { Part } from "./styled.ts";

export type McpReconnectResult = {
	snapshot: McpSnapshot;
	activeCount: number;
	durationMs?: number;
	sessionRestored?: boolean;
};

export type McpModalOptions = {
	paths?: McpConfigPaths;
	cwd?: string;
	/** Рестарт воркера делает интеграция; модуль только просит. */
	onReconnect?: () => Promise<McpReconnectResult>;
	onSnapshot?: (snapshot: McpSnapshot) => void;
	onNotice?: (message: string) => void;
	onClose?: () => void;
};

export class McpModal extends ModalPicker {
	private readonly modalOptions: McpModalOptions;
	private snapshot: McpSnapshot;
	private busy = false;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: McpModalOptions) {
		const paths = options.paths ?? resolveMcpPaths({ cwd: options.cwd });
		const snapshot = readMcpSnapshot(paths);
		super(renderer, theme, {
			title: "MCP",
			subtitle: `${snapshot.activeCount} active · ${snapshot.disabledCount} disabled`,
			items: snapshot.servers.map(serverItem),
			height: 24,
			footer: "↑/↓ select · Space/click toggle · r reconnect (RPC restart) · Esc",
			footerRight: "/mcp",
			emptyText: "No MCP servers configured",
			split: true,
			preview: previewMcp,
			onActivate: (item) => {
				// Клик по строке переключает сервер, как Space.
				if (this.query === "") void this.toggle(item);
			},
			onCancel: () => options.onClose?.(),
			onKey: (key, picker) => this.customKey(key, picker),
		});
		this.modalOptions = options;
		this.snapshot = snapshot;
	}

	get currentSnapshot(): McpSnapshot {
		return this.snapshot;
	}

	get activeCount(): number {
		return this.snapshot.activeCount;
	}

	reload(): void {
		this.snapshot = readMcpSnapshot(this.modalOptions.paths ?? resolveMcpPaths({ cwd: this.modalOptions.cwd }));
		this.setItems(this.snapshot.servers.map(serverItem), { keepSelection: true });
		this.setTitle("MCP", `${this.snapshot.activeCount} active · ${this.snapshot.disabledCount} disabled`);
		this.modalOptions.onSnapshot?.(this.snapshot);
	}

	private customKey(key: KeyEvent, picker: ModalPicker): boolean {
		if (this.busy) return true;
		if (key.ctrl || key.meta || key.option) return false;
		if (key.name === "space" || key.sequence === " ") {
			// Пробел — фильтр, если пользователь уже печатает.
			if (picker.query !== "") return false;
			void this.toggle(picker.selectedItem);
			return true;
		}
		if (key.name === "r") {
			void this.reconnect();
			return true;
		}
		if (key.name === "R" || (key.shift && key.name === "r")) {
			this.reload();
			this.setFooter("Список MCP обновлён из конфигов");
			return true;
		}
		return false;
	}

	private async toggle(item: PickerItem | undefined): Promise<void> {
		if (!item || this.busy) return;
		const server = item.payload as McpEffectiveServer | undefined;
		if (!server) return;
		const next = !server.enabled;
		try {
			const result = setMcpServerEnabled({
				name: server.name,
				enabled: next,
				paths: this.modalOptions.paths ?? resolveMcpPaths({ cwd: this.modalOptions.cwd }),
			});
			this.snapshot = result.snapshot;
			this.setItems(this.snapshot.servers.map(serverItem), { keepSelection: true });
			this.setTitle("MCP", `${this.snapshot.activeCount} active · ${this.snapshot.disabledCount} disabled`);
			this.modalOptions.onSnapshot?.(this.snapshot);
			this.modalOptions.onNotice?.(
				`${server.name}: ${next ? "enabled" : "disabled"} · ${result.mode === "entry" ? "in mcp.json" : "in user list"} · applies after r`,
			);
		} catch (error) {
			this.setFooter(`Ошибка записи MCP: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private async reconnect(): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		this.setFooter("перезапускаю RPC-воркер и возвращаю сессию…");
		try {
			if (!this.modalOptions.onReconnect) {
				this.reload();
				this.setFooter(`Reconnect handler is not configured. Active MCP: ${countActiveMcpServers(this.modalOptions.paths)}`);
				return;
			}
			const result = await this.modalOptions.onReconnect();
			this.snapshot = result.snapshot ?? readMcpSnapshot(this.modalOptions.paths ?? resolveMcpPaths({ cwd: this.modalOptions.cwd }));
			this.setItems(this.snapshot.servers.map(serverItem), { keepSelection: true });
			this.setTitle("MCP", `${this.snapshot.activeCount} active · ${this.snapshot.disabledCount} disabled`);
			this.modalOptions.onSnapshot?.(this.snapshot);
			const duration = result.durationMs !== undefined ? ` · ${result.durationMs} мс` : "";
			const restored = result.sessionRestored === false ? " · сессия не восстановлена" : " · сессия восстановлена";
			this.setFooter(`RPC restarted${duration}${restored}. Active MCP: ${result.activeCount}`);
			this.modalOptions.onNotice?.(`MCP: активно ${result.activeCount}`);
		} catch (error) {
			this.setFooter(`Рестарт не удался: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			this.busy = false;
		}
	}

	protected rowParts(item: PickerItem, selected: boolean): Part[] {
		const server = item.payload as McpEffectiveServer;
		const t = this.theme;
		const marker = server.enabled ? "● " : "○ ";
		const status = server.enabled ? "active" : `disabled (${server.reason})`;
		const source = `${server.scope}/${server.source}`;
		const parts: Part[] = [
			{ text: selected ? "▸ " : "  ", fg: t.accent, bold: selected },
			{ text: marker, fg: server.enabled ? t.success : t.dim },
			{ text: server.name, fg: server.enabled ? t.fg : t.dim, bold: selected || server.enabled },
			{ text: `  ${source}`, fg: t.muted },
			{ text: `  ${status}`, fg: server.enabled ? t.success : t.warn },
		];
		if (server.shadowed) parts.push({ text: "  перекрыт", fg: t.dim });
		return parts;
	}
}

function previewMcp(item: PickerItem): PreviewData | undefined {
	const server = item.payload as McpEffectiveServer | undefined;
	if (!server) return undefined;
	const command = server.config?.command;
	const url = server.config?.url;
	const commandText = Array.isArray(command)
		? command.map(String).join(" ")
		: typeof command === "string"
			? command
			: typeof url === "string"
				? url
				: "—";
	const tools = Array.isArray(server.config?.tools) ? String(server.config.tools.length) : "—";
	return {
		title: server.name,
		lines: [
			{ key: "Status", value: server.enabled ? "connected" : "disabled", color: server.enabled ? "success" : "warn" },
			{ key: "Source", value: `${server.scope === "user" ? "global" : "project"} mcp.json` },
			{ key: "Tools", value: tools },
			{ key: "Command", value: commandText, color: "muted" },
		],
	};
}

function serverItem(server: McpEffectiveServer): PickerItem {
	return {
		id: server.name,
		title: server.name,
		description: `${server.scope}/${server.source}`,
		badge: server.enabled ? "active" : "disabled",
		current: server.enabled,
		payload: server,
	};
}
