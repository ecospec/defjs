import type { PortHostOptions, PortRequestCheckContext } from "../types";

export type PolicyResult =
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly reason: string };

export interface RequestPolicy {
  readonly check: (
    transport: "http" | "websocket",
    rawUrl: string,
    method: string,
    headers: Headers,
  ) => PolicyResult | Promise<PolicyResult>;
}

function addAllowedOrigin(allowed: Set<string>, origin: string): void {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new RangeError(`Invalid allowedOrigins entry: "${origin}"`);
  }
  const { host, protocol } = parsed;
  if (
    protocol !== "http:" &&
    protocol !== "https:" &&
    protocol !== "ws:" &&
    protocol !== "wss:"
  ) {
    throw new RangeError(
      `Unsupported scheme in allowedOrigins entry: "${origin}"`,
    );
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new RangeError(
      `allowedOrigins entry must not contain credentials: "${origin}"`,
    );
  }
  allowed.add(`${protocol}//${host}`);
  if (protocol === "http:") {
    allowed.add(`ws://${host}`);
  } else if (protocol === "https:") {
    allowed.add(`wss://${host}`);
  }
}

function isTargetSchemeAllowed(
  transport: "http" | "websocket",
  protocol: string,
): boolean {
  return transport === "http"
    ? protocol === "http:" || protocol === "https:"
    : protocol === "ws:" || protocol === "wss:";
}

async function runAllowRequest(
  allowRequest: NonNullable<PortHostOptions["allowRequest"]>,
  context: PortRequestCheckContext,
): Promise<PolicyResult> {
  try {
    const allowed = await allowRequest(context);
    if (!allowed) {
      return { ok: false, reason: "Request denied by policy" };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      reason: message || "Request denied by policy",
    };
  }
  return { ok: true, url: context.url };
}

export function createRequestPolicy(options: PortHostOptions): RequestPolicy {
  const hasAllowedOrigins =
    options.allowedOrigins !== undefined && options.allowedOrigins.length > 0;
  const hasAllowRequest = options.allowRequest !== undefined;
  const allowAnyOrigin = options.allowAnyOrigin === true;

  if (!hasAllowedOrigins && !hasAllowRequest && !allowAnyOrigin) {
    throw new RangeError(
      "attachPortHost requires allowedOrigins, allowRequest, or allowAnyOrigin: true",
    );
  }

  let allowedSet: Set<string> | undefined;
  if (hasAllowedOrigins && options.allowedOrigins !== undefined) {
    allowedSet = new Set<string>();
    for (const origin of options.allowedOrigins) {
      addAllowedOrigin(allowedSet, origin);
    }
  }
  const { allowRequest } = options;

  return {
    check(
      transport,
      rawUrl,
      method,
      headers,
    ): PolicyResult | Promise<PolicyResult> {
      let target: URL;
      try {
        target = new URL(rawUrl);
      } catch {
        return { ok: false, reason: "Invalid target URL" };
      }

      if (target.username !== "" || target.password !== "") {
        return { ok: false, reason: "URLs with credentials are not allowed" };
      }

      if (!isTargetSchemeAllowed(transport, target.protocol)) {
        return {
          ok: false,
          reason: `Disallowed URL scheme "${target.protocol}" for ${transport}`,
        };
      }

      if (
        allowedSet !== undefined &&
        !allowedSet.has(`${target.protocol}//${target.host}`)
      ) {
        return {
          ok: false,
          reason: `Origin "${target.origin}" is not allowed`,
        };
      }

      if (allowRequest !== undefined) {
        return runAllowRequest(allowRequest, {
          transport,
          url: target,
          method,
          headers,
        });
      }

      return { ok: true, url: target };
    },
  };
}
