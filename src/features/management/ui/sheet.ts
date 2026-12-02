/**
 * Единый контейнер нижней шторки. App встраивает его в свой flex-столбец
 * между лентой и композером; модалки рендерятся внутрь него, а не плавают
 * абсолютной коробкой по центру.
 */
import type { BoxRenderable } from "@opentui/core";

let currentHost: BoxRenderable | undefined;

export function setSheetHost(host: BoxRenderable | undefined): void {
	currentHost = host;
}

export function getSheetHost(): BoxRenderable | undefined {
	return currentHost;
}

/** true, если модалка уже смонтирована в общий SheetDock. */
export function isSheetHosted(node: { parent?: unknown }): boolean {
	return Boolean(currentHost && node.parent === currentHost);
}
