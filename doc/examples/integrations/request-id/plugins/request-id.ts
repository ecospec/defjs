// #region example
import type { ClientOption } from "@ecospec/defjs";
import { createHttpInterceptor, withInterceptors } from "@ecospec/defjs";

export function withRequestIdHeader(headerName = "x-request-id"): ClientOption {
  const interceptor = createHttpInterceptor(async (request, next) => {
    const headers = new Headers(request.headers);
    if (!headers.has(headerName)) {
      headers.set(headerName, crypto.randomUUID());
    }
    return next({ ...request, headers });
  });

  return withInterceptors(interceptor);
}
// #endregion
