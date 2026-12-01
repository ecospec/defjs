// #region example
import { createClient, withEndpoint } from "@ecospec/defjs";
import { withOpenTelemetryServer } from "@ecospec/defjs-otel-server";
import { trace } from "@opentelemetry/api";
import { logs } from "@opentelemetry/api-logs";

const tracer = trace.getTracer("orders-service");
const logger = logs.getLogger("@ecospec/defjs-otel-server");
const client = createClient(
  withEndpoint("https://api.example.com"),
  withOpenTelemetryServer({ tracer, logger }),
);
// #endregion
