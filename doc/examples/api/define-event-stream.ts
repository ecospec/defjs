// #region example
import { defineEventStream, struct } from "@ecospec/defjs";

const deployEvents = defineEventStream({
  path: "/deployments/events",
  events: { line: struct.object({ text: struct.string() }) },
});
// #endregion
