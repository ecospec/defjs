import type { HttpResponse } from "@ecospec/defjs";
import { createHttpInterceptor } from "@ecospec/defjs";
import type { Attributes } from "@opentelemetry/api";
import { context } from "@opentelemetry/api";
import { carrierSetter } from "../propagation/carrier";
import type { HttpClientMetrics } from "../telemetry/metrics";
import { durationSeconds } from "../telemetry/metrics";
import {
  getErrorType,
  getHttpResponseErrorType,
  isCallerCancellation,
  runSpanHook,
  endSpanAborted,
  endSpanWithError,
  endSpanWithResponse,
} from "../telemetry/trace";
import { resolveHttpUrl } from "../telemetry/url";
import type { ClientCall, ClientCallOptions } from "./call";
import { startClientCall } from "./call";

export type HttpInterceptorOptions = ClientCallOptions<
  HttpResponse<unknown>,
  HttpClientMetrics
>;

function responseMetricAttributes(
  call: ClientCall,
  status: number,
): Attributes {
  const attributes: Attributes = {
    ...call.attributes,
    "http.request.method": call.method,
  };
  // Status 0 is a synthetic interceptor response and carries nothing to report.
  if (status !== 0) attributes["http.response.status_code"] = status;
  const errorType = getHttpResponseErrorType(status);
  if (errorType) attributes["error.type"] = errorType;
  return attributes;
}

export function createOpenTelemetryHttpInterceptor(
  options: HttpInterceptorOptions,
): ReturnType<typeof createHttpInterceptor> {
  const {
    propagator,
    metrics,
    responseHook,
    includeErrorDiagnostics = false,
  } = options;

  return createHttpInterceptor(async (req, next) => {
    const call = startClientCall(options, req, resolveHttpUrl, req.method);
    const { span } = call;
    const headers = new Headers(req.headers);
    propagator.inject(call.context, headers, carrierSetter);

    const startTime = metrics ? performance.now() : 0;

    let response: HttpResponse<unknown>;
    try {
      const outgoing = { ...req, headers };
      // With a client span, the rest of the chain runs with it active.
      response = await (span
        ? context.with(call.context, next, undefined, outgoing)
        : next(outgoing));
    } catch (error) {
      const cancelled = isCallerCancellation(req.signal, error);
      // Caller cancellation is not a failure: no error status, no `error.type`.
      if (span) {
        if (cancelled) endSpanAborted(span, "http");
        else endSpanWithError(span, error, includeErrorDiagnostics);
      }
      if (metrics) {
        const attributes: Attributes = {
          ...call.attributes,
          "http.request.method": call.method,
        };
        if (!cancelled) attributes["error.type"] = getErrorType(error);
        metrics.requestDuration.record(durationSeconds(startTime), attributes);
      }

      throw error;
    }

    if (span) {
      if (responseHook) {
        runSpanHook(
          span,
          "responseHook",
          () => responseHook(span, response, req),
          includeErrorDiagnostics,
        );
      }
      endSpanWithResponse(span, response.status);
    }

    if (metrics) {
      metrics.requestDuration.record(
        durationSeconds(startTime),
        responseMetricAttributes(call, response.status),
      );
    }

    return response;
  });
}
