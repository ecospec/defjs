/**
 * URLs already published in 11 locales. The regular rule would change them:
 * `ERR_ABORTED` / `ERR_TIMEOUT` are constants, `STRUCT` is a type,
 * `ClientProvider` is a function, and `withXSRF` keeps its root slug after
 * moving to `@ecospec/defjs/xsrf`.
 */
export const slugExceptions: Readonly<Record<string, string>> = {
  "@ecospec/defjs:ERR_ABORTED": "core/err-aborted-type",
  "@ecospec/defjs:ERR_TIMEOUT": "core/err-timeout-type",
  "@ecospec/defjs:STRUCT": "core/struct-symbol-type",
  "@ecospec/defjs/xsrf:withXSRF": "core/withxsrf",
  "@ecospec/defjs-react:ClientProvider": "react/clientprovider-type",
};

// These URL prefixes were published before the npm packages were renamed.
const packagePaths = new Map([
  ["@ecospec/defjs", "core"],
  ["@ecospec/defjs/concurrent", "core/concurrent"],
  ["@ecospec/defjs/port", "core/port"],
  ["@ecospec/defjs/port/webext", "core/port/webext"],
  ["@ecospec/defjs/xsrf", "core/xsrf"],
  ["@ecospec/defjs-cli", "cli"],
  ["@ecospec/defjs-react", "react"],
  ["@ecospec/defjs-vue", "vue"],
  ["@ecospec/defjs-otel-server", "opentelemetry-server"],
]);

/** `<package>/<lowercase name>` with `.` and `_` replaced by `-`, plus `-type` for types. */
export function regularSlug(pkg: string, name: string, kind: string): string {
  const short = packagePaths.get(pkg) ?? pkg.replace(/^@ecospec\//, "");
  const base = `${short}/${name.toLowerCase().replaceAll(".", "-").replaceAll("_", "-")}`;
  return kind === "type" ? `${base}-type` : base;
}

export function apiSlug(pkg: string, name: string, kind: string): string {
  return slugExceptions[`${pkg}:${name}`] ?? regularSlug(pkg, name, kind);
}
