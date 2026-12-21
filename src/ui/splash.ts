/**
 * Стартовая заставка shigma-code: звёздное поле, градиентный логотип с
 * пробегающим бликом и подписью. Завершается через SPLASH_DURATION_MS или по
 * любой клавише. Отключается SHIGMA_NO_SPLASH=1 (тесты/скрипты).
 */
import { BoxRenderable, TextRenderable, type CliRenderer } from "@opentui/core";
import type { Theme } from "../themes/index.ts";
import { mixHex, styled, type Part } from "./styled.ts";

export const SPLASH_DURATION_MS = 1200;

const LOGO_LETTERS: Record<string, readonly string[]> = {
	S: ["▄▀▀▀", "█   ", "▀▀▀▄", "   █", "▀▀▀▀"],
	H: ["█   █", "█   █", "█████", "█   █", "█   █"],
	I: ["███", " █ ", " █ ", " █ ", "███"],
	G: ["▄▀▀▀", "█   ", "█ ▀▀", "█  █", "▀▀▀▀"],
	M: ["█▄ ▄█", "█ ▀ █", "█   █", "█   █", "█   █"],
	A: ["▄▀▄ ", "█   █", "█████", "█   █", "█   █"],
};

const LOGO_ROWS = Array.from({ length: 5 }, (_, row) =>
	[..."SHIGMA"].map((letter) => LOGO_LETTERS[letter]![row]!).join("  "),
);
const LOGO_WIDTH = Math.max(...LOGO_ROWS.map((row) => [...row].length));

const LOGO_FALLBACK = ["  ▄▀▀▄  ", "  █  █  ", "  █▄▄█  ", "  ▀  ▀  "];
const LOGO_FALLBACK_WIDTH = Math.max(...LOGO_FALLBACK.map((row) => [...row].length));

export function shouldShowSplash(env: NodeJS.ProcessEnv = process.env): boolean {
	const off = env.SHIGMA_NO_SPLASH?.trim().toLowerCase();
	if (off === "1" || off === "true" || off === "yes") return false;
	if (env.NODE_TEST_CONTEXT) return false;
	return true;
}

function parseHex(hex: string): [number, number, number] {
	const clean = hex.replace("#", "");
	const full = clean.length === 3 ? [...clean].map((char) => char + char).join("") : clean;
	return [
		parseInt(full.slice(0, 2), 16) || 0,
		parseInt(full.slice(2, 4), 16) || 0,
		parseInt(full.slice(4, 6), 16) || 0,
	];
}

function gradientColor(t: number, stops: readonly [number, number, number][], shine = 0): string {
	const clamped = Math.max(0, Math.min(1, t));
	const scaled = clamped * (stops.length - 1);
	const index = Math.min(stops.length - 2, Math.floor(scaled));
	const fraction = scaled - index;
	const from = stops[index]!;
	const to = stops[index + 1]!;
	const channels = [0, 1, 2].map((channel) => {
		const base = from[channel]! + (to[channel]! - from[channel]!) * fraction;
		return Math.round(base + (255 - base) * shine);
	});
	return `#${channels.map((value) => Math.max(0, Math.min(255, value)).toString(16).padStart(2, "0")).join("")}`;
}

function makeStars(width: number, height: number): Array<{ x: number; y: number; phase: number; speed: number; tone: number }> {
	const stars: Array<{ x: number; y: number; phase: number; speed: number; tone: number }> = [];
	let seed = (width * 73856093) ^ (height * 19349663) ^ 0x5f3759df;
	const random = (): number => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed / 0x100000000;
	};
	const count = Math.max(8, Math.min(90, Math.floor((width * height) / 80)));
	for (let index = 0; index < count; index += 1) {
		stars.push({
			x: Math.floor(random() * width),
			y: Math.floor(random() * height),
			phase: random() * Math.PI * 2,
			speed: 0.5 + random() * 1.5,
			tone: Math.floor(random() * 3),
		});
	}
	return stars;
}

function logoArt(width: number, height: number): { rows: readonly string[]; width: number } {
	if (width >= LOGO_WIDTH + 4 && height >= 18) return { rows: LOGO_ROWS, width: LOGO_WIDTH };
	if (width >= LOGO_FALLBACK_WIDTH + 4 && height >= 12) return { rows: LOGO_FALLBACK, width: LOGO_FALLBACK_WIDTH };
	return { rows: LOGO_FALLBACK.slice(0, 2), width: LOGO_FALLBACK_WIDTH };
}

export async function showStartupSplash(renderer: CliRenderer, theme: Theme, version: string): Promise<void> {
	if (renderer.width < 24 || renderer.height < 8) return;
	const colors = theme.colors;
	const stops: [number, number, number][] = [parseHex(colors.accent), parseHex(colors.modeEdit), parseHex(colors.success)];
	const tones = [colors.muted, colors.accent, colors.inlineCode];
	const { promise, resolve } = Promise.withResolvers<void>();

	{
		const root = new BoxRenderable(renderer, {
			position: "absolute",
			left: 0,
			top: 0,
			width: renderer.width,
			height: renderer.height,
			zIndex: 1000,
			flexDirection: "column",
			justifyContent: "center",
			alignItems: "center",
			backgroundColor: colors.bg,
		});
		const starfield = new BoxRenderable(renderer, {
			position: "absolute",
			left: 0,
			top: 0,
			width: renderer.width,
			height: renderer.height,
			zIndex: 0,
			flexDirection: "column",
		});
		const content = new BoxRenderable(renderer, {
			position: "absolute",
			left: 0,
			top: 0,
			width: renderer.width,
			height: renderer.height,
			zIndex: 1,
			flexDirection: "column",
			justifyContent: "center",
			alignItems: "center",
		});
		root.add(starfield);
		root.add(content);

		let width = renderer.width;
		let height = renderer.height;
		let stars = makeStars(width, height);
		let starRows: TextRenderable[] = [];
		let logoRows: TextRenderable[] = [];
		let art = logoArt(width, height);
		const title = new TextRenderable(renderer, {
			content: styled([{ text: "minimal TUI over omp", fg: colors.muted }]),
			selectable: false,
		});
		const subtitle = new TextRenderable(renderer, {
			content: styled([{ text: `v${version}  ·  starting omp`, fg: colors.dim }]),
			selectable: false,
		});
		const spacerTop = new TextRenderable(renderer, { content: " ", selectable: false });
		const spacerBottom = new TextRenderable(renderer, { content: " ", selectable: false });
		const logoBox = new BoxRenderable(renderer, {
			flexDirection: "column",
			alignItems: "center",
		});
		content.add(spacerTop);
		content.add(logoBox);
		content.add(spacerBottom);
		content.add(title);
		content.add(subtitle);

		const rebuild = (): void => {
			for (const row of starRows) row.destroy();
			for (const row of logoRows) row.destroy();
			for (const child of starfield.getChildren()) child.destroy();
			for (const child of logoBox.getChildren()) child.destroy();
			starRows = [];
			logoRows = [];
			art = logoArt(width, height);
			for (let index = 0; index < height; index += 1) {
				const row = new TextRenderable(renderer, {
					content: " ".repeat(width),
					fg: colors.dim,
					wrapMode: "none",
					truncate: true,
					height: 1,
					selectable: false,
				});
				starRows.push(row);
				starfield.add(row);
			}
			for (const row of art.rows) {
				const node = new TextRenderable(renderer, {
					content: styled([{ text: row, fg: colors.accent }]),
					wrapMode: "none",
					truncate: true,
					height: 1,
					selectable: false,
				});
				logoRows.push(node);
				logoBox.add(node);
			}
		};
		rebuild();
		renderer.root.add(root);

		const start = Date.now();
		let timer: ReturnType<typeof setTimeout> | undefined;
		let done = false;

		const renderFrame = (): void => {
			const elapsed = Date.now() - start;
			const progress = Math.max(0, Math.min(1, elapsed / SPLASH_DURATION_MS));
			const eased = 1 - (1 - progress) ** 3;
			const phase = (elapsed / 1600) % 1;
			const shinePos = (progress * 2.2) % 1;
			const shineStrength = Math.max(0, 1 - progress) * 0.85;
			const frameTime = elapsed / 1000;
			const byRow = new Map<number, Array<{ x: number; glyph: string; color: string }>>();
			for (const star of stars) {
				const twinkle = 0.32 + 0.68 * (0.5 + 0.5 * Math.sin(frameTime * star.speed * Math.PI * 2 + star.phase));
				const glyph = twinkle > 0.78 ? "✦" : twinkle > 0.54 ? "·" : " ";
				if (glyph === " " || star.y < 0 || star.y >= starRows.length) continue;
				const list = byRow.get(star.y) ?? [];
				list.push({
					x: star.x,
					glyph,
					color: mixHex(colors.bg, tones[star.tone] ?? colors.accent, twinkle * 0.85),
				});
				byRow.set(star.y, list);
			}
			for (let rowIndex = 0; rowIndex < starRows.length; rowIndex += 1) {
				const row = starRows[rowIndex]!;
				const rowStars = byRow.get(rowIndex);
				if (!rowStars || rowStars.length === 0) {
					row.content = " ".repeat(width);
					continue;
				}
				rowStars.sort((a, b) => a.x - b.x);
				const parts: Part[] = [];
				let cursor = 0;
				for (const star of rowStars) {
					if (star.x < cursor) continue;
					if (star.x > cursor) parts.push({ text: " ".repeat(star.x - cursor), fg: colors.bg });
					parts.push({ text: star.glyph, fg: star.color });
					cursor = star.x + 1;
				}
				if (cursor < width) parts.push({ text: " ".repeat(width - cursor), fg: colors.bg });
				row.content = styled(parts);
			}

			for (let rowIndex = 0; rowIndex < logoRows.length; rowIndex += 1) {
				const source = art.rows[rowIndex] ?? "";
				const chars = [...source];
				const visible = Math.max(0, Math.min(chars.length, Math.ceil(eased * 1.35 * chars.length)));
				const parts: Part[] = [];
				for (let x = 0; x < chars.length; x += 1) {
					const char = chars[x]!;
					if (char === " " || x >= visible) {
						parts.push({ text: char, fg: colors.bg });
						continue;
					}
					const base = (x / Math.max(1, art.width - 1) + rowIndex / Math.max(1, art.rows.length - 1)) / 2;
					const t = (base + phase) % 1;
					const distance = Math.abs(t - shinePos);
					const shine = Math.min(1, Math.max(0, 1 - distance / 0.16) * shineStrength);
					parts.push({ text: char, fg: gradientColor(base, stops, shine), bold: shine > 0.2 });
				}
				logoRows[rowIndex]!.content = styled(parts);
			}
			const dots = ".".repeat(1 + (Math.floor(elapsed / 220) % 3));
			subtitle.content = styled([{ text: `v${version}  ·  starting omp${dots}`, fg: colors.dim }]);
			renderer.requestRender?.();
		};

		const cleanup = (): void => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			renderer.keyInput.off("keypress", onKey);
			renderer.off("resize", onResize);
			renderer.root.remove(root);
			root.destroy();
			renderer.requestRender?.();
			resolve();
		};
		const onKey = (): void => cleanup();
		const onResize = (): void => {
			width = renderer.width;
			height = renderer.height;
			root.width = width;
			root.height = height;
			starfield.width = width;
			starfield.height = height;
			content.width = width;
			content.height = height;
			stars = makeStars(width, height);
			rebuild();
			renderFrame();
		};
		const tick = (): void => {
			if (done) return;
			renderFrame();
			if (Date.now() - start >= SPLASH_DURATION_MS) cleanup();
			else timer = setTimeout(tick, 33);
		};
		renderer.keyInput.on("keypress", onKey);
		renderer.on("resize", onResize);
		renderer.requestRender?.();
		timer = setTimeout(tick, 0);
	}
	return promise;
}
