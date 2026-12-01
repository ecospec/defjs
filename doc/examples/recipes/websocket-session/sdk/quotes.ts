// #region example
import { defineWebSocket, struct } from "@ecospec/defjs";

export const quotes = defineWebSocket({
  path: "/quotes",
  incoming: struct.object({
    type: struct.literal("tick"),
    symbol: struct.string(),
    price: struct.number(),
  }),
  outgoing: struct.object({
    type: struct.literal("subscribe"),
    symbol: struct.string(),
  }),
});
// #endregion
