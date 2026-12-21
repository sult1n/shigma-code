/** Однострочная панель Ctrl+F над композером. */
import { BoxRenderable, TextRenderable, type CliRenderer } from "@opentui/core";
import type { ThemeTokens } from "../types.ts";
import { formatSearchBar, splitSearchQuery, type SearchBarState } from "../transcript-search.ts";
import { styled } from "./styled.ts";

export class SearchBar {
	readonly renderer: CliRenderer;
	theme: ThemeTokens;
	readonly root: BoxRenderable;
	private readonly label: TextRenderable;
	private state: SearchBarState = { open: false, query: "", index: 0, total: 0 };
	private readonly onResize: () => void;

	constructor(renderer: CliRenderer, theme: ThemeTokens) {
		this.renderer = renderer;
		this.theme = theme;
		this.root = new BoxRenderable(renderer, {
			position: "absolute",
			zIndex: 120,
			width: Math.max(20, renderer.width - 2),
			height: 1,
			backgroundColor: theme.userBg,
			visible: false,
		});
		this.label = new TextRenderable(renderer, { content: "", fg: theme.fg, wrapMode: "none", truncate: true });
		this.root.add(this.label);
		renderer.root.add(this.root);
		this.onResize = () => this.layout();
		renderer.on("resize", this.onResize);
	}

	get isOpen(): boolean {
		return this.state.open;
	}

	setTheme(theme: ThemeTokens): void {
		this.theme = theme;
		this.root.backgroundColor = theme.userBg;
		this.label.fg = theme.fg;
		this.setState(this.state);
	}

	setState(state: SearchBarState): void {
		this.state = state;
		this.root.visible = state.open;
		const queryParts = state.cursor === undefined ? undefined : splitSearchQuery(state.query, state.cursor);
		const empty = state.query.length === 0;
		const queryRendered =
			queryParts === undefined
				? [{ text: state.query || "…", fg: this.theme.fg }]
				: empty
					? [
							{ text: "▏", fg: this.theme.accent },
							{ text: "…", fg: this.theme.dim },
						]
					: [
							{ text: queryParts.before, fg: this.theme.fg },
							{ text: "▏", fg: this.theme.accent },
							{ text: queryParts.after, fg: this.theme.fg },
						];
		this.label.content = styled([
			{ text: "Find: ", fg: this.theme.accent, bold: true },
			...queryRendered,
			{
				text: `   ${state.total > 0 ? `${state.index + 1}/${state.total}` : "0/0"}`,
				fg: state.total > 0 ? this.theme.success : this.theme.muted,
			},
			...(state.error ? [{ text: `  ! ${state.error}`, fg: this.theme.warn }] : []),
			{ text: "   [Enter/Shift+Enter · Esc]", fg: this.theme.dim },
		]);
		this.layout();
	}

	/** Для тестов/интеграции. */
	get formatted(): string {
		return formatSearchBar(this.state);
	}

	layout(): void {
		const width = Math.max(20, this.renderer.width - 2);
		this.root.width = width;
		this.root.left = 1;
		// Над композером и 2-строчным инфобаром.
		this.root.top = Math.max(0, this.renderer.height - 7);
		this.label.width = width;
		this.renderer.requestRender?.();
	}

	destroy(): void {
		this.renderer.off("resize", this.onResize);
		try {
			this.root.destroyRecursively();
		} catch {
			// renderer закрыт
		}
	}
}
