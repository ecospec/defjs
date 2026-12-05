export interface EventStreamMessage {
  id: string;
  event: string;
  data: string;
}

export class SSEParserLimitError extends Error {
  constructor() {
    super("SSE parser buffer exceeded maxBufferSize");
    this.name = "SSEParserLimitError";
  }
}

function watchSignal(signal: AbortSignal): {
  readonly signal: AbortSignal;
  readonly aborted: Promise<never>;
  readonly release: () => void;
} {
  const { promise, reject } = Promise.withResolvers<never>();
  const onAbort = () => reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  void promise.catch(() => undefined);
  return {
    signal,
    aborted: promise,
    release: () => signal.removeEventListener("abort", onAbort),
  };
}

export async function readStreamBytes(
  stream: ReadableStream<Uint8Array>,
  onChunk: (chunk: Uint8Array) => void | Promise<void>,
  signal?: AbortSignal,
  onReadError?: (error: unknown) => void,
): Promise<void> {
  const reader = stream.getReader();
  const abortState = signal ? watchSignal(signal) : undefined;
  try {
    for (;;) {
      let result: Awaited<ReturnType<typeof reader.read>>;
      try {
        if (abortState) {
          abortState.signal.throwIfAborted();
          const reading = reader.read();
          void reading.catch(() => undefined);
          result = await Promise.race([reading, abortState.aborted]);
          abortState.signal.throwIfAborted();
        } else {
          result = await reader.read();
        }
      } catch (error) {
        onReadError?.(error);
        throw error;
      }
      if (result.done) return;
      await onChunk(result.value);
    }
  } catch (error) {
    void reader.cancel(error).catch(() => undefined);
    throw error;
  } finally {
    abortState?.release();
    reader.releaseLock();
  }
}

export interface LineParserOptions {
  maxBufferSize?: number;
}

/** Split byte chunks at the WHATWG SSE CR, LF and CRLF line boundaries. */
export function createLineParser(
  onLine: (line: Uint8Array) => void | Promise<void>,
  options?: LineParserOptions,
): (chunk: Uint8Array) => Promise<void> {
  const limit = options?.maxBufferSize;
  const parts: Uint8Array[] = [];
  let byteLength = 0;
  let afterCR = false;

  function append(part: Uint8Array): void {
    byteLength += part.length;
    if (limit !== undefined && byteLength > limit)
      throw new SSEParserLimitError();
    parts.push(part);
  }

  function finishLine(segment: Uint8Array): Uint8Array {
    if (parts.length === 0) {
      if (limit !== undefined && segment.length > limit)
        throw new SSEParserLimitError();
      return segment;
    }
    append(segment);
    const line = new Uint8Array(byteLength);
    let offset = 0;
    for (const part of parts) {
      line.set(part, offset);
      offset += part.length;
    }
    parts.length = 0;
    byteLength = 0;
    return line;
  }

  return async (chunk) => {
    let start = 0;
    const len = chunk.length;
    if (afterCR && len > 0) {
      afterCR = false;
      if (chunk[0] === 10) start = 1;
    }
    if (chunk.indexOf(13, start) === -1) {
      let nl: number;
      while ((nl = chunk.indexOf(10, start)) !== -1) {
        const line = finishLine(chunk.subarray(start, nl));
        start = nl + 1;
        const pending = onLine(line);
        if (pending) await pending;
      }
      if (start < len) append(chunk.subarray(start));
      return;
    }
    for (let cursor = start; cursor < len; cursor += 1) {
      const byte = chunk[cursor];
      if (afterCR) {
        afterCR = false;
        if (byte === 10) {
          start = cursor + 1;
          continue;
        }
      }
      if (byte !== 10 && byte !== 13) continue;
      const line = finishLine(chunk.subarray(start, cursor));
      afterCR = byte === 13;
      start = cursor + 1;
      const pending = onLine(line);
      if (pending) await pending;
    }
    if (start < len) append(chunk.subarray(start));
  };
}

export interface MessageParserOptions {
  maxBufferSize?: number;
}

function matchField(buf: Uint8Array, len: number, target: string): boolean {
  if (len !== target.length) return false;
  for (let i = 0; i < len; i += 1) {
    if (buf[i] !== target.charCodeAt(i)) return false;
  }
  return true;
}

/** Interpret SSE fields and dispatch only when a blank line ends a data-bearing event. */
export function createMessageParser(
  onId: (id: string) => void,
  onRetry: (retry: number) => void,
  onMessage?: (message: Omit<EventStreamMessage, "id">) => void | Promise<void>,
  options?: MessageParserOptions,
): (line: Uint8Array) => void | Promise<void> {
  const limit = options?.maxBufferSize;
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let firstLine = true;
  let id = "";
  let idPending = false;
  let event = "";
  let data = "";
  let hasData = false;
  let dataBytes = 0;

  return (line) => {
    let content = line;
    if (firstLine) {
      firstLine = false;
      if (line[0] === 0xef && line[1] === 0xbb && line[2] === 0xbf)
        content = line.subarray(3);
    }
    if (content.length === 0) {
      if (idPending) {
        onId(id);
        idPending = false;
      }
      if (hasData) {
        const message = { event, data };
        event = "";
        data = "";
        hasData = false;
        dataBytes = 0;
        return onMessage?.(message);
      }
      event = "";
      return undefined;
    }

    const separator = content.indexOf(58);
    if (separator === 0) return undefined;
    const fieldLen = separator < 0 ? content.length : separator;
    let valueStart = separator < 0 ? content.length : separator + 1;
    if (content[valueStart] === 32) valueStart += 1;

    if (matchField(content, fieldLen, "data")) {
      dataBytes += content.length - valueStart + 1;
      if (limit !== undefined && dataBytes > limit)
        throw new SSEParserLimitError();
      const value = decoder.decode(content.subarray(valueStart));
      if (hasData) {
        data += `\n${value}`;
      } else {
        data = value;
        hasData = true;
      }
    } else if (matchField(content, fieldLen, "event")) {
      event = decoder.decode(content.subarray(valueStart));
    } else if (matchField(content, fieldLen, "id")) {
      if (content.indexOf(0, valueStart) === -1) {
        id = decoder.decode(content.subarray(valueStart));
        idPending = true;
      }
    } else if (matchField(content, fieldLen, "retry")) {
      const valueBytes = content.subarray(valueStart);
      let retryMs = 0;
      let valid = valueBytes.length > 0;
      for (const byte of valueBytes) {
        if (byte < 48 || byte > 57) {
          valid = false;
          break;
        }
        retryMs = Math.min(retryMs * 10 + (byte - 48), 2_147_483_647);
      }
      if (valid) onRetry(retryMs);
    }
    return undefined;
  };
}
