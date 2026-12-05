import { isDefaultPickFirstBalancer } from "../balancer/pick_first_default";
import { isOffline, pickEndpoint } from "../balancer/runtime";
import { retryBudgetFor } from "../balancer/retry_budget";
import type { Client } from "../client/client";
import { CLIENT } from "../client/client";
import {
  resolvePlatformFetch,
  type ClientConfig,
  type FetchHandle,
} from "../client/config";
import type { AnyFault, PreflightFault } from "../error";
import { createDecodeFault, createPreflightFault } from "../error";
import {
  hasHttpInterceptors,
  makeChain,
  resolveHttpInterceptors,
} from "../interceptor/interceptor";
import {
  awaitWithSignal,
  resolveAbortedFault,
  resolveAbortFault,
} from "../internal/abort";
import { wait } from "../internal/backoff";
import { WIRE_NAMES } from "../internal/bytes";
import { generateCorrelationId } from "../internal/correlation_id";
import type { EndpointInput } from "../internal/endpoint_input";
import { discardResponseBody } from "../internal/fetch";
import type { HttpRequest, HttpResponseType } from "./http_request";
import type { HttpMeta, HttpResponse } from "./http_response";
import { failed } from "./http_response";
import { resolveInboundRepresentation } from "../internal/inbound_representation";
import {
  materializeOutboundRequest,
  runOutboundBuilder,
  type MaterializedRequest,
} from "../internal/outbound_request";
import { preflight, preflightDirect } from "../internal/preflight";
import type { RetryPolicy } from "../internal/retry";
import {
  computeAttemptRetryDelay,
  isRetryMethod,
  readRetryAfterDelayMs,
  resolveRetryPolicy,
  retryStep,
} from "../internal/retry";
import {
  createResolvedRequestUrl,
  fillCompiledPath,
  RequestUrlError,
  resolveDirectQueryString,
  type CompiledPathTemplate,
} from "../internal/url";
import type { AnyStruct } from "../struct";
import { parseStructValue } from "../struct/parse";
import {
  decodeErrorFault,
  decodeResponse,
  finishDecoded,
  finishUndecoded,
} from "./decode";
import type {
  HttpExecuteAwaitResult,
  HttpExecuteOptions,
  RequestDefinition,
} from "./http";
import { prepareHttpRequest } from "./request";
import type { Attempt } from "./send";
import {
  abortSends,
  attemptReport,
  foreignFault,
  hasSettleableSends,
  isSending,
  NOT_ATTEMPTED,
  send,
  transportFault,
} from "./send";
import { GET_ACCEPT_INIT } from "./transport/fetch";
import { isReadableStreamBody } from "./transport/fetch_init";
import {
  getContentType,
  isJsonMediaType,
  jsonMediaTypeError,
} from "./transport/utils";

const EMPTY_BUILT: MaterializedRequest = {};

type HttpExecutionDefinition<
  TInput extends AnyStruct | undefined,
  TOutput extends AnyStruct | undefined,
  TError extends AnyStruct | undefined,
> = Omit<RequestDefinition<TInput>, "output" | "error"> & {
  output?: TOutput;
  error?: TError;
  readonly pathTemplate?: CompiledPathTemplate;
};

/** What the retry policy is shown of a failed attempt that it may retry. */
interface RetryFacts {
  /** The failure is a timeout, no response, or a status in `statusCodes`; the methods sent decide the rest, once a retry is on the table. */
  readonly retryable: boolean;
  /** Every method sent in the attempt, for the policy's method list. */
  readonly methods: readonly string[];
  readonly status: number | undefined;
  readonly headers: Headers | undefined;
  readonly retryAfterMs: number | undefined;
  /** The method of the last request sent; the defined method until one is sent. */
  readonly method: string;
  readonly endpoint: string;
}

interface AttemptResult<
  TOutput extends AnyStruct | undefined,
  TError extends AnyStruct | undefined,
> {
  readonly result: HttpExecuteAwaitResult<TOutput, TError>;
  /** No endpoint could be used: the pick failed or the selected URL did not resolve. */
  readonly unselected: boolean;
  /** Set only when the policy can ask whether to retry; see `retryFacts`. */
  readonly retry: RetryFacts | undefined;
}

function unwrapAttemptResult<
  TOutput extends AnyStruct | undefined,
  TError extends AnyStruct | undefined,
>(
  attempt: AttemptResult<TOutput, TError>,
): HttpExecuteAwaitResult<TOutput, TError> {
  return attempt.result;
}

/** Runs the operation once, or as often as the retry policy asks. */
export function executeHttp<
  TInput extends AnyStruct | undefined,
  TOutput extends AnyStruct | undefined,
  TError extends AnyStruct | undefined,
>(
  client: Client,
  definition: HttpExecutionDefinition<TInput, TOutput, TError>,
  input: EndpointInput<TInput> | undefined,
): Promise<HttpExecuteAwaitResult<TOutput, TError>> {
  const clientConfig = client[CLIENT].config;
  const options = client[CLIENT].options;
  const policy = resolveRetryPolicy(options?.retry ?? clientConfig.retry);
  // PERF: no policy means one attempt: no loop, no budget, no signal for the waits.
  if (policy === undefined) {
    if (
      options === undefined &&
      clientConfig.endpoints.length === 1 &&
      isDefaultPickFirstBalancer(clientConfig.balancer) &&
      !hasHttpInterceptors(clientConfig.interceptors) &&
      clientConfig.finalizeHeaders === undefined &&
      clientConfig.headers === undefined &&
      !clientConfig.withCredentials &&
      definition.method === "GET" &&
      definition.output !== undefined &&
      definition.error === undefined &&
      resolveInboundRepresentation(definition.output) === "json"
    ) {
      const platformFetch = resolvePlatformFetch(clientConfig.http.handle);
      if (platformFetch !== undefined) {
        return runFastPlatformGetJson(
          platformFetch,
          clientConfig,
          definition,
          definition.output,
          input,
        );
      }
    }
    return attemptHttpGuarded(
      clientConfig,
      definition,
      input,
      options,
      undefined,
      clientConfig.interceptors.length > 0
        ? generateCorrelationId()
        : undefined,
      0,
    ).then(unwrapAttemptResult);
  }

  return executeHttpWithRetry(clientConfig, definition, input, options, policy);
}

/** 2-await fast path for single-endpoint default GET + JSON calls on untouched platform fetch. */
async function runFastPlatformGetJson<
  TInput extends AnyStruct | undefined,
  TOutput extends AnyStruct | undefined,
  TError extends AnyStruct | undefined,
>(
  fetchImpl: FetchHandle,
  clientConfig: ClientConfig,
  definition: HttpExecutionDefinition<TInput, TOutput, TError>,
  outputStruct: AnyStruct,
  input: EndpointInput<TInput> | undefined,
): Promise<HttpExecuteAwaitResult<TOutput, TError>> {
  const scope = preflightDirect(definition.input, input);
  if (scope instanceof Error) {
    return failed(scope);
  }
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- PERF: caller verified `endpoints.length === 1`; avoids pickEndpoint allocations on single-endpoint default clients.
  const baseEndpoint = clientConfig.endpoints[0] as string;

  let url: URL;
  try {
    const built =
      definition.builder === undefined
        ? EMPTY_BUILT
        : materializeOutboundRequest(
            runOutboundBuilder(scope.input, definition.builder),
            "http",
            scope.guides,
          );
    if (built.body !== undefined || built.headers !== undefined) {
      return (
        await attemptHttpGuarded(
          clientConfig,
          definition,
          input,
          undefined,
          undefined,
          undefined,
          0,
        )
      ).result;
    }
    const search = resolveDirectQueryString(
      built.query,
      clientConfig.querySerializer,
    );
    const pathStr = fillCompiledPath(
      definition.path,
      definition.pathTemplate,
      built.params,
    );
    url = createResolvedRequestUrl(baseEndpoint, pathStr, search);
    if (url.username !== "" || url.password !== "") {
      throw new TypeError("The URL must not include credentials");
    }
  } catch (error) {
    return failed(createPreflightFault("REQ_BUILD_FAILED", error));
  }

  let raw: Response;
  try {
    raw = await fetchImpl(url, GET_ACCEPT_INIT);
  } catch (error) {
    return failed(transportFault(error));
  }

  const status = raw.status;
  const ok = status >= 200 && status < 300;
  const meta: HttpMeta = {
    headers: raw.headers,
    ok,
    status,
    statusText: raw.statusText,
    url: raw.url,
  };
  if (!ok) {
    discardResponseBody(raw);
    return finishUndecoded(meta);
  }
  const contentType = getContentType(raw.headers);
  if (!isJsonMediaType(contentType)) {
    discardResponseBody(raw);
    return failed(
      createDecodeFault(
        "RES_MEDIA_TYPE_INVALID",
        jsonMediaTypeError(contentType),
        meta,
      ),
    );
  }
  let text: string;
  try {
    text = await raw.text();
  } catch (error) {
    return failed(createPreflightFault("NET_BODY_INCOMPLETE", error, meta));
  }
  try {
    const decoded: unknown = parseStructValue(
      outputStruct,
      JSON.parse(text),
      WIRE_NAMES,
    );
    return finishDecoded(meta, decoded);
  } catch (error) {
    return decodeErrorFault(error, meta);
  }
}

async function executeHttpWithRetry<
  TInput extends AnyStruct | undefined,
  TOutput extends AnyStruct | undefined,
  TError extends AnyStruct | undefined,
>(
  clientConfig: ClientConfig,
  definition: HttpExecutionDefinition<TInput, TOutput, TError>,
  input: EndpointInput<TInput> | undefined,
  options: HttpExecuteOptions | undefined,
  policy: RetryPolicy,
): Promise<HttpExecuteAwaitResult<TOutput, TError>> {
  const correlationId = hasHttpInterceptors(clientConfig.interceptors)
    ? generateCorrelationId()
    : undefined;
  const budget = retryBudgetFor(clientConfig);
  budget.deposit();
  const signal = options?.signal ?? new AbortController().signal;
  let previous: HttpExecuteAwaitResult<TOutput, TError> | undefined;
  for (let retried = 0; ; retried++) {
    const attempt = await attemptHttpGuarded(
      clientConfig,
      definition,
      input,
      options,
      policy,
      correlationId,
      retried,
    );
    // A retry that could not use any endpoint has nothing new to report; the attempt that failed is the outcome.
    if (previous !== undefined && attempt.unselected) return previous;
    previous = attempt.result;
    const facts = attempt.retry;
    if (facts === undefined || signal.aborted || isOffline()) {
      return attempt.result;
    }
    if (
      facts.retryAfterMs !== undefined &&
      facts.retryAfterMs > policy.maxRetryAfterMs
    ) {
      return attempt.result;
    }
    const step = await retryStep(policy, retried, signal, (number) => ({
      transport: "http",
      attempt: number,
      cause: attempt.result[0],
      retryable:
        facts.retryable &&
        facts.methods.every((sent) => isRetryMethod(policy, sent)),
      method: facts.method,
      endpoint: facts.endpoint,
      status: facts.status,
      headers: facts.headers,
      retryAfterMs: facts.retryAfterMs,
    }));
    if (step !== "retry") {
      return step === "stop" ? attempt.result : failed(step);
    }
    if (!budget.tryWithdraw()) return attempt.result;
    const delay = computeAttemptRetryDelay(
      policy,
      retried + 1,
      facts.retryAfterMs,
    );
    if (delay > 0) {
      try {
        await wait(delay, signal);
      } catch {
        return failed(resolveAbortedFault(signal));
      }
    }
  }
}

/**
 * One guarded attempt: the endpoint pick, the request, the interceptor chain, the decoded response, and the report to
 * the balancer. The balancer's `done` and the release of the caller's signal each happen exactly once, in a `finally`.
 */
async function attemptHttpGuarded<
  TInput extends AnyStruct | undefined,
  TOutput extends AnyStruct | undefined,
  TError extends AnyStruct | undefined,
>(
  clientConfig: ClientConfig,
  definition: HttpExecutionDefinition<TInput, TOutput, TError>,
  input: EndpointInput<TInput> | undefined,
  options: HttpExecuteOptions | undefined,
  policy: RetryPolicy | undefined,
  correlationId: string | undefined,
  retryAttempt: number,
): Promise<AttemptResult<TOutput, TError>> {
  const scope = preflight(definition.input, input, options?.signal);
  if (scope instanceof Error) {
    return { result: failed(scope), unselected: false, retry: undefined };
  }
  try {
    // Read a status class only when that side declared a struct, using that side's kind.
    // The other side is cancelled unread. A transport fault while reading a declared side still surfaces.
    const responseType = definition.output
      ? resolveInboundRepresentation(definition.output)
      : undefined;
    const errorResponseType = definition.error
      ? resolveInboundRepresentation(definition.error)
      : undefined;

    const picked = pickEndpoint(clientConfig.balancer, {
      endpoints: clientConfig.endpoints,
      meta: definition.meta,
    });
    if (picked[0] !== null) {
      return { result: failed(picked[0]), unselected: true, retry: undefined };
    }
    const attempt: Attempt = {
      scope,
      endpoint: picked[1],
      handle: clientConfig.http.handle,
      timeoutMs: policy?.attemptTimeoutMs,
      sends: [],
      methods: [],
      method: definition.method,
      faults: undefined,
      settled: false,
      replayable: true,
      timedOut: false,
      abortedWhileSending: false,
      unselected: false,
      info: NOT_ATTEMPTED,
    };

    try {
      const request = buildRequest(
        attempt,
        clientConfig,
        definition,
        options,
        responseType,
        errorResponseType,
        correlationId,
        retryAttempt,
      );
      const result: HttpExecuteAwaitResult<TOutput, TError> =
        request instanceof Error
          ? failed(request)
          : await runChain(attempt, clientConfig, definition, request);
      attempt.info = attemptReport(attempt, result[0]?.code);
      return {
        result,
        unselected: attempt.unselected,
        retry:
          policy === undefined
            ? undefined
            : retryFacts(attempt, result[0], policy),
      };
    } finally {
      for (const record of attempt.sends) {
        if (record.timer !== undefined) clearTimeout(record.timer);
        record.unlink?.();
      }
      attempt.endpoint.done(attempt.info);
    }
  } finally {
    scope.release();
  }
}

/** The request, or the fault that ends the attempt: a builder or URL failure, or a cancellation. */
function buildRequest(
  attempt: Attempt,
  clientConfig: ClientConfig,
  definition: HttpExecutionDefinition<
    AnyStruct | undefined,
    AnyStruct | undefined,
    AnyStruct | undefined
  >,
  options: HttpExecuteOptions | undefined,
  responseType: HttpResponseType | undefined,
  errorResponseType: HttpResponseType | undefined,
  correlationId: string | undefined,
  retryAttempt: number,
): HttpRequest | PreflightFault {
  const { scope } = attempt;
  let request: HttpRequest;
  try {
    const prepared = prepareHttpRequest(
      definition.method,
      definition.path,
      scope.input,
      definition.builder,
      {
        signal: scope.signal,
        baseEndpoint: attempt.endpoint.endpoint,
        defaultHeaders: clientConfig.headers,
        downloadProgress: options?.onDownloadProgress,
        inputGuides: scope.guides,
        pathTemplate: definition.pathTemplate,
        errorResponseType,
        meta: definition.meta,
        querySerializer: clientConfig.querySerializer,
        responseType,
        correlationId,
        retryAttempt,
        uploadProgress: options?.onUploadProgress,
        withCredentials: clientConfig.withCredentials,
        finalizeHeaders: clientConfig.finalizeHeaders,
      },
    );
    request = prepared.request;
    attempt.validatedUrl = prepared.url;
    attempt.validatedBase = request.baseEndpoint;
    attempt.validatedEndpoint = request.endpoint;
  } catch (error) {
    if (error instanceof RequestUrlError) attempt.unselected = true;
    return (
      resolveAbortFault(scope.signal) ??
      createPreflightFault("REQ_BUILD_FAILED", error)
    );
  }
  if (isReadableStreamBody(request.body)) {
    attempt.replayable = false;
  }
  return resolveAbortFault(scope.signal) ?? request;
}

/** Sends `request` through the interceptors, then decodes the response they settled with. */
async function runChain<
  TOutput extends AnyStruct | undefined,
  TError extends AnyStruct | undefined,
>(
  attempt: Attempt,
  clientConfig: ClientConfig,
  definition: { readonly output?: TOutput; readonly error?: TError },
  request: HttpRequest,
): Promise<HttpExecuteAwaitResult<TOutput, TError>> {
  const signal = attempt.scope.signal;
  const onAbort = () => {
    attempt.abortedWhileSending = isSending(attempt.sends);
    abortSends(attempt.sends, signal.reason);
  };
  let response: HttpResponse<unknown>;
  try {
    const interceptors = resolveHttpInterceptors(clientConfig.interceptors);
    // A signal that is already aborted fires nothing here; each send checks it when it starts.
    signal.addEventListener("abort", onAbort, { once: true });
    const chainPromise =
      interceptors.length === 0
        ? send(attempt, request)
        : makeChain(interceptors)(request, (next) => send(attempt, next));
    void chainPromise.catch(() => undefined);
    response = await awaitWithSignal(() => chainPromise, signal);
  } catch (error) {
    const cancelled = resolveAbortFault(signal);
    if (cancelled) {
      // Let every send settle, so that the balancer is told before the call ends.
      const pending = [];
      for (const record of attempt.sends) {
        if (record.pending) pending.push(record.pending);
      }
      await Promise.allSettled(pending);
      return failed(cancelled);
    }
    // An interceptor that rethrows what next() rejected with keeps that send's fault.
    return failed(attempt.faults?.get(error) ?? foreignFault(error));
  } finally {
    signal.removeEventListener("abort", onAbort);
    attempt.settled = true;
    if (hasSettleableSends(attempt.sends)) {
      abortSends(attempt.sends, new Error("HTTP interceptor chain settled"));
    }
  }

  // A caller abort during interceptor work is reported before this point.
  // The caller signal stays followed while a declared body is still being converted.
  return decodeResponse(definition, response, signal);
}

function isResponseFault(
  fault: AnyFault,
): fault is Exclude<AnyFault, PreflightFault> {
  switch (fault.code) {
    case "HTTP_STATUS":
    case "RES_DECODE_FAILED":
    case "RES_MEDIA_TYPE_INVALID":
    case "RES_STRUCT_MISMATCH":
      return true;
    default:
      return false;
  }
}

/**
 * What the retry policy sees of a failed attempt: a timeout, no response, or a response with a non-2xx status.
 * Anything else (cancellation, a build or hook failure, a body that failed to decode on a 2xx response, an attempt
 * whose body stream is spent) is never retried, and `undefined` here.
 */
function retryFacts(
  attempt: Pick<
    Attempt,
    "endpoint" | "info" | "method" | "methods" | "replayable" | "timedOut"
  >,
  fault: AnyFault | null,
  policy: RetryPolicy,
): RetryFacts | undefined {
  if (fault === null || !attempt.replayable) return undefined;
  const { info } = attempt;
  let retryable: boolean;
  let status: number | undefined;
  let headers: Headers | undefined;
  let retryAfterMs: number | undefined;
  if (attempt.timedOut && fault.code === "NET_TIMEOUT") {
    retryable = true;
  } else if (
    info.code === "NET_UNREACHABLE" &&
    fault.code === "NET_UNREACHABLE"
  ) {
    retryable = true;
  } else if (
    info.status !== undefined &&
    (info.status < 200 || info.status >= 300) &&
    isResponseFault(fault)
  ) {
    status = info.status;
    retryable = policy.statusCodes.includes(info.status);
    headers = fault.response.headers;
    retryAfterMs = readRetryAfterDelayMs(policy, info.status, headers);
  } else {
    return undefined;
  }
  return {
    retryable,
    methods: attempt.methods,
    status,
    headers,
    retryAfterMs,
    method: attempt.method,
    endpoint: attempt.endpoint.endpoint,
  };
}
