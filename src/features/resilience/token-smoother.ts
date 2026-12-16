/**
 * Адаптивный сглаживатель входящих токенов для thinking/assistant-стрима.
 * Приходит пачками от провайдера, а отдаёт в UI мелкими порциями по 16ms.
 */
import type { BackendEvent } from "../../state/types.ts";

export type SmoothableTokenEvent =
	| Extract<BackendEvent, { type: "thinking_delta" }>
	| Extract<BackendEvent, { type: "assistant_text" }>;

export type TokenSmootherOptions = {
	/** Тик сглаживания, по умолчанию 16ms (~60 FPS). */
	tickMs?: number;
	/** Обычная порция при небольшом буфере, 2–4 символа. */
	baseChars?: number;
	/** После порога включается пропорциональное ускорение сброса. */
	thresholdChars?: number;
	/** За сколько тиков в среднем сбрасывать буфер при переполнении. */
	drainTicks?: number;
	onEmit: (event: SmoothableTokenEvent) => void;
};

/** Отрезать не больше max символов, не разрывая суррогатную пару. */
function prefixLength(text: string, max: number): number {
	let end = Math.min(Math.max(0, Math.floor(max)), text.length);
	if (end > 0 && end < text.length) {
		const code = text.charCodeAt(end - 1);
		if (code >= 0xd800 && code <= 0xdbff) end = Math.min(text.length, end + 1);
	}
	return end;
}

export class TokenSmoother {
	readonly tickMs: number;
	readonly baseChars: number;
	readonly thresholdChars: number;
	readonly drainTicks: number;
	private readonly onEmit: (event: SmoothableTokenEvent) => void;
	private queue: SmoothableTokenEvent[] = [];
	private bufferedChars = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private disposed = false;

	constructor(options: TokenSmootherOptions) {
		this.tickMs = Math.max(1, Math.floor(options.tickMs ?? 16));
		this.baseChars = Math.max(1, Math.floor(options.baseChars ?? 3));
		this.thresholdChars = Math.max(this.baseChars, Math.floor(options.thresholdChars ?? 150));
		this.drainTicks = Math.max(1, Math.floor(options.drainTicks ?? 8));
		this.onEmit = options.onEmit;
	}

	get bufferedLength(): number {
		return this.bufferedChars;
	}

	push(event: SmoothableTokenEvent): void {
		if (this.disposed || event.delta.length === 0) return;
		const last = this.queue[this.queue.length - 1];
		if (last && last.type === event.type && last.id === event.id) {
			last.delta += event.delta;
		} else {
			this.queue.push({ ...event });
		}
		this.bufferedChars += event.delta.length;
		this.ensureTimer();
	}

	/** Мгновенно отдать весь остаток буфера (message_end/turn_end/abort). */
	flush(): void {
		this.clearTimer();
		if (this.bufferedChars === 0) return;
		this.emitPrefix(Number.POSITIVE_INFINITY);
	}

	dispose(): void {
		this.disposed = true;
		this.clearTimer();
		this.queue.length = 0;
		this.bufferedChars = 0;
	}

	private clearTimer(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
	}

	private ensureTimer(): void {
		if (this.disposed || this.timer !== undefined) return;
		this.timer = setTimeout(() => this.tick(), this.tickMs);
		this.timer.unref?.();
	}

	private tick(): void {
		this.timer = undefined;
		if (this.disposed || this.bufferedChars === 0) return;
		const limit =
			this.bufferedChars > this.thresholdChars
				? Math.max(this.baseChars, Math.ceil(this.bufferedChars / this.drainTicks))
				: this.baseChars;
		this.emitPrefix(limit);
		if (this.bufferedChars > 0 && !this.disposed) this.ensureTimer();
	}

	private emitPrefix(limit: number): void {
		let remaining = limit;
		while (remaining > 0 && this.queue.length > 0) {
			const head = this.queue[0]!;
			if (head.delta.length === 0) {
				this.queue.shift();
				continue;
			}
			const count = prefixLength(head.delta, remaining);
			const piece = head.delta.slice(0, count);
			if (count >= head.delta.length) this.queue.shift();
			else head.delta = head.delta.slice(count);
			this.bufferedChars -= piece.length;
			remaining -= piece.length;
			if (head.type === "thinking_delta") {
				this.onEmit({ type: "thinking_delta", id: head.id, delta: piece, at: head.at });
			} else {
				this.onEmit({ type: "assistant_text", id: head.id, delta: piece });
			}
		}
	}
}
