// #region example
import {
  createClient,
  defineRequest,
  withEndpoint,
  withHTTPHandle,
} from "@ecospec/defjs";
import { withOpenTelemetryServer } from "@ecospec/defjs-otel-server";
import {
  ConsoleLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from "@opentelemetry/sdk-logs";

const provider = new LoggerProvider({
  processors: [
    new SimpleLogRecordProcessor({ exporter: new ConsoleLogRecordExporter() }),
  ],
});

async function main() {
  try {
    const client = createClient(
      withEndpoint("https://api.example.test"),
      withHTTPHandle(() => {
        throw new Error("Demonstration transport failure");
      }),
      withOpenTelemetryServer({
        logger: provider.getLogger("@ecospec/defjs-otel-server"),
      }),
    );
    const readOrders = defineRequest({
      method: "GET",
      path: "/orders",
      meta: { operation: "orders.read" },
    });
    const [err] = await readOrders(client);
    // The plugin has already logged the failure once, with err.code as error.type.
    if (err) return;
  } finally {
    await provider.shutdown();
  }
}

void main();
// #endregion
