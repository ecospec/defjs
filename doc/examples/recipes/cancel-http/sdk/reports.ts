// #region example
import { defineRequest } from "@ecospec/defjs";

export const getReport = defineRequest({
  method: "GET",
  path: "/report",
});
// #endregion
