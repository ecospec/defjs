import type { Fault } from "../error";
import {
  createDecodeFault,
  createHttpStatusFault,
  createUndecodedHttpStatusFault,
} from "../error";
import { awaitWithSignal, resolveAbortFault } from "../internal/abort";
import {
  EMPTY_BYTES,
  parseBytesBody,
  readBytesText,
  WIRE_NAMES,
} from "../internal/bytes";
import type { HttpResponseType } from "./http_request";
import type { DecodedResponse, HttpMeta, HttpResponse } from "./http_response";
import { failed, toHttpMeta } from "./http_response";
import { resolveInboundRepresentation } from "../internal/inbound_representation";
import { isBlob } from "../internal/type_guards";
import type { AnyStruct } from "../struct";
import { StructError } from "../struct/errors";
import { parseStructValue } from "../struct/parse";
import type {
  DeclaredResponse,
  HttpExecuteAwaitResult,
  RequestSuccessData,
} from "./http";
import {
  getContentType,
  isJsonMediaType,
  jsonMediaTypeError,
} from "./transport/utils";

export function finishUndecoded<
  TOutput extends AnyStruct | undefined,
  TError extends AnyStruct | undefined,
>(meta: HttpMeta): HttpExecuteAwaitResult<TOutput, TError> {
  if (meta.ok) {
    return [
      null,
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions, @typescript-eslint/no-unnecessary-type-assertion -- INTENT: the published RequestSuccessData<TOutput> is a conditional on the caller's generic TOutput that the runtime `!struct` check cannot narrow. Unasserted: TS2322, `undefined` is not assignable to `DeclaredBody<TOutput>`; the type-aware lint reads the deferred conditional as undefined and calls the assertion unnecessary. Typing the internal result as unknown instead fails at defineRequest's published RequestEndpoint return (TS2322)
      undefined as RequestSuccessData<TOutput>,
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- INTENT: with no output struct the response is the HttpMeta itself, but the published DeclaredResponse<TOutput> is a conditional on the caller's generic TOutput. Unasserted: TS2322, `HttpMeta` is not assignable to `DeclaredResponse<TOutput>`
      meta as DeclaredResponse<TOutput>,
    ];
  }
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- INTENT: with no `error` struct the published Fault<TError> data is ErrorBody<TError>, a conditional on the caller's generic TError that the runtime `!struct` check cannot narrow. Unasserted: TS2345, `undefined` is not assignable to `ErrorBody<TError>`. Typing this internal result as AnyFault instead fails at defineRequest's published RequestEndpoint return (TS2322, AnyFault is not FaultOf<DeclaredBody<TError>>)
  return failed(createUndecodedHttpStatusFault(meta) as Fault<TError>);
}

export function finishDecoded<
  TOutput extends AnyStruct | undefined,
  TError extends AnyStruct | undefined,
>(meta: HttpMeta, decoded: unknown): HttpExecuteAwaitResult<TOutput, TError> {
  const decodedResponse: DecodedResponse<unknown> = {
    headers: meta.headers,
    ok: meta.ok,
    status: meta.status,
    statusText: meta.statusText,
    url: meta.url,
    body: decoded,
  };
  if (meta.ok) {
    return [
      null,
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- INTENT: convertBody parsed `decoded` with definition.output, but the published RequestSuccessData<TOutput> is a conditional on the caller's generic TOutput. Unasserted: TS2322, `unknown` is not assignable to `DeclaredBody<TOutput>`
      decoded as RequestSuccessData<TOutput>,
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- INTENT: same decoded body inside the published DeclaredResponse<TOutput> conditional. Unasserted: TS2322, `DecodedResponse<unknown>` is not assignable to `DeclaredResponse<TOutput>`
      decodedResponse as DeclaredResponse<TOutput>,
    ];
  }
  return failed(
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- INTENT: `data` was decoded with definition.error, but the published Fault<TError> types it as ErrorBody<TError>, a conditional on the caller's generic TError. Unasserted: TS2345, `unknown` is not assignable to `ErrorBody<TError>`. Typing this internal result as AnyFault instead fails at defineRequest's published RequestEndpoint return (TS2322)
    createHttpStatusFault(decodedResponse) as Fault<TError>,
  );
}

export function decodeErrorFault<
  TOutput extends AnyStruct | undefined,
  TError extends AnyStruct | undefined,
>(
  error: unknown,
  meta: HttpMeta,
  signal?: AbortSignal,
): HttpExecuteAwaitResult<TOutput, TError> {
  return failed(
    (signal && resolveAbortFault(signal)) ??
      createDecodeFault(
        error instanceof StructError
          ? "RES_STRUCT_MISMATCH"
          : "RES_DECODE_FAILED",
        error,
        meta,
      ),
  );
}

/**
 * Synchronously decodes a response returned straight from `parseFetchResponse` with no interceptor in between.
 * Avoids extra `async` Promise wrapping and redundant media-type checks when the body is already parsed.
 */
/**
 * Turns the response the interceptor chain settled with into the call's result tuple.
 *
 * `ok` is the only fork, and only one side ever decodes: `output` for a 2xx status, `error` for any other. With
 * nothing declared for that side the body is never read, not even to fail on. A caller abort during a conversion
 * wins over the conversion's own fault.
 */
export function decodeResponse<
  TOutput extends AnyStruct | undefined,
  TError extends AnyStruct | undefined,
>(
  definition: { readonly output?: TOutput; readonly error?: TError },
  response: HttpResponse<unknown>,
  signal: AbortSignal,
):
  | HttpExecuteAwaitResult<TOutput, TError>
  | Promise<HttpExecuteAwaitResult<TOutput, TError>> {
  const struct = response.ok ? definition.output : definition.error;

  if (!struct) {
    return finishUndecoded(toHttpMeta(response));
  }

  const representation = resolveInboundRepresentation(struct);
  const contentType = getContentType(response.headers);
  // The media type is checked first, before the body is looked at or read, so a response without
  // content (HEAD, 204, 205, 304) is held to the declaration like any other.
  if (representation === "json" && !isJsonMediaType(contentType)) {
    return failed(
      resolveAbortFault(signal) ??
        createDecodeFault(
          "RES_MEDIA_TYPE_INVALID",
          jsonMediaTypeError(contentType),
          toHttpMeta(response),
        ),
    );
  }

  const body = response.body;
  if (body !== undefined && isBlob(body)) {
    return awaitWithSignal(
      () => convertBlob(struct, representation, body),
      signal,
    ).then(
      (decoded) => finishDecoded<TOutput, TError>(response, decoded),
      (error: unknown) => decodeErrorFault(error, toHttpMeta(response), signal),
    );
  }

  try {
    const decoded =
      body === undefined
        ? parseStructValue(
            struct,
            parseBytesBody(representation, EMPTY_BYTES, contentType),
          )
        : convertSyncBody(struct, representation, body, signal);
    return finishDecoded(response, decoded);
  } catch (error) {
    // A representation failure is not a struct mismatch, and a failed decode has no body.
    return decodeErrorFault(error, toHttpMeta(response), signal);
  }
}

/**
 * The body as the declared struct reads it. An interceptor's body may already be text, bytes, or a parsed value;
 * the struct kind decides what it is read as.
 */
function convertSyncBody(
  struct: AnyStruct,
  representation: HttpResponseType,
  body: unknown,
  signal: AbortSignal,
): unknown {
  signal.throwIfAborted();
  switch (representation) {
    case "json": {
      // A JSON string is a string root: the transport already parsed bytes, so do not parse again.
      if (typeof body === "string") {
        return parseStructValue(struct, body, WIRE_NAMES);
      }
      const text = readBytesText(body);
      return parseStructValue(
        struct,
        text === undefined ? body : JSON.parse(text),
        WIRE_NAMES,
      );
    }
    case "text":
      return parseStructValue(struct, readBytesText(body) ?? body);
    default:
      return parseStructValue(struct, body);
  }
}

async function convertBlob(
  struct: AnyStruct,
  representation: HttpResponseType,
  blob: Blob,
): Promise<unknown> {
  switch (representation) {
    case "json":
      return parseStructValue(
        struct,
        JSON.parse(await blob.text()),
        WIRE_NAMES,
      );
    case "text":
      return parseStructValue(struct, await blob.text());
    default:
      return parseStructValue(struct, blob);
  }
}
