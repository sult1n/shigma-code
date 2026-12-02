/** Общие fake-транспорты для unit-тестов сервисов. */
import type { RpcCommand, RpcFrame, RpcTransport } from "../types.ts";

export class FakeTransport implements RpcTransport {
	readonly sent: RpcCommand[] = [];
	private listeners = new Set<(frame: RpcFrame) => void>();
	private readyFrame?: RpcFrame;
	handler?: (command: RpcCommand) => void;

	send(command: RpcCommand): void {
		this.sent.push(command);
		this.handler?.(command);
	}

	subscribe(listener: (frame: RpcFrame) => void): () => void {
		this.listeners.add(listener);
		// Поздняя подписка всё равно получает ready: так же ведёт себя живой транспорт.
		if (this.readyFrame) queueMicrotask(() => listener(this.readyFrame!));
		return () => this.listeners.delete(listener);
	}

	emit(frame: RpcFrame): void {
		if (frame.type === "ready") this.readyFrame = frame;
		for (const listener of this.listeners) listener(frame);
	}

	last(type: string): RpcCommand | undefined {
		return [...this.sent].reverse().find((command) => command.type === type);
	}

	framesFor(type: string): RpcCommand[] {
		return this.sent.filter((command) => command.type === type);
	}
}

export type DataByCommand = Record<string, unknown>;

/** Автоответчик: отвечает на каждую команду данными из таблицы. */
export function autoRespond(transport: FakeTransport, data: DataByCommand = {}, options: { ready?: boolean; fail?: Record<string, string> } = {}): void {
	transport.handler = (command) => {
		if (command.type === "negotiate_protocol") {
			transport.emit({ id: command.id, type: "response", command: command.type, success: true, data: { protocolVersion: 2 } });
			return;
		}
		const failure = options.fail?.[command.type];
		if (failure) {
			transport.emit({ id: command.id, type: "response", command: command.type, success: false, error: failure });
			return;
		}
		transport.emit({
			id: command.id,
			type: "response",
			command: command.type,
			success: true,
			...(data[command.type] !== undefined ? { data: data[command.type] } : {}),
		});
	};
	if (options.ready !== false) {
		// Подписчик создаётся после autoRespond, поэтому ready шлём следующим тиком.
		queueMicrotask(() => transport.emit({ type: "ready", protocolVersion: 1, supportedProtocolVersions: [1, 2] }));
	}
}
