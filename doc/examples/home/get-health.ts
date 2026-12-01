// #region example
import { defineRequest, struct } from "@ecospec/defjs";

export const getHealth = defineRequest({
  method: "GET",
  path: "/health",
  output: struct.object({ ok: struct.boolean() }),
});

// #endregion
