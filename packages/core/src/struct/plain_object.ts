// V8 puts `Object.create(null)` objects in dictionary mode (slower writes & reads), so `{}` +
// `Object.setPrototypeOf(v, null)` keeps fast properties there. JSC (Bun) takes the opposite path:
// `Object.setPrototypeOf` triggers a slow structure transition (~3.9x slower than `Object.create(null)`),
// while `Object.create(null)` keeps fast writes and reads.
let preferCreateNull: boolean = "Bun" in globalThis;

export function useCreateNull(): boolean {
  return preferCreateNull;
}

export function __setPreferCreateNullForTests(value: boolean): void {
  preferCreateNull = value;
}

/**
 * A null-prototype object for a node whose keys come from a struct.
 * With no prototype, a `__proto__` key is an ordinary own data property.
 * Records keep `Object.create(null)`: arbitrary keys are what dictionary mode is for.
 */
export function nullObject<T = unknown>(): { [key: string]: T } {
  if (preferCreateNull) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- PERF: Object.create(null) is typed `any`, and on JSC/Bun it is 3.9x faster than `{}` + `Object.setPrototypeOf(v, null)` (6.67 ns vs 26.08 ns for 6 fields) with identical 0.09 ns reads.
    const created: { [key: string]: T } = Object.create(null);
    return created;
  }
  const value: { [key: string]: T } = {};
  Object.setPrototypeOf(value, null);
  return value;
}

export function isPlainObject(
  value: unknown,
): value is { [key: string]: unknown } {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
