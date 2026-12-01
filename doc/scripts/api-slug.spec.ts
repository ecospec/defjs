import { expect, test } from "vitest";
import catalog from "../app/data/api-entries.json";
import { defined } from "./api-model";
import { apiSlug, regularSlug, slugExceptions } from "./api-slug";

test("the regular rule and the five historical exceptions reproduce every catalog slug", () => {
  expect(catalog).toHaveLength(252);
  expect(catalog.map((entry) => entry.name)).not.toContain("ClientState");
  for (const entry of catalog)
    expect(apiSlug(entry.package, entry.name, entry.kind)).toBe(entry.slug);
  expect(apiSlug("@ecospec/defjs-vue", "HTTP_CLIENT", "constant")).toBe(
    "vue/http-client",
  );
  expect(regularSlug("vue", "HTTP_CLIENT", "constant")).toBe("vue/http-client");
  for (const [identity, slug] of Object.entries(slugExceptions)) {
    const [pkg, name] = identity.split(":");
    const entry = defined(
      catalog.find((item) => item.package === pkg && item.name === name),
      identity,
    );
    expect(slug).toBe(entry.slug);
    expect(regularSlug(entry.package, entry.name, entry.kind)).not.toBe(
      entry.slug,
    );
  }
});

test("renamed packages keep the published API paths", () => {
  expect(regularSlug("@ecospec/defjs", "createClient", "function")).toBe(
    "core/createclient",
  );
  expect(
    regularSlug("@ecospec/defjs/concurrent", "concurrentMap", "function"),
  ).toBe("core/concurrent/concurrentmap");
  expect(
    regularSlug(
      "@ecospec/defjs-otel-server",
      "withOpenTelemetryServer",
      "function",
    ),
  ).toBe("opentelemetry-server/withopentelemetryserver");
});
