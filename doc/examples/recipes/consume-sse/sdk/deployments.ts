// #region example
import { defineEventStream, struct } from "@ecospec/defjs";

export const deployEvents = defineEventStream({
  path: "/deployments/events",
  events: {
    line: struct.object({ text: struct.string() }),
  },
});
// #endregion
