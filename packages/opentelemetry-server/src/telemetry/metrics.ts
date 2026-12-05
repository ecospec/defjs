import type { Histogram, Meter, UpDownCounter } from "@opentelemetry/api";

const DURATION_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10,
];

/** The instrument every operation call records, whatever its transport. */
export interface OperationClientMetrics {
  operationDuration: Histogram;
}

export interface HttpClientMetrics {
  requestDuration: Histogram;
}

/** The instruments SSE and WebSocket share; `active` counts the open connections. */
export interface ConnectionClientMetrics {
  connectDuration: Histogram;
  connectionDuration: Histogram;
  active: UpDownCounter;
}

function durationHistogram(
  meter: Meter,
  name: string,
  description: string,
): Histogram {
  return meter.createHistogram(name, {
    description,
    unit: "s",
    advice: { explicitBucketBoundaries: [...DURATION_BUCKETS] },
  });
}

function createConnectionMetrics(
  meter: Meter,
  prefix: string,
  label: string,
  activeMetric: string,
  activeDescription: string,
  activeUnit: string,
): ConnectionClientMetrics {
  return {
    connectDuration: durationHistogram(
      meter,
      `${prefix}.connect.duration`,
      `Duration of ${label} connection attempts`,
    ),
    connectionDuration: durationHistogram(
      meter,
      `${prefix}.connection.duration`,
      `Duration of ${label} ${activeMetric === "active_streams" ? "stream " : ""}connections`,
    ),
    active: meter.createUpDownCounter(`${prefix}.${activeMetric}`, {
      description: activeDescription,
      unit: activeUnit,
    }),
  };
}

export function createOperationClientMetrics(
  meter: Meter,
): OperationClientMetrics {
  return {
    operationDuration: durationHistogram(
      meter,
      "defjs.client.operation.duration",
      "Duration of Defjs operation calls, from the call to its result",
    ),
  };
}

export function createHttpClientMetrics(meter: Meter): HttpClientMetrics {
  return {
    requestDuration: durationHistogram(
      meter,
      "http.client.request.duration",
      "Duration of HTTP client requests",
    ),
  };
}

export function createSSEClientMetrics(meter: Meter): ConnectionClientMetrics {
  return createConnectionMetrics(
    meter,
    "defjs.client.sse",
    "SSE",
    "active_streams",
    "Number of active SSE streams",
    "{stream}",
  );
}

export function createWebSocketClientMetrics(
  meter: Meter,
): ConnectionClientMetrics {
  return createConnectionMetrics(
    meter,
    "defjs.client.websocket",
    "WebSocket",
    "active_connections",
    "Number of active WebSocket connections",
    "{connection}",
  );
}

export function durationSeconds(
  startMs: number,
  endMs: number = performance.now(),
): number {
  return (endMs - startMs) / 1000;
}
