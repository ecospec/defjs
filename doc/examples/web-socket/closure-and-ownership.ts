// #region example
import type { WebSocketSession } from "@ecospec/defjs";

async function observeSession(
  session: WebSocketSession<unknown, never>,
): Promise<void> {
  await using ownedSession = session;
  console.log(ownedSession.state);
}
// #endregion
