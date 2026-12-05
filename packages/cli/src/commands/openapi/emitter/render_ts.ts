import { type GeneratedFile, headerForMode } from "../../../codegen/fs_sync.ts";
import { createUniqueNamer } from "../../../codegen/naming.ts";
import {
  arrExpr,
  arrayType,
  arrowFn,
  binaryExpr,
  block,
  callExpr,
  condExpr,
  constDecl,
  emptyExport,
  exportAll,
  exportTypeAlias,
  exprStmt,
  getterProp,
  id,
  ifStmt,
  importNamed,
  indexSigType,
  intersectionType,
  kwType,
  literalExpr,
  literalType,
  newExpr,
  objExpr,
  printPlannedAstFiles,
  propAccess,
  propAssign,
  propSig,
  retStmt,
  shorthandProp,
  str,
  tupleType,
  typeLit,
  typeQuery,
  typeRef,
  unionType,
  type AstExpression,
  type AstObjectMember,
  type AstStatement,
  type AstTypeNode,
  type PlannedAstFile,
} from "../../../codegen/ts_ast.ts";
import { collectOperationRefIds } from "../ir/operation.ts";
import { requireSchemaDecl, RESERVED_SCHEMA_NAMES } from "../ir/schema.ts";
import type {
  BuilderPlanIr,
  HeaderParamPlanIr,
  LoweredBundle,
  ObjectFieldIr,
  OperationIr,
  PathParamPlanIr,
  QueryFieldPlanIr,
  SchemaDeclIr,
  SchemaNode,
} from "../ir/types.ts";
import type { OpenApiGenerationMode, OpenApiOutputFormat } from "../types.ts";
import {
  collectBundleUtilHelpers,
  type OpenApiUtilHelperId,
  PATH_STYLE_HELPER,
  QUERY_STYLE_HELPER,
  renderOpenApiUtilCode,
} from "./util_helpers.ts";

export interface BundleEmitOptions {
  readonly mode: OpenApiGenerationMode;
  readonly format: OpenApiOutputFormat;
  readonly coreImport: string;
}

export interface BundleLayout {
  readonly declById: ReadonlyMap<string, SchemaDeclIr>;
  readonly schemaEntries: readonly (readonly [
    string,
    readonly SchemaDeclIr[],
  ])[];
  readonly schemaKeys: readonly string[];
  readonly groupEntries: readonly (readonly [string, readonly OperationIr[]])[];
  readonly groupKeys: readonly string[];
  readonly bundleUtilHelpers: ReadonlySet<OpenApiUtilHelperId>;
}

function extForFormat(format: OpenApiOutputFormat): string {
  switch (format) {
    case "tsx":
      return ".tsx";
    case "js":
      return ".js";
    case "mjs":
      return ".mjs";
    default:
      return ".ts";
  }
}

export function dtsExtForFormat(
  format: OpenApiOutputFormat,
): ".d.ts" | ".d.mts" | undefined {
  switch (format) {
    case "js":
      return ".d.ts";
    case "mjs":
      return ".d.mts";
    default:
      return undefined;
  }
}

export function importExtForFormat(format: OpenApiOutputFormat): string {
  switch (format) {
    case "js":
      return ".js";
    case "mjs":
      return ".mjs";
    default:
      return "";
  }
}

function isTypeScriptFormat(format: OpenApiOutputFormat): boolean {
  return format === "ts" || format === "tsx";
}

export function declDocLines(item: {
  readonly description?: string;
  readonly constraints: readonly string[];
}): string[] {
  const lines: string[] = [];
  if (item.description !== undefined) {
    lines.push(item.description);
  }
  if (item.constraints.length > 0) {
    lines.push(`@remarks OpenAPI constraints: ${item.constraints.join(", ")}`);
  }
  return lines;
}

export function opDocLines(op: OperationIr): string[] {
  const lines: string[] = [];
  if (op.description !== undefined) {
    lines.push(op.description);
  }
  if (op.kind === "http" && op.mixed2xxNote !== undefined) {
    lines.push(`@remarks ${op.mixed2xxNote}`);
  }
  return lines;
}

export function addToSetBucket(
  map: Map<string, Set<string>>,
  key: string,
  value: string,
): Set<string> {
  let bucket = map.get(key);
  if (!bucket) {
    bucket = new Set<string>();
    map.set(key, bucket);
  }
  bucket.add(value);
  return bucket;
}

export function pushGroupedImports(
  imports: AstStatement[],
  buckets: ReadonlyMap<string, ReadonlySet<string>>,
  specifier: (fileKey: string) => string,
  isTypeOnly: boolean,
  sortByFile: boolean,
): void {
  const entries = sortByFile
    ? [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b))
    : buckets.entries();
  for (const [fileKey, names] of entries) {
    imports.push(
      importNamed([...names].sort(), specifier(fileKey), isTypeOnly),
    );
  }
}

function groupAndSort<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): [string, T[]][] {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(item);
  }
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export function prepareBundleLayout(bundle: LoweredBundle): BundleLayout {
  const declById = new Map<string, SchemaDeclIr>();
  for (const decl of bundle.schemas) {
    declById.set(decl.id, decl);
  }
  const schemaEntries = groupAndSort(bundle.schemas, (decl) => decl.fileKey);
  const groupEntries = groupAndSort(bundle.operations, (op) => op.group);
  return {
    declById,
    schemaEntries,
    schemaKeys: schemaEntries.map(([key]) => key),
    groupEntries,
    groupKeys: groupEntries.map(([key]) => key),
    bundleUtilHelpers: collectBundleUtilHelpers(bundle.operations),
  };
}

function pureMethod(
  target: AstExpression,
  method: string,
  args: readonly AstExpression[] = [],
): AstExpression {
  return callExpr(propAccess(target, method), args, true);
}

function structCall(
  method: string,
  args: readonly AstExpression[] = [],
): AstExpression {
  return pureMethod(id("struct"), method, args);
}

function makeNullableType(inner: AstTypeNode): AstTypeNode {
  if (inner.kind === "keywordType" && inner.keyword === "unknown") {
    return inner;
  }
  return unionType([inner, literalType(null)]);
}

export function buildTsTypeNode(
  node: SchemaNode,
  divergingInputNames: ReadonlyMap<string, string>,
  mode: "input" | "output",
): AstTypeNode {
  switch (node.kind) {
    case "primitive":
      switch (node.primitive) {
        case "string":
          return kwType("string");
        case "number":
          return kwType("number");
        case "boolean":
          return kwType("boolean");
        case "date":
          return mode === "input"
            ? unionType([typeRef("Date"), kwType("number"), kwType("string")])
            : typeRef("Date");
        case "null":
          return literalType(null);
        case "blob":
          return typeRef("Blob");
        case "file":
          return typeRef("File");
        default:
          return mode === "input"
            ? typeRef("NonNullable", [kwType("unknown")])
            : kwType("unknown");
      }
    case "literal":
      return literalType(node.value);
    case "enum":
      return unionType(node.values.map((v) => literalType(v)));
    case "array":
      return arrayType(buildTsTypeNode(node.item, divergingInputNames, mode));
    case "tuple":
      return tupleType(
        node.items.map((item) =>
          buildTsTypeNode(item, divergingInputNames, mode),
        ),
      );
    case "record":
      return indexSigType(
        "key",
        buildTsTypeNode(node.value, divergingInputNames, mode),
      );
    case "object":
    case "form": {
      if (node.fields.length === 0) {
        return indexSigType("key", kwType("never"));
      }
      const members = node.fields.map((field) => {
        const inner = buildTsTypeNode(field.schema, divergingInputNames, mode);
        const type = field.nullable ? makeNullableType(inner) : inner;
        return propSig(
          field.propName,
          type,
          !field.required,
          declDocLines(field),
        );
      });
      return typeLit(members);
    }
    case "or":
    case "discriminatedUnion":
      return unionType(
        node.options.map((opt) =>
          buildTsTypeNode(opt, divergingInputNames, mode),
        ),
      );
    case "intersection":
      return intersectionType(
        node.members.map((m) => buildTsTypeNode(m, divergingInputNames, mode)),
      );
    case "nullable":
      return makeNullableType(
        buildTsTypeNode(node.inner, divergingInputNames, mode),
      );
    case "ref": {
      const inputName = divergingInputNames.get(node.id);
      return typeRef(
        mode === "input" && inputName !== undefined ? inputName : node.name,
      );
    }
  }
}

export interface DivergingSchemaInfo {
  readonly divergingIds: ReadonlySet<string>;
  readonly inputTypeNames: ReadonlyMap<string, string>;
}

const EMPTY_DIVERGING_INFO: DivergingSchemaInfo = {
  divergingIds: new Set(),
  inputTypeNames: new Map(),
};

function nodeHasDirectDivergence(node: SchemaNode): boolean {
  switch (node.kind) {
    case "primitive":
      return node.primitive === "date" || node.primitive === "unknown";
    case "array":
      return nodeHasDirectDivergence(node.item);
    case "record":
      return nodeHasDirectDivergence(node.value);
    case "nullable":
      return nodeHasDirectDivergence(node.inner);
    case "tuple":
      return node.items.some(nodeHasDirectDivergence);
    case "object":
    case "form":
      return node.fields.some((f) => nodeHasDirectDivergence(f.schema));
    case "or":
    case "discriminatedUnion":
      return node.options.some(nodeHasDirectDivergence);
    case "intersection":
      return node.members.some(nodeHasDirectDivergence);
    default:
      return false;
  }
}

function computeDivergingSchemaIds(
  decls: readonly SchemaDeclIr[],
): Set<string> {
  const diverging = new Set<string>();
  const dependents = new Map<string, string[]>();
  const worklist: string[] = [];

  for (const decl of decls) {
    for (const refId of decl.references) {
      let list = dependents.get(refId);
      if (!list) {
        list = [];
        dependents.set(refId, list);
      }
      list.push(decl.id);
    }
    if (nodeHasDirectDivergence(decl.schema)) {
      diverging.add(decl.id);
      worklist.push(decl.id);
    }
  }

  for (let cur = worklist.pop(); cur !== undefined; cur = worklist.pop()) {
    const parents = dependents.get(cur);
    if (!parents) {
      continue;
    }
    for (const parentId of parents) {
      if (!diverging.has(parentId)) {
        diverging.add(parentId);
        worklist.push(parentId);
      }
    }
  }

  return diverging;
}

export function computeDivergingSchemaInfo(
  decls: readonly SchemaDeclIr[],
): DivergingSchemaInfo {
  const divergingIds = computeDivergingSchemaIds(decls);
  const namer = createUniqueNamer([
    ...RESERVED_SCHEMA_NAMES,
    ...decls.map((decl) => decl.name),
  ]);
  const inputTypeNames = new Map<string, string>();
  for (const decl of decls) {
    if (divergingIds.has(decl.id) && decl.role !== "input") {
      inputTypeNames.set(decl.id, namer(`${decl.name}Input`));
    }
  }
  return { divergingIds, inputTypeNames };
}

function buildObjectFieldsExpr(
  fields: readonly ObjectFieldIr[],
): AstExpression {
  if (fields.length === 0) {
    return objExpr([], false);
  }
  const props = fields.map((field) => {
    let expr = buildSchemaExpr(field.schema);
    if (field.wireName !== field.propName) {
      expr = pureMethod(expr, "alias", [str(field.wireName)]);
    }
    if (field.nullable && !field.required) {
      expr = pureMethod(expr, "nullish");
    } else if (field.nullable) {
      expr = pureMethod(expr, "nullable");
    } else if (!field.required) {
      expr = pureMethod(expr, "optional");
    }
    const docs = declDocLines(field);
    return field.lazyGetter
      ? getterProp(id(field.propName), expr, docs)
      : propAssign(id(field.propName), expr, docs);
  });
  return objExpr(props, true);
}

function buildSchemaExpr(node: SchemaNode): AstExpression {
  switch (node.kind) {
    case "primitive":
      return structCall(node.primitive);
    case "literal":
      return structCall("literal", [literalExpr(node.value)]);
    case "enum":
      return structCall("enum", [arrExpr(node.values.map(str))]);
    case "array":
      return structCall("array", [buildSchemaExpr(node.item)]);
    case "tuple":
      return structCall("tuple", [
        arrExpr(node.items.map(buildSchemaExpr), true),
      ]);
    case "record":
      return structCall("record", [buildSchemaExpr(node.value)]);
    case "object":
      return structCall("object", [buildObjectFieldsExpr(node.fields)]);
    case "form":
      return structCall(node.codec, [buildObjectFieldsExpr(node.fields)]);
    case "or":
      return structCall("or", node.options.map(buildSchemaExpr));
    case "discriminatedUnion":
      return structCall("discriminatedUnion", [
        str(node.tag),
        arrExpr(node.options.map(buildSchemaExpr), true),
      ]);
    case "intersection":
      return structCall("intersection", node.members.map(buildSchemaExpr));
    case "nullable":
      return pureMethod(buildSchemaExpr(node.inner), "nullable");
    case "ref":
      return id(node.name);
  }
}

function buildPathValueExpr(
  pathAccess: AstExpression,
  p: PathParamPlanIr,
): AstExpression {
  const expr = propAccess(pathAccess, p.propName);
  if (p.isJsonContent) {
    return callExpr(propAccess(id("JSON"), "stringify"), [expr]);
  }
  if (!p.needsSerializer) {
    return expr;
  }
  const args = p.style === "matrix" ? [str(p.rawName), expr] : [expr];
  if (p.explode) {
    args.push(literalExpr(true));
  }
  return callExpr(id(PATH_STYLE_HELPER[p.style]), args);
}

function buildCustomQueryCall(
  target: AstExpression,
  field: QueryFieldPlanIr,
): AstStatement {
  const args: AstExpression[] = [
    id("query"),
    str(field.wireName),
    propAccess(target, field.propName),
  ];
  if (
    (field.style === "pipeDelimited" || field.style === "spaceDelimited") &&
    field.explode
  ) {
    args.push(literalExpr(true));
  } else if (field.style === "form" && !field.explode) {
    args.push(literalExpr(false));
  }
  return exprStmt(callExpr(id(QUERY_STYLE_HELPER[field.style]), args));
}

function buildCustomQueryStatements(
  fields: readonly QueryFieldPlanIr[],
  inputOptional: boolean,
  queryRequired: boolean,
): AstStatement[] {
  const stmts: AstStatement[] = [
    constDecl("query", newExpr(id("URLSearchParams"))),
  ];
  if (queryRequired && !inputOptional) {
    const queryTarget = propAccess(id("input"), "query");
    for (const field of fields) {
      stmts.push(buildCustomQueryCall(queryTarget, field));
    }
    return stmts;
  }
  stmts.push(
    constDecl("q", propAccess(id("input"), "query", inputOptional)),
    ifStmt(
      binaryExpr(id("q"), "!==", id("undefined")),
      fields.map((field) => buildCustomQueryCall(id("q"), field)),
    ),
  );
  return stmts;
}

function buildHeaderValueExpr(
  headerAccess: AstExpression,
  h: HeaderParamPlanIr,
): AstExpression {
  const rawExpr = propAccess(headerAccess, h.propName);
  let serialized: AstExpression;
  if (h.isJsonContent) {
    serialized = callExpr(propAccess(id("JSON"), "stringify"), [rawExpr]);
  } else if (h.needsSerializer) {
    serialized = callExpr(
      id("serializeSimpleParam"),
      h.explode ? [rawExpr, literalExpr(true)] : [rawExpr],
    );
  } else {
    return h.nullable ? binaryExpr(rawExpr, "??", id("undefined")) : rawExpr;
  }

  if (h.required && !h.nullable) {
    return serialized;
  }
  if (h.required) {
    return condExpr(
      binaryExpr(rawExpr, "!==", literalExpr(null)),
      serialized,
      id("undefined"),
    );
  }
  if (!h.nullable) {
    return condExpr(
      binaryExpr(rawExpr, "!==", id("undefined")),
      serialized,
      id("undefined"),
    );
  }
  return condExpr(
    binaryExpr(
      binaryExpr(rawExpr, "!==", id("undefined")),
      "&&",
      binaryExpr(rawExpr, "!==", literalExpr(null)),
    ),
    serialized,
    id("undefined"),
  );
}

function buildBuilderExpr(plan: BuilderPlanIr, inputOptional: boolean) {
  const inputExpr = id("input");
  const pathAccess = plan.pathWrapperProp
    ? propAccess(inputExpr, plan.pathWrapperProp, inputOptional)
    : inputExpr;

  const hasComplexHeaders = plan.headers.some(
    (h) => h.isJsonContent || h.needsSerializer,
  );
  const headersDirect = !inputOptional && plan.headersRequired;
  const needsHeaderVar = hasComplexHeaders && !headersDirect;
  const needsBlock = plan.customQueryFields !== undefined || needsHeaderVar;
  const headerAccess = needsHeaderVar
    ? id("h")
    : propAccess(inputExpr, "headers", inputOptional);

  const entries: AstObjectMember[] = [];

  if (plan.pathParams.length > 0) {
    entries.push(
      propAssign(
        id("path"),
        objExpr(
          plan.pathParams.map((p) =>
            propAssign(id(p.templateName), buildPathValueExpr(pathAccess, p)),
          ),
          false,
        ),
      ),
    );
  }

  if (plan.customQueryFields !== undefined) {
    entries.push(shorthandProp("query"));
  } else if (plan.hasQuery) {
    entries.push(
      propAssign(id("query"), propAccess(inputExpr, "query", inputOptional)),
    );
  }

  if (plan.headers.length > 0) {
    const headersLiteral = objExpr(
      plan.headers.map((h) =>
        propAssign(str(h.wireName), buildHeaderValueExpr(headerAccess, h)),
      ),
      true,
    );
    entries.push(
      propAssign(
        id("headers"),
        headersDirect
          ? headersLiteral
          : condExpr(headerAccess, headersLiteral, id("undefined")),
      ),
    );
  }

  if (plan.hasBody) {
    entries.push(
      propAssign(id("body"), propAccess(inputExpr, "body", inputOptional)),
    );
  }

  const returnObj = objExpr(entries, true);

  if (needsBlock) {
    const stmts: AstStatement[] = [];
    if (plan.customQueryFields !== undefined) {
      stmts.push(
        ...buildCustomQueryStatements(
          plan.customQueryFields,
          inputOptional,
          plan.queryRequired,
        ),
      );
    }
    if (needsHeaderVar) {
      stmts.push(
        constDecl("h", propAccess(inputExpr, "headers", inputOptional)),
      );
    }
    stmts.push(retStmt(returnObj));
    return arrowFn(["input"], block(stmts));
  }

  return arrowFn(["input"], returnObj);
}

function buildSchemaFilePlan(
  fileKey: string,
  decls: readonly SchemaDeclIr[],
  declById: ReadonlyMap<string, SchemaDeclIr>,
  divergingInfo: DivergingSchemaInfo,
  options: BundleEmitOptions,
): PlannedAstFile {
  const ext = extForFormat(options.format);
  const impExt = importExtForFormat(options.format);
  const tsMode = isTypeScriptFormat(options.format);

  const crossRefsByFile = new Map<string, Set<string>>();
  let needsStructType = false;
  let needsInferType = false;
  let needsStructInputType = false;

  for (const decl of decls) {
    if (tsMode) {
      if (decl.recursive) {
        needsStructType = true;
      } else if (decl.role === "input") {
        needsStructInputType = true;
      } else {
        needsInferType = true;
      }
    }
    for (const refId of decl.references) {
      const target = requireSchemaDecl(declById, refId);
      if (target.fileKey !== fileKey) {
        addToSetBucket(crossRefsByFile, target.fileKey, target.name);
      }
    }
  }

  const imports: AstStatement[] = [importNamed(["struct"], options.coreImport)];
  const coreTypes: string[] = [];
  if (needsInferType) {
    coreTypes.push("Infer");
  }
  if (needsStructType) {
    coreTypes.push("Struct");
  }
  if (needsStructInputType) {
    coreTypes.push("StructInput");
  }
  if (coreTypes.length > 0) {
    imports.push(importNamed(coreTypes.sort(), options.coreImport, true));
  }
  pushGroupedImports(
    imports,
    crossRefsByFile,
    (targetFile) => `./${targetFile}${impExt}`,
    false,
    false,
  );

  const groups: (readonly AstStatement[])[] = [imports];

  for (const decl of decls) {
    const docs = declDocLines(decl);
    const expr = buildSchemaExpr(decl.schema);
    if (tsMode && decl.recursive) {
      const stmts: AstStatement[] = [
        exportTypeAlias(
          decl.name,
          buildTsTypeNode(decl.schema, divergingInfo.inputTypeNames, "output"),
        ),
      ];
      let typeAnnotation: AstTypeNode;
      const divInputName = divergingInfo.inputTypeNames.get(decl.id);
      if (divInputName !== undefined) {
        stmts.push(
          exportTypeAlias(
            divInputName,
            buildTsTypeNode(decl.schema, divergingInfo.inputTypeNames, "input"),
          ),
        );
        typeAnnotation = typeRef("Struct", [
          typeRef(divInputName),
          typeRef(decl.name),
        ]);
      } else {
        typeAnnotation = typeRef("Struct", [typeRef(decl.name)]);
      }
      stmts.push(
        constDecl(decl.name, expr, {
          isExport: true,
          type: typeAnnotation,
          jsDoc: docs,
        }),
      );
      groups.push(stmts);
    } else {
      const stmts: AstStatement[] = [
        constDecl(decl.name, expr, { isExport: true, jsDoc: docs }),
      ];
      if (tsMode) {
        const helperName = decl.role === "input" ? "StructInput" : "Infer";
        stmts.push(
          exportTypeAlias(
            decl.name,
            typeRef(helperName, [typeQuery(decl.name)]),
          ),
        );
      }
      groups.push(stmts);
    }
  }

  return {
    path: `schema/${fileKey}${ext}`,
    header: headerForMode(options.mode),
    groups,
  };
}

function buildOpPlan(op: OperationIr): AstStatement {
  const props: AstObjectMember[] = [];
  if (op.kind === "http" || op.method !== "GET") {
    props.push(propAssign(id("method"), str(op.method)));
  }
  props.push(propAssign(id("path"), str(op.path)));
  if (op.inputSchema !== undefined && op.builder !== undefined) {
    const inputRef = id(op.inputSchema.name);
    props.push(
      propAssign(
        id("input"),
        op.inputOptional ? pureMethod(inputRef, "optional") : inputRef,
      ),
      propAssign(id("builder"), buildBuilderExpr(op.builder, op.inputOptional)),
    );
  }
  if (op.kind === "http") {
    if (op.outputSchema !== undefined) {
      props.push(propAssign(id("output"), id(op.outputSchema.name)));
    }
  } else {
    props.push(
      propAssign(
        id("events"),
        objExpr(
          op.events.map((ev) =>
            propAssign(str(ev.eventName), id(ev.schema.name)),
          ),
          true,
        ),
      ),
    );
  }
  if (op.errorSchema !== undefined) {
    props.push(propAssign(id("error"), id(op.errorSchema.name)));
  }
  const callee = op.kind === "http" ? "defineRequest" : "defineEventStream";
  return constDecl(
    op.name,
    callExpr(id(callee), [objExpr(props, true)], true),
    {
      isExport: true,
      jsDoc: opDocLines(op),
    },
  );
}

function buildRequestFilePlan(
  group: string,
  operations: readonly OperationIr[],
  declById: ReadonlyMap<string, SchemaDeclIr>,
  options: BundleEmitOptions,
): PlannedAstFile {
  const ext = extForFormat(options.format);
  const impExt = importExtForFormat(options.format);

  const coreValues: string[] = [];
  if (operations.some((op) => op.kind === "http")) {
    coreValues.push("defineRequest");
  }
  if (operations.some((op) => op.kind === "sse")) {
    coreValues.push("defineEventStream");
  }

  const schemaImports = new Map<string, Set<string>>();
  for (const op of operations) {
    for (const refId of collectOperationRefIds(op)) {
      const decl = requireSchemaDecl(declById, refId);
      addToSetBucket(schemaImports, decl.fileKey, decl.name);
    }
  }

  const imports: AstStatement[] = [
    importNamed(coreValues.sort(), options.coreImport),
  ];
  pushGroupedImports(
    imports,
    schemaImports,
    (fileKey) => `../schema/${fileKey}${impExt}`,
    false,
    true,
  );
  const usedUtilHelpers = collectBundleUtilHelpers(operations);
  if (usedUtilHelpers.size > 0) {
    imports.push(importNamed([...usedUtilHelpers].sort(), `../util${impExt}`));
  }

  const groups: (readonly AstStatement[])[] = [imports];
  for (const op of operations) {
    groups.push([buildOpPlan(op)]);
  }

  return {
    path: `request/${group}${ext}`,
    header: headerForMode(options.mode),
    groups,
  };
}

export function buildBarrelFilePlan(
  path: string,
  exportPaths: readonly string[],
  mode: OpenApiGenerationMode,
): PlannedAstFile {
  const stmts: AstStatement[] =
    exportPaths.length === 0
      ? [emptyExport()]
      : exportPaths.map((rel) => exportAll(rel));
  return {
    path,
    header: headerForMode(mode),
    groups: [stmts],
  };
}

export function emitBundleFiles(
  layout: BundleLayout,
  ext: string,
  options: BundleEmitOptions,
  hooks: {
    readonly buildSchemaFile: (
      fileKey: string,
      decls: readonly SchemaDeclIr[],
    ) => PlannedAstFile;
    readonly buildRequestFile: (
      group: string,
      ops: readonly OperationIr[],
    ) => PlannedAstFile;
    readonly renderUtil: (
      used: ReadonlySet<OpenApiUtilHelperId>,
      header: string,
    ) => string;
  },
): GeneratedFile[] {
  const impExt = importExtForFormat(options.format);
  const plannedFiles: PlannedAstFile[] = [];

  for (const [fileKey, decls] of layout.schemaEntries) {
    plannedFiles.push(hooks.buildSchemaFile(fileKey, decls));
  }

  if (layout.schemaKeys.length > 0) {
    plannedFiles.push(
      buildBarrelFilePlan(
        `schema/index${ext}`,
        layout.schemaKeys.map((key) => `./${key}${impExt}`),
        options.mode,
      ),
    );
  }

  for (const [group, ops] of layout.groupEntries) {
    plannedFiles.push(hooks.buildRequestFile(group, ops));
  }

  const rootExports: string[] = [];
  if (layout.schemaKeys.length > 0) {
    rootExports.push(`./schema/index${impExt}`);
  }
  for (const group of layout.groupKeys) {
    rootExports.push(`./request/${group}${impExt}`);
  }
  plannedFiles.push(
    buildBarrelFilePlan(`index${ext}`, rootExports, options.mode),
  );

  const files = printPlannedAstFiles(plannedFiles);

  if (layout.bundleUtilHelpers.size > 0) {
    files.push({
      path: `util${ext}`,
      content: hooks.renderUtil(
        layout.bundleUtilHelpers,
        headerForMode(options.mode),
      ),
    });
  }

  return files;
}

export function renderBundleCodeFiles(
  bundle: LoweredBundle,
  options: BundleEmitOptions,
  layout = prepareBundleLayout(bundle),
): GeneratedFile[] {
  const divergingInfo =
    isTypeScriptFormat(options.format) &&
    bundle.schemas.some((decl) => decl.recursive)
      ? computeDivergingSchemaInfo(bundle.schemas)
      : EMPTY_DIVERGING_INFO;

  return emitBundleFiles(layout, extForFormat(options.format), options, {
    buildSchemaFile: (fileKey, decls) =>
      buildSchemaFilePlan(
        fileKey,
        decls,
        layout.declById,
        divergingInfo,
        options,
      ),
    buildRequestFile: (group, ops) =>
      buildRequestFilePlan(group, ops, layout.declById, options),
    renderUtil: (used, header) =>
      renderOpenApiUtilCode(used, { header, format: options.format }),
  });
}
