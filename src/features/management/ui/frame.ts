/**
 * Каркас модалки: центрированная панель с рамкой `--rule`, фоном `--bg`,
 * заголовком и подсказкой внизу. Курсив не используется нигде.
 */
import {
	BoxRenderable,
	TextRenderable,
	type CliRenderer,
	type KeyEvent,
	type MouseEvent,
	type Renderable,
} from "@opentui/core";
import type { ThemeTokens } from "../types.ts";
import { styled, type Part } from "./styled.ts";

export type RowView = {
	/** Части строки; для клика/колеса. */
	parts: Part[];
	selected?: boolean;
	/** Клик по строке. */
	onPress?: () => void;
	/** Колесо над строкой. */
	onWheel?: (direction: number) => void;
	/** Не рисовать фон выделения. */
	flat?: boolean;
};

export type ModalFrameOptions = {
	title: string;
	subtitle?: string;
	footer?: string;
	/** Желаемая ширина; ужмётся под терминал. */
	width?: number;
	/** Желаемая высота; ужмётся под терминал. */
	height?: number;
	maxWidth?: number;
	maxHeight?: number;
};

const MIN_WIDTH = 34;
const MIN_HEIGHT = 7;

/**
 * Панель поверх renderer.root. Не перехватывает клавиши сама: контроллер
 * вызывает `handleKey` у конкретной модалки, поэтому основной App не ломается.
 */
export class ModalFrame {
	readonly renderer: CliRenderer;
	readonly theme: ThemeTokens;
	readonly root: BoxRenderable;
	protected readonly header: TextRenderable;
	protected readonly subtitleText: TextRenderable;
	protected readonly body: BoxRenderable;
	protected readonly footerText: TextRenderable;
	private readonly options: ModalFrameOptions;
	private readonly onResize: () => void;
	private destroyed = false;

	constructor(renderer: CliRenderer, theme: ThemeTokens, options: ModalFrameOptions) {
		this.renderer = renderer;
		this.theme = theme;
		this.options = options;
		this.root = new BoxRenderable(renderer, {
			position: "absolute",
			zIndex: 200,
			flexDirection: "column",
			width: Math.max(MIN_WIDTH, options.width ?? 76),
			height: Math.max(MIN_HEIGHT, options.height ?? 20),
			paddingX: 1,
			border: true,
			borderStyle: "single",
			borderColor: theme.rule,
			backgroundColor: theme.bg,
		});
		this.header = new TextRenderable(renderer, { content: "", fg: theme.fg, wrapMode: "none", truncate: true });
		this.subtitleText = new TextRenderable(renderer, { content: "", fg: theme.muted, wrapMode: "none", truncate: true });
		this.body = new BoxRenderable(renderer, {
			flexGrow: 1,
			flexDirection: "column",
			width: "100%",
			overflow: "hidden",
			backgroundColor: theme.bg,
		});
		this.footerText = new TextRenderable(renderer, { content: "", fg: theme.dim, wrapMode: "none", truncate: true });
		this.root.add(this.header);
		this.root.add(this.subtitleText);
		this.root.add(this.body);
		this.root.add(this.footerText);
		renderer.root.add(this.root);
		this.setTitle(options.title, options.subtitle);
		this.setFooter(options.footer ?? "");
		this.layout();
		this.onResize = () => this.layout();
		renderer.on("resize", this.onResize);
		renderer.requestRender();
	}

	get isOpen(): boolean {
		return !this.destroyed && this.root.visible;
	}

	get innerWidth(): number {
		return Math.max(1, this.root.width - 4);
	}

	get innerHeight(): number {
		return Math.max(1, this.root.height - 5);
	}

	setTitle(title: string, subtitle?: string): void {
		this.header.content = styled([{ text: title, fg: this.theme.fg, bold: true }]);
		this.subtitleText.content = subtitle ? styled([{ text: subtitle, fg: this.theme.muted }]) : "";
		this.subtitleText.visible = Boolean(subtitle);
		this.requestRender();
	}

	setFooter(text: string): void {
		this.footerText.content = text ? styled([{ text, fg: this.theme.dim }]) : "";
		this.requestRender();
	}

	/** Полностью заменить тело строками. */
	setRows(rows: readonly RowView[]): void {
		for (const child of this.body.getChildren()) child.destroy();
		for (const row of rows) this.body.add(this.buildRow(row));
		this.requestRender();
	}

	/** Строка-фильтр (`> query`) или другой однострочный элемент. */
	buildTextRow(parts: readonly Part[], background?: string): BoxRenderable {
		const box = new BoxRenderable(this.renderer, {
			width: "100%",
			height: 1,
			flexDirection: "row",
			backgroundColor: background ?? this.theme.bg,
		});
		box.add(new TextRenderable(this.renderer, { content: styled(parts), wrapMode: "none", truncate: true }));
		return box;
	}

	private buildRow(row: RowView): BoxRenderable {
		const background = row.selected && !row.flat ? this.theme.userBg : this.theme.bg;
		const box = new BoxRenderable(this.renderer, {
			width: "100%",
			height: 1,
			flexDirection: "row",
			backgroundColor: background,
		});
		box.add(new TextRenderable(this.renderer, { content: styled(row.parts), wrapMode: "none", truncate: true }));
		if (row.onPress) {
			box.onMouseDown = () => row.onPress?.();
		}
		if (row.onWheel) {
			box.onMouseScroll = (event: MouseEvent) => {
				const direction = event.scroll?.direction;
				row.onWheel?.(direction === "up" ? -1 : direction === "down" ? 1 : 0);
			};
		}
		return box;
	}

	layout(): void {
		if (this.destroyed) return;
		const cols = this.renderer.width;
		const rows = this.renderer.height;
		const maxWidth = Math.min(this.options.maxWidth ?? 96, Math.max(MIN_WIDTH, cols - 4));
		const maxHeight = Math.min(this.options.maxHeight ?? 30, Math.max(MIN_HEIGHT, rows - 2));
		const width = Math.max(MIN_WIDTH, Math.min(this.options.width ?? 76, maxWidth));
		const height = Math.max(MIN_HEIGHT, Math.min(this.options.height ?? 20, maxHeight));
		this.root.width = width;
		this.root.height = height;
		this.root.left = Math.max(1, Math.floor((cols - width) / 2));
		this.root.top = Math.max(1, Math.floor((rows - height) / 2));
		this.requestRender();
	}

	/** Клавиши по умолчанию обрабатывает наследник; база закрывается по Esc. */
	handleKey(_key: KeyEvent): boolean {
		return false;
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.renderer.off("resize", this.onResize);
		try {
			this.root.destroyRecursively();
		} catch {
			// renderer мог уже умереть
		}
		this.requestRender();
	}

	protected requestRender(): void {
		this.renderer.requestRender?.();
	}

	protected addToBody(node: Renderable): void {
		this.body.add(node);
	}
}
