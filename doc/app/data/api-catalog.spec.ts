import { expect, test, vi } from "vitest";
import { apiEntries, filterApiEntries } from "./api-catalog";
import type { ApiEntry } from "./api-catalog";
const entries: ApiEntry[] = [
  {
    package: "@ecospec/defjs",
    name: "createClient",
    kind: "function",
    slug: "core/create-client",
    description: "Creates.",
  },
  {
    package: "@ecospec/defjs-react",
    name: "createClient",
    kind: "function",
    slug: "react/create-client",
    description: "Creates.",
  },
  {
    package: "@ecospec/defjs",
    name: "ClientOption",
    kind: "type",
    slug: "core/client-option",
    description: "Creates.",
  },
];
test("API search ignores case and combines package and category filters", () => {
  expect(
    filterApiEntries(entries, "CREATE", "@ecospec/defjs", "function").map(
      (entry) => entry.slug,
    ),
  ).toEqual(["core/create-client"]);
  expect(filterApiEntries(entries, "", "", "function")).toHaveLength(2);
  expect(filterApiEntries(entries, "missing", "", "")).toEqual([]);
});
test("API search matches ASCII identifiers independently of Turkish locale folding", () => {
  const localeLowerCase = Reflect.get(String.prototype, "toLocaleLowerCase");
  const turkishFold = vi
    .spyOn(String.prototype, "toLocaleLowerCase")
    .mockImplementation(function (this: string) {
      return Reflect.apply(localeLowerCase, this, ["tr-TR"]);
    });
  try {
    expect("I".toLocaleLowerCase()).toBe("ı");
    expect(
      filterApiEntries(
        apiEntries,
        "interceptor",
        "@ecospec/defjs",
        "function",
      ).map((entry) => entry.name),
    ).toContain("createHttpInterceptor");
    expect(
      filterApiEntries(
        entries,
        "CREATECLIENT",
        "@ecospec/defjs",
        "function",
      ).map((entry) => entry.slug),
    ).toEqual(["core/create-client"]);
    expect(
      filterApiEntries(entries, "I", "@ecospec/defjs", "function").map(
        (entry) => entry.slug,
      ),
    ).toEqual(["core/create-client"]);
    expect(
      filterApiEntries(entries, "ı", "@ecospec/defjs", "function"),
    ).toEqual([]);
  } finally {
    turkishFold.mockRestore();
  }
});
