import type { HttpRequest } from "../http/http_request";

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

export const EMPTY_BYTES: Uint8Array<ArrayBuffer> = new Uint8Array(0);
// A JSON payload reads its wire names. One shared record saves an allocation per message or response.
export const WIRE_NAMES = { aliases: true } as const;

export function encodeUtf8(value: string): Uint8Array<ArrayBuffer> {
  return textEncoder.encode(value);
}

export function decodeBytes(value: ArrayBuffer | ArrayBufferView): string {
  return textDecoder.decode(value);
}

export function readBytesText(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return decodeBytes(value);
  }
  return undefined;
}

/** The bytes of `content` as a buffer. A view over a SharedArrayBuffer keeps its shared storage. */
export function toArrayBuffer(content: Uint8Array): ArrayBufferLike {
  const { buffer, byteLength, byteOffset } = content;
  if (
    buffer instanceof ArrayBuffer &&
    byteOffset === 0 &&
    byteLength === buffer.byteLength
  ) {
    return buffer;
  }
  return buffer.slice(byteOffset, byteOffset + byteLength);
}

export function parseBytesBody(
  responseType: HttpRequest["responseType"],
  content: Uint8Array<ArrayBuffer>,
  contentType: string,
): unknown {
  switch (responseType) {
    case "json":
      return JSON.parse(decodeBytes(content));
    case "text":
      return decodeBytes(content);
    case "blob":
      return new Blob([content], { type: contentType });
    case "arraybuffer":
      return toArrayBuffer(content);
    default:
      return null;
  }
}

export function concatChunks(
  chunks: readonly Uint8Array[],
  totalLength?: number,
): Uint8Array<ArrayBuffer> {
  // PERF: single ArrayBuffer-backed chunk avoids allocating and copying a second buffer.
  if (chunks.length === 1) {
    for (const chunk of chunks) {
      if (chunk.buffer instanceof ArrayBuffer) {
        return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      }
    }
  }
  let total = totalLength ?? 0;
  if (totalLength === undefined) {
    for (const chunk of chunks) {
      total += chunk.byteLength;
    }
  }
  const chunksAll = new Uint8Array(total);
  let position = 0;
  for (const chunk of chunks) {
    chunksAll.set(chunk, position);
    position += chunk.length;
  }
  return chunksAll;
}
