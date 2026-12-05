import type { DoneInfo } from "../balancer/balancer";
import { networkCauseCode } from "../error/cause";

/** Maps a response status to a neutral attempt outcome. */
export function statusOutcome(
  status: number,
): "NET_UNAVAILABLE" | "NET_SERVER_ERROR" | undefined {
  switch (status) {
    case 502:
    case 503:
    case 504:
      return "NET_UNAVAILABLE";
    default:
      return status >= 500 ? "NET_SERVER_ERROR" : undefined;
  }
}

/** Maps a network or cancellation cause to what the balancer is told about the attempt. */
export function networkDoneInfo(cause: unknown): DoneInfo {
  switch (networkCauseCode(cause)) {
    case "NET_TIMEOUT":
      return { attempted: true, code: "NET_TIMEOUT" };
    case "NET_ABORTED":
      return { attempted: false };
    default:
      return { attempted: true, code: "NET_UNREACHABLE" };
  }
}
