// #region example
import { createClient, withEndpoint } from "@ecospec/defjs";
import { withOpenTelemetryServer } from "@ecospec/defjs-otel-server";
import { trace } from "@opentelemetry/api";

const tracer = trace.getTracer("orders-service");
const client = createClient(
  withEndpoint("https://api.example.com"),
  withOpenTelemetryServer({
    tracer,
    webSocket: { queryPropagation: true },
  }),
);
// #endregion
