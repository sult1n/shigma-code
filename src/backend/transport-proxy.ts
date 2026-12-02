/**
 * Стабильный транспорт для RpcActions: после рестарта omp RPC-клиент не
 * пересоздаётся, а прокси переподписывается на новый дочерний процесс.
 */
import type { RpcFrame, RpcTransport } from "../features/management/types.ts";

export class TransportProxy implements RpcTransport {
	private target?: RpcTransport;
	private unsubscribe?: () => void;
	private lastReady?: RpcFrame;
	private readonly listeners = new Set<(frame: RpcFrame) => void>();

	constructor(target?: RpcTransport) {
		this.attach(target);
	}

	attach(target: RpcTransport | undefined): void {
		this.unsubscribe?.();
		this.unsubscribe = undefined;
		this.target = target;
		if (!target) return;
		this.unsubscribe = target.subscribe((frame) => {
			if (frame.type === "ready") this.lastReady = frame;
			for (const listener of this.listeners) listener(frame);
		});
	}

	send(command: Parameters<RpcTransport["send"]>[0]): void {
		this.target?.send(command);
	}

	subscribe(listener: Parameters<RpcTransport["subscribe"]>[0]): () => void {
		this.listeners.add(listener);
		if (this.lastReady) queueMicrotask(() => listener(this.lastReady!));
		return () => this.listeners.delete(listener);
	}

	dispose(): void {
		this.unsubscribe?.();
		this.unsubscribe = undefined;
		this.listeners.clear();
		this.lastReady = undefined;
		this.target = undefined;
	}
}
