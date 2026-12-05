import { decodeBigIntValue, decodeDateValue } from "./constructors";
import {
  MAX_DEPTH,
  MAX_DEPTH_EXPECTED,
  type ArrayDefinition,
  type CompiledParser,
  type ObjectDefinition,
  type ResolvedStructField,
} from "./definition";
import { expectedType } from "./errors";
import { reject, type ParseNodeFn, type ParseState } from "./parse_state";
import { isPlainObject, nullObject, useCreateNull } from "./plain_object";
import { resolveStructFields } from "./shape";
import { DEFINITION, FAILED, STRUCT } from "./symbols";
import type { StructIssue } from "./types";

export type CompileMode = "logical" | "tagged" | "wire";

type CacheKey = "compiledLogical" | "compiledTagged" | "compiledWire";
type CacheHolder = { [K in CacheKey]?: CompiledParser | null };

const HAS_OWN = Object.hasOwn;
const CREATE = Object.create;
const SAFE_IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const INLINE_BUDGET = 24;
const TYPE_CODE_REQ = 'v===void 0?"missing_key":"invalid_type"';
const PARAMS = [
  "P",
  "N",
  "C",
  "H",
  "R",
  "K",
  "D",
  "B",
  "G",
  "F",
  "M",
  "E",
  "T",
] as const;
const CACHE_KEY: Record<CompileMode, CacheKey> = {
  logical: "compiledLogical",
  tagged: "compiledTagged",
  wire: "compiledWire",
};

let jitSupport: boolean | undefined;

export function supportsJit(): boolean {
  if (jitSupport !== undefined) return jitSupport;
  try {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- PERF: probe whether dynamic code generation is permitted by CSP; falls back to interpreter when disallowed
    void new globalThis.Function("");
    jitSupport = true;
  } catch {
    jitSupport = false;
  }
  return jitSupport;
}

export function __resetJitSupportForTests(): void {
  jitSupport = undefined;
}

function primCheck(kind: "boolean" | "number" | "string"): string {
  return kind === "string"
    ? 'typeof v!=="string"'
    : kind === "number"
      ? 'typeof v!=="number"||v!==v'
      : 'typeof v!=="boolean"';
}

function prop(obj: string, key: string): string {
  return SAFE_IDENT.test(key) && key !== "__proto__"
    ? `${obj}.${key}`
    : `${obj}[${JSON.stringify(key)}]`;
}

function rk(
  state: ParseState,
  segment: string | number,
  code: StructIssue["code"],
  expected: string,
  received: unknown,
): typeof FAILED {
  reject(state, true, code, expected, received);
  state.issue.path.push(segment);
  return FAILED;
}

function lazyPatchRef(refs: unknown[], compile: () => CompiledParser): string {
  const slot = refs.length;
  const runner: CompiledParser = (state, input, depth, struct) => {
    const compiled = compile();
    refs[slot] = compiled;
    return compiled(state, input, depth, struct);
  };
  refs.push(runner);
  return `r[${slot}]`;
}

function tryInlineFields(
  def: ObjectDefinition,
  visiting: Set<ObjectDefinition>,
  budget: number,
): readonly ResolvedStructField[] | undefined {
  if (visiting.has(def)) return undefined;
  let fields = def.cache.fields;
  if (fields === undefined) {
    for (const d of Object.values(def.cache.declaredDescriptors)) {
      if (typeof d.get === "function") return undefined;
    }
    try {
      fields = resolveStructFields(def);
    } catch {
      return undefined;
    }
  }
  return fields.length <= budget ? fields : undefined;
}

interface EmitCtx {
  readonly aliases: boolean;
  readonly alloc: string;
  readonly mode: CompileMode;
  readonly parseNode: ParseNodeFn;
  readonly refs: unknown[];
  readonly tagged: boolean;
  readonly visiting: Set<ObjectDefinition>;
  budget: number;
  id: number;
  ref(v: unknown): string;
}

function emitObjectBody(
  ctx: EmitCtx,
  fields: readonly ResolvedStructField[],
  inVar: string,
  outVar: string,
  depthExpr: string,
  failTail: string,
  tagExpr: string | undefined,
  out: string[],
): void {
  const ret = (expr: string): string =>
    failTail ? `{${expr};${failTail}return F}` : `return ${expr}`;
  const failF = (k: string, code: string, e: string, rec: string): string =>
    ret(`K(s,${k},${code},${e},${rec})`);
  const reqUndef = (k: string, e: string): string =>
    `if(v===void 0)${failF(k, '"missing_key"', e, "v")};`;
  const reqNull = (k: string, e: string): string =>
    `if(v===null)${failF(k, '"invalid_type"', e, "null")};`;

  out.push(
    `if(!P(${inVar}))${ret(`R(s,!0,"invalid_type","object",${inVar})`)};if(${depthExpr}>=M)${ret(`R(s,!0,"invalid_type",E,${inVar})`)};`,
  );

  const allReq = fields.every((f) => !f.struct[DEFINITION].flags.optional);
  const assigns: [string, string][] = [];
  if (!allReq) out.push(`const ${outVar}=${ctx.alloc};`);

  for (const field of fields) {
    const inKey = ctx.aliases ? field.wireKey : field.key;
    const inKeyLit = JSON.stringify(inKey);
    const k = JSON.stringify(field.key);
    const def = field.struct[DEFINITION];
    const { optional, nullable } = def.flags;
    const e = JSON.stringify(expectedType(def));
    const lv = allReq ? `f${ctx.id++}` : "";
    const w = (val: string): string =>
      allReq ? `${lv}=${val};` : `${prop(outVar, field.key)}=${val};`;
    if (allReq) {
      assigns.push([field.key, lv]);
      out.push(`let ${lv};`);
    }

    const emitValue = (req: boolean): void => {
      const tc = req ? TYPE_CODE_REQ : '"invalid_type"';
      const nc = (wc: string): string =>
        req
          ? `v===void 0?"missing_key":v===null?"invalid_type":"${wc}"`
          : `"${wc}"`;

      switch (def.kind) {
        case "any":
        case "unknown":
          if (req) out.push(reqUndef(k, e), reqNull(k, e));
          out.push(w("v"));
          break;
        case "string":
        case "number":
        case "boolean":
        case "date":
        case "bigint":
        case "blob":
        case "file":
        case "arrayBuffer":
          if (def.decode !== undefined) {
            const bi =
              def.decode === decodeDateValue ||
              def.decode === decodeBigIntValue;
            if (req && !bi) out.push(reqUndef(k, e), reqNull(k, e));
            const fn =
              def.decode === decodeDateValue
                ? "D"
                : def.decode === decodeBigIntValue
                  ? "B"
                  : ctx.ref(def.decode);
            out.push(
              `t=${fn}(v,F);if(t===F)${failF(k, bi ? tc : '"invalid_type"', e, "v")};${w("t")}`,
            );
          } else {
            const c =
              def.kind === "string" ||
              def.kind === "number" ||
              def.kind === "boolean"
                ? primCheck(def.kind)
                : `!${ctx.ref(def.is)}(v)`;
            out.push(`if(${c})${failF(k, tc, e, "v")};${w("v")}`);
          }
          break;
        case "null":
          out.push(`if(v!==null)${failF(k, tc, '"null"', "v")};${w("null")}`);
          break;
        case "literal": {
          const val = def.value;
          const c =
            typeof val === "number" && (val === 0 || Number.isNaN(val))
              ? `!Object.is(v,${ctx.ref(val)})`
              : `v!==${JSON.stringify(val)}`;
          out.push(
            `if(${c})${failF(k, nc("invalid_literal"), e, "v")};${w("v")}`,
          );
          break;
        }
        case "enum": {
          const c =
            def.values.length <= 4 &&
            def.values.every((x) => typeof x === "string")
              ? def.values.map((x) => `v!==${JSON.stringify(x)}`).join("&&")
              : `!${ctx.ref((def.valueSet ??= new Set(def.values)))}.has(v)`;
          out.push(`if(${c})${failF(k, nc("invalid_enum"), e, "v")};${w("v")}`);
          break;
        }
        case "object": {
          if (req) out.push(reqUndef(k, e));
          const sub = tryInlineFields(def, ctx.visiting, ctx.budget);
          if (sub !== undefined) {
            ctx.budget -= sub.length;
            ctx.visiting.add(def);
            const ci = `x${ctx.id++}`;
            const co = `o${ctx.id++}`;
            out.push(`const ${ci}=v;`);
            emitObjectBody(
              ctx,
              sub,
              ci,
              co,
              `${depthExpr}+1`,
              `s.issue.path.push(${k});${failTail}`,
              ctx.tagged ? ctx.ref(field.struct) : undefined,
              out,
            );
            ctx.visiting.delete(def);
            out.push(w(co));
          } else {
            const ref = lazyPatchRef(ctx.refs, () =>
              compileObjectTrusted(def, ctx.mode, ctx.parseNode),
            );
            out.push(
              `t=${ref}(s,v,${depthExpr}+1${ctx.tagged ? `,${ctx.ref(field.struct)}` : ""});if(t===F){s.issue.path.push(${k});${failTail}return F}${w("t")}`,
            );
          }
          break;
        }
        case "array": {
          if (req) out.push(reqUndef(k, e), reqNull(k, e));
          const ref = lazyPatchRef(ctx.refs, () =>
            compileArrayTrusted(def, ctx.mode, ctx.parseNode),
          );
          out.push(
            `t=${ref}(s,v,${depthExpr}+1);if(t===F){s.issue.path.push(${k});${failTail}return F}${w("t")}`,
          );
          break;
        }
        default:
          out.push(
            `t=G(s,${ctx.ref(field.struct)},v,"field",!0,${depthExpr}+1);if(t===F){s.issue.path.push(${k});${failTail}return F}${w("t")}`,
          );
      }
    };

    if (!optional && !nullable) {
      out.push(
        `if(!H(${inVar},${inKeyLit}))${failF(k, '"missing_key"', e, "void 0")};v=${prop(inVar, inKey)};`,
      );
      emitValue(true);
    } else {
      out.push(`if(H(${inVar},${inKeyLit})){v=${prop(inVar, inKey)};`);
      out.push(optional ? "if(v!==void 0){" : reqUndef(k, e));
      if (nullable) {
        out.push(`if(v===null){${w("null")}}else{`);
      } else if (def.kind !== "or" && def.kind !== "intersection") {
        out.push(reqNull(k, e));
      }
      emitValue(false);
      if (nullable) out.push("}");
      if (optional) out.push("}");
      out.push("}");
      if (!optional)
        out.push(`else ${failF(k, '"missing_key"', e, "void 0")};`);
    }
  }

  if (allReq) {
    out.push(`const ${outVar}=${ctx.alloc};`);
    for (const [key, lv] of assigns) out.push(`${prop(outVar, key)}=${lv};`);
  }
  if (tagExpr !== undefined) {
    out.push(
      `if(s.context.owned)s.context.owned.add(${outVar});${outVar}[T]=${tagExpr};`,
    );
  }
}

function newEmitCtx(
  mode: CompileMode,
  parseNode: ParseNodeFn,
  visiting: Set<ObjectDefinition>,
): EmitCtx {
  const refs: unknown[] = [];
  return {
    aliases: mode === "wire",
    alloc: useCreateNull() ? "C(null)" : "N()",
    budget: INLINE_BUDGET,
    id: 0,
    mode,
    parseNode,
    refs,
    tagged: mode === "tagged",
    visiting,
    ref(v: unknown): string {
      const i = refs.length;
      refs.push(v);
      return `r[${i}]`;
    },
  };
}

function compile(ctx: EmitCtx, body: string): CompiledParser {
  const names: string[] = [...PARAMS];
  const deps: unknown[] = [
    isPlainObject,
    nullObject,
    CREATE,
    HAS_OWN,
    reject,
    rk,
    decodeDateValue,
    decodeBigIntValue,
    ctx.parseNode,
    FAILED,
    MAX_DEPTH,
    MAX_DEPTH_EXPECTED,
    STRUCT,
  ];
  if (ctx.refs.length > 0) {
    names.push("r");
    deps.push(ctx.refs);
  }
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/consistent-type-assertions -- PERF: compiled object/array parsers eliminate per-field switch/dispatch/path overhead (~4-10x faster); callers guard with supportsJit() and fall back when eval is blocked
  const factory = new globalThis.Function(...names, body) as (
    ...args: readonly unknown[]
  ) => CompiledParser;
  return factory(...deps);
}

function buildObjectParser(
  definition: ObjectDefinition,
  fields: readonly ResolvedStructField[],
  mode: CompileMode,
  parseNode: ParseNodeFn,
): CompiledParser {
  const ctx = newEmitCtx(mode, parseNode, new Set([definition]));
  const out = [`return(s,x,d${ctx.tagged ? ",st" : ""})=>{let v,t;`];
  emitObjectBody(
    ctx,
    fields,
    "x",
    "o",
    "d",
    "",
    ctx.tagged ? "st" : undefined,
    out,
  );
  out.push("return o}");
  return compile(ctx, out.join(""));
}

function buildArrayParser(
  definition: ArrayDefinition,
  mode: CompileMode,
  parseNode: ParseNodeFn,
): CompiledParser {
  const item = definition.item;
  const d = item[DEFINITION];
  const ctx = newEmitCtx(mode, parseNode, new Set());
  let loop: string;

  if (
    !d.flags.optional &&
    !d.flags.nullable &&
    (d.kind === "string" || d.kind === "number" || d.kind === "boolean") &&
    d.decode === undefined
  ) {
    loop = `v=x[i];if(${primCheck(d.kind)})return K(s,i,"invalid_type","${d.kind}",v);t=v;`;
  } else if (!d.flags.optional && !d.flags.nullable && d.kind === "object") {
    const sub = tryInlineFields(d, ctx.visiting, ctx.budget);
    if (sub !== undefined) {
      ctx.visiting.add(d);
      const out = ["const it=x[i];"];
      emitObjectBody(
        ctx,
        sub,
        "it",
        "io",
        "d+1",
        "s.issue.path.push(i);",
        ctx.tagged ? ctx.ref(item) : undefined,
        out,
      );
      out.push("t=io;");
      loop = out.join("");
    } else {
      const ref = lazyPatchRef(ctx.refs, () =>
        compileObjectTrusted(d, mode, parseNode),
      );
      loop = `v=x[i];if(v===void 0||v===null)return K(s,i,"invalid_type","object",v);t=${ref}(s,v,d+1${ctx.tagged ? `,${ctx.ref(item)}` : ""});if(t===F){s.issue.path.push(i);return F}`;
    }
  } else if (!d.flags.optional && !d.flags.nullable && d.kind === "array") {
    const ref = lazyPatchRef(ctx.refs, () =>
      compileArrayTrusted(d, mode, parseNode),
    );
    loop = `v=x[i];if(v===void 0||v===null)return K(s,i,"invalid_type",${JSON.stringify(expectedType(d))},v);t=${ref}(s,v,d+1);if(t===F){s.issue.path.push(i);return F}`;
  } else {
    loop = `t=G(s,${ctx.ref(item)},x[i],"value",!0,d+1);if(t===F){s.issue.path.push(i);return F}`;
  }

  return compile(
    ctx,
    `return(s,x,d)=>{if(!Array.isArray(x))return R(s,!0,"invalid_type","array",x);if(d>=M)return R(s,!0,"invalid_type",E,x);const l=x.length;if(l===0)return[];let o,v,t;for(let i=0;i<l;i++){${loop}if(i===0)o=new Array(l);o[i]=t}return o}`,
  );
}

function compileTrusted(
  holder: CacheHolder,
  mode: CompileMode,
  build: () => CompiledParser,
): CompiledParser {
  const key = CACHE_KEY[mode];
  return (holder[key] ??= build());
}

function getCompiled(
  holder: CacheHolder,
  mode: CompileMode,
  build: () => CompiledParser,
): CompiledParser | undefined {
  const key = CACHE_KEY[mode];
  const cached = holder[key];
  if (cached !== undefined) return cached ?? undefined;
  if (!supportsJit()) {
    holder[key] = null;
    return undefined;
  }
  return compileTrusted(holder, mode, build);
}

function compileObjectTrusted(
  definition: ObjectDefinition,
  mode: CompileMode,
  parseNode: ParseNodeFn,
): CompiledParser {
  return compileTrusted(definition.cache, mode, () =>
    buildObjectParser(
      definition,
      resolveStructFields(definition),
      mode,
      parseNode,
    ),
  );
}

function compileArrayTrusted(
  definition: ArrayDefinition,
  mode: CompileMode,
  parseNode: ParseNodeFn,
): CompiledParser {
  return compileTrusted(definition, mode, () =>
    buildArrayParser(definition, mode, parseNode),
  );
}

export function getCompiledObjectParser(
  definition: ObjectDefinition,
  mode: CompileMode,
  parseNode: ParseNodeFn,
): CompiledParser | undefined {
  return getCompiled(definition.cache, mode, () =>
    buildObjectParser(
      definition,
      resolveStructFields(definition),
      mode,
      parseNode,
    ),
  );
}

export function getCompiledArrayParser(
  definition: ArrayDefinition,
  mode: CompileMode,
  parseNode: ParseNodeFn,
): CompiledParser | undefined {
  return getCompiled(definition, mode, () =>
    buildArrayParser(definition, mode, parseNode),
  );
}
