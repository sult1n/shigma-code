/**
 * Декодер `rpc_chunk` из RPC v2. Omp режет большие JSON-кадры (например,
 * ответ `get_messages_page`) на base64-куски; этот класс собирает их обратно.
 *
 * Формат куска:
 * { type:"rpc_chunk", chunkId:string, index:number, count:number,
 *   byteLength:number, data:string(base64) }
 */
export const DEFAULT_MAX_FRAME_BYTES = 1 * 1024 * 1024;
export const DEFAULT_MAX_REASSEMBLED_BYTES = 64 * 1024 * 1024;
export const DEFAULT_MAX_CHUNK_BYTES = 256 * 1024;
const MIN_CHUNKED_FRAME_BYTES = 1 * 1024 * 1024;

export type RpcChunkFrame = {
	type: "rpc_chunk";
	chunkId: string;
	index: number;
	count: number;
	byteLength: number;
	data: string;
};

type ChunkState = {
	chunkId: string;
	count: number;
	byteLength: number;
	nextIndex: number;
	chunks: Buffer[];
	receivedBytes: number;
};

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isChunk(value: unknown): value is RpcChunkFrame {
	return isObject(value) && value.type === "rpc_chunk";
}

function decodeBase64(text: unknown): Buffer {
	if (typeof text !== "string" || text.length === 0) throw new Error("invalid rpc chunk data");
	if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)) {
		throw new Error("invalid rpc chunk data");
	}
	const buffer = Buffer.from(text, "base64");
	if (buffer.toString("base64") !== text) throw new Error("invalid rpc chunk data");
	return buffer;
}

export class RpcChunkDecoder {
	private current?: ChunkState;
	private maxFrameBytes: number;
	private maxChunkBytes: number;
	private maxReassembledBytes: number;

	constructor(maxFrameBytes = DEFAULT_MAX_FRAME_BYTES, maxReassembledBytes = DEFAULT_MAX_REASSEMBLED_BYTES) {
		this.maxFrameBytes = Math.max(1, maxFrameBytes);
		this.maxChunkBytes = Math.min(DEFAULT_MAX_CHUNK_BYTES, this.maxFrameBytes);
		this.maxReassembledBytes = Math.max(this.maxFrameBytes, maxReassembledBytes);
	}

	setLimits(maxFrameBytes?: number, maxReassembledBytes?: number): void {
		if (typeof maxFrameBytes === "number" && Number.isFinite(maxFrameBytes) && maxFrameBytes > 0) {
				this.maxFrameBytes = Math.max(1, Math.floor(maxFrameBytes));
			this.maxChunkBytes = Math.min(DEFAULT_MAX_CHUNK_BYTES, this.maxFrameBytes);
		}
		if (
			typeof maxReassembledBytes === "number" &&
			Number.isFinite(maxReassembledBytes) &&
			maxReassembledBytes > 0
		) {
			this.maxReassembledBytes = Math.max(this.maxFrameBytes, Math.floor(maxReassembledBytes));
		}
	}

	get pending(): boolean {
		return this.current !== undefined;
	}

	reset(): void {
		this.current = undefined;
	}

	/**
	 * Возвращает готовый кадр после последнего чанка; `undefined` — кадр
	 * обычный и его нужно обработать сразу, либо последовательность ещё не
	 * собрана. Ошибки формата бросают исключение и сбрасывают состояние.
	 */
	push(frame: unknown): Record<string, unknown> | undefined {
		if (!isChunk(frame)) {
			if (this.current) {
				this.reset();
				throw new Error("rpc chunk sequence interrupted");
			}
			if (!isObject(frame)) throw new Error("rpc frame must be an object");
			return frame;
		}

		try {
			const chunkId = frame.chunkId;
			const index = frame.index;
			const count = frame.count;
			const byteLength = frame.byteLength;
			if (
				typeof chunkId !== "string" ||
				chunkId.length === 0 ||
				chunkId.length > 128 ||
				!Number.isSafeInteger(index) ||
				!Number.isSafeInteger(count) ||
				!Number.isSafeInteger(byteLength) ||
				index < 0 ||
				count < 2 ||
				index >= count ||
				byteLength < MIN_CHUNKED_FRAME_BYTES ||
				byteLength > this.maxReassembledBytes ||
				count > Math.ceil(this.maxReassembledBytes / this.maxChunkBytes)
			) {
				throw new Error("invalid rpc chunk metadata");
			}
			const data = decodeBase64(frame.data);
			if (data.byteLength > this.maxChunkBytes) throw new Error("rpc chunk payload exceeds the transport limit");

			if (!this.current) {
				if (index !== 0) throw new Error("rpc chunk sequence must start at index 0");
				this.current = {
					chunkId,
					count,
					byteLength,
					nextIndex: 0,
					chunks: [],
					receivedBytes: 0,
				};
			}
			const state = this.current;
			if (
				state.chunkId !== chunkId ||
				state.count !== count ||
				state.byteLength !== byteLength ||
				state.nextIndex !== index
			) {
				throw new Error("rpc chunk sequence mismatch");
			}
			state.chunks.push(data);
			state.receivedBytes += data.byteLength;
			state.nextIndex += 1;
			if (state.receivedBytes > state.byteLength) throw new Error("rpc chunk sequence exceeds declared length");
			if (state.nextIndex < state.count) return undefined;
			if (state.receivedBytes !== state.byteLength) throw new Error("rpc chunk sequence length mismatch");
			this.reset();
			const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(state.chunks));
			const parsed = JSON.parse(text) as unknown;
			if (!isObject(parsed)) throw new Error("rpc chunk must decode to an object");
			return parsed;
		} catch (error) {
			this.reset();
			throw error;
		}
	}
}
