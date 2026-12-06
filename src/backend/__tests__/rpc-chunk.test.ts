import assert from "node:assert/strict";
import test from "node:test";
import { RpcChunkDecoder } from "../rpc-chunk.ts";

function chunked(payload: unknown, parts: number, chunkId = "chunk-1"): Record<string, unknown>[] {
	const text = JSON.stringify(payload);
	const buffer = Buffer.from(text, "utf8");
	const size = Math.ceil(buffer.length / parts);
	const chunks: Record<string, unknown>[] = [];
	for (let index = 0; index < parts; index += 1) {
		const slice = buffer.subarray(index * size, Math.min(buffer.length, (index + 1) * size));
		chunks.push({
			type: "rpc_chunk",
			chunkId,
			index,
			count: parts,
			byteLength: buffer.length,
			data: slice.toString("base64"),
		});
	}
	return chunks;
}

test("rpc chunk: собирает многочанковый кадр", () => {
	const decoder = new RpcChunkDecoder();
	const payload = { type: "response", id: "r1", command: "get_messages_page", success: true, data: { messages: Array.from({ length: 10 }, (_, i) => ({ i })), blob: "x".repeat(1_300_000) } };
	const chunks = chunked(payload, 6);
	assert.equal(decoder.push(chunks[0]!), undefined);
	assert.equal(decoder.push(chunks[1]!), undefined);
	assert.equal(decoder.push(chunks[2]!), undefined);
	assert.equal(decoder.push(chunks[3]!), undefined);
	assert.equal(decoder.push(chunks[4]!), undefined);
	const frame = decoder.push(chunks[5]!);
	assert.deepEqual(frame, payload);
	assert.equal(decoder.pending, false);
});

test("rpc chunk: обычный кадр проходит без изменений", () => {
	const decoder = new RpcChunkDecoder();
	const frame = { type: "response", id: "x" };
	assert.equal(decoder.push(frame), frame);
});

test("rpc chunk: битая последовательность сразу бросает и сбрасывается", () => {
	const decoder = new RpcChunkDecoder();
	const chunks = chunked({ type: "response", id: "x", blob: "y".repeat(1_100_000) }, 5);
	decoder.push(chunks[0]!);
	assert.throws(() => decoder.push(chunks[2]!), /mismatch/);
	assert.equal(decoder.pending, false);
});

test("rpc chunk: неверный base64/metadata бросает", () => {
	const decoder = new RpcChunkDecoder();
	assert.throws(() => decoder.push({ type: "rpc_chunk", chunkId: "c", index: 0, count: 2, byteLength: 1_048_576, data: "!!!" }), /invalid rpc chunk data/);
	assert.throws(() => decoder.push({ type: "rpc_chunk", chunkId: "c", index: 1, count: 2, byteLength: 1_048_576, data: "YQ==" }), /start at index 0/);
});
