// #region example
import { createClient, withEndpoint } from "@ecospec/defjs";
import { attachPortHost, withPortTransport } from "@ecospec/defjs/port";
import { fromWebExtPort, type WebExtPort } from "@ecospec/defjs/port/webext";

const channel = new MessageChannel();
using host = attachPortHost(channel.port1, {
  allowedOrigins: ["https://api.example.com"],
});

const client = createClient(
  withEndpoint("https://api.example.com"),
  withPortTransport(channel.port2),
);

export function bridgeExtensionPort(connectPort: () => WebExtPort) {
  return createClient(
    withEndpoint("https://api.example.com"),
    withPortTransport(fromWebExtPort(connectPort)),
  );
}
// #endregion
