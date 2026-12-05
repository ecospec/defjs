import { type GeneratedFile, headerForMode } from "../../../codegen/fs_sync.ts";
import {
  declareConst,
  exportTypeAlias,
  importNamed,
  kwType,
  literalType,
  namedTupleMember,
  propSig,
  tupleType,
  typeLit,
  typeRef,
  unionType,
  type AstStatement,
  type AstTypeNode,
  type PlannedAstFile,
} from "../../../codegen/ts_ast.ts";
import { collectOperationRefIds } from "../ir/operation.ts";
import { requireSchemaDecl } from "../ir/schema.ts";
import type {
  HttpOperationIr,
  LoweredBundle,
  OperationIr,
  SchemaDeclIr,
  SseOperationIr,
} from "../ir/types.ts";
import {
  addToSetBucket,
  buildTsTypeNode,
  computeDivergingSchemaInfo,
  declDocLines,
  dtsExtForFormat,
  emitBundleFiles,
  importExtForFormat,
  opDocLines,
  prepareBundleLayout,
  pushGroupedImports,
  type BundleEmitOptions,
  type BundleLayout,
  type DivergingSchemaInfo,
} from "./render_ts.ts";
import { renderOpenApiUtilDts } from "./util_helpers.ts";

function buildSchemaDtsPlan(
  fileKey: string,
  decls: readonly SchemaDeclIr[],
  declById: ReadonlyMap<string, SchemaDeclIr>,
  divergingInfo: DivergingSchemaInfo,
  dtsExt: string,
  options: BundleEmitOptions,
): PlannedAstFile {
  const impExt = importExtForFormat(options.format);
  const crossTypesByFile = new Map<string, Set<string>>();

  for (const decl of decls) {
    for (const refId of decl.references) {
      const target = requireSchemaDecl(declById, refId);
      if (target.fileKey !== fileKey) {
        const bucket = addToSetBucket(
          crossTypesByFile,
          target.fileKey,
          target.name,
        );
        const divName = divergingInfo.inputTypeNames.get(target.id);
        if (divName !== undefined) {
          bucket.add(divName);
        }
      }
    }
  }

  const imports: AstStatement[] = [
    importNamed(["Struct"], options.coreImport, true),
  ];
  pushGroupedImports(
    imports,
    crossTypesByFile,
    (targetFile) => `./${targetFile}${impExt}`,
    true,
    false,
  );

  const groups: (readonly AstStatement[])[] = [imports];

  for (const decl of decls) {
    const docs = declDocLines(decl);
    if (decl.role === "input") {
      const inType = buildTsTypeNode(
        decl.schema,
        divergingInfo.inputTypeNames,
        "input",
      );
      const structArgs: AstTypeNode[] = [typeRef(decl.name)];
      if (divergingInfo.divergingIds.has(decl.id)) {
        structArgs.push(
          buildTsTypeNode(decl.schema, divergingInfo.inputTypeNames, "output"),
        );
      }
      groups.push([
        exportTypeAlias(decl.name, inType),
        declareConst(decl.name, typeRef("Struct", structArgs), { jsDoc: docs }),
      ]);
    } else {
      const outType = buildTsTypeNode(
        decl.schema,
        divergingInfo.inputTypeNames,
        "output",
      );
      const divInputName = divergingInfo.inputTypeNames.get(decl.id);
      if (divInputName !== undefined) {
        const inType = buildTsTypeNode(
          decl.schema,
          divergingInfo.inputTypeNames,
          "input",
        );
        groups.push([
          exportTypeAlias(decl.name, outType),
          exportTypeAlias(divInputName, inType),
          declareConst(
            decl.name,
            typeRef("Struct", [typeRef(divInputName), typeRef(decl.name)]),
            { jsDoc: docs },
          ),
        ]);
      } else {
        groups.push([
          exportTypeAlias(decl.name, outType),
          declareConst(decl.name, typeRef("Struct", [typeRef(decl.name)]), {
            jsDoc: docs,
          }),
        ]);
      }
    }
  }

  return {
    path: `schema/${fileKey}${dtsExt}`,
    header: headerForMode(options.mode),
    groups,
  };
}

function buildOperationArgsType(op: OperationIr): AstTypeNode {
  if (op.inputSchema === undefined) {
    return tupleType([]);
  }
  return tupleType([
    namedTupleMember("input", typeRef(op.inputSchema.name), op.inputOptional),
  ]);
}

function buildHttpOpDts(
  op: HttpOperationIr,
  argsType: AstTypeNode,
  neededCoreTypes: Set<string>,
): AstStatement {
  neededCoreTypes.add("RequestEndpoint");
  const dataType =
    op.outputSchema !== undefined
      ? typeRef(op.outputSchema.name)
      : kwType("undefined");
  const errType =
    op.errorSchema !== undefined
      ? typeRef(op.errorSchema.name)
      : kwType("undefined");
  let responseType: AstTypeNode;
  if (op.outputSchema !== undefined) {
    neededCoreTypes.add("DecodedResponse");
    responseType = typeRef("DecodedResponse", [dataType]);
  } else {
    neededCoreTypes.add("HttpMeta");
    responseType = typeRef("HttpMeta");
  }
  return declareConst(
    op.name,
    typeRef("RequestEndpoint", [argsType, dataType, errType, responseType]),
    { jsDoc: opDocLines(op) },
  );
}

function buildSseOpDts(
  op: SseOperationIr,
  argsType: AstTypeNode,
  divergingInfo: DivergingSchemaInfo,
  neededCoreTypes: Set<string>,
): AstStatement {
  neededCoreTypes.add("EventStreamEndpoint");
  const eventUnion = unionType(
    op.events.map((ev) =>
      typeLit([
        propSig("event", literalType(ev.eventName), false),
        propSig("data", typeRef(ev.schema.name), false),
        propSig("id", kwType("string"), true),
      ]),
    ),
  );
  let errorStructType: AstTypeNode = kwType("undefined");
  if (op.errorSchema !== undefined) {
    neededCoreTypes.add("Struct");
    const errInName =
      divergingInfo.inputTypeNames.get(op.errorSchema.id) ??
      op.errorSchema.name;
    errorStructType = typeRef("Struct", [
      typeRef(errInName),
      typeRef(op.errorSchema.name),
    ]);
  }
  return declareConst(
    op.name,
    typeRef("EventStreamEndpoint", [argsType, eventUnion, errorStructType]),
    { jsDoc: opDocLines(op) },
  );
}

function buildRequestDtsPlan(
  group: string,
  operations: readonly OperationIr[],
  declById: ReadonlyMap<string, SchemaDeclIr>,
  divergingInfo: DivergingSchemaInfo,
  dtsExt: string,
  options: BundleEmitOptions,
): PlannedAstFile {
  const impExt = importExtForFormat(options.format);
  const neededCoreTypes = new Set<string>();
  const opStmts = operations.map((op) => {
    const argsType = buildOperationArgsType(op);
    return op.kind === "http"
      ? buildHttpOpDts(op, argsType, neededCoreTypes)
      : buildSseOpDts(op, argsType, divergingInfo, neededCoreTypes);
  });

  const schemaTypeImports = new Map<string, Set<string>>();
  for (const op of operations) {
    for (const refId of collectOperationRefIds(op)) {
      const decl = requireSchemaDecl(declById, refId);
      const bucket = addToSetBucket(schemaTypeImports, decl.fileKey, decl.name);
      if (op.kind === "sse" && op.errorSchema?.id === refId) {
        const divName = divergingInfo.inputTypeNames.get(decl.id);
        if (divName !== undefined) {
          bucket.add(divName);
        }
      }
    }
  }

  const imports: AstStatement[] = [
    importNamed([...neededCoreTypes].sort(), options.coreImport, true),
  ];
  pushGroupedImports(
    imports,
    schemaTypeImports,
    (fileKey) => `../schema/${fileKey}${impExt}`,
    true,
    true,
  );

  return {
    path: `request/${group}${dtsExt}`,
    header: headerForMode(options.mode),
    groups: [imports, opStmts],
  };
}

export function renderBundleDtsFiles(
  bundle: LoweredBundle,
  options: BundleEmitOptions,
  layout?: BundleLayout,
): GeneratedFile[] {
  const dtsExt = dtsExtForFormat(options.format);
  if (dtsExt === undefined) {
    return [];
  }

  const resolvedLayout = layout ?? prepareBundleLayout(bundle);
  const divergingInfo = computeDivergingSchemaInfo(bundle.schemas);

  return emitBundleFiles(resolvedLayout, dtsExt, options, {
    buildSchemaFile: (fileKey, decls) =>
      buildSchemaDtsPlan(
        fileKey,
        decls,
        resolvedLayout.declById,
        divergingInfo,
        dtsExt,
        options,
      ),
    buildRequestFile: (group, ops) =>
      buildRequestDtsPlan(
        group,
        ops,
        resolvedLayout.declById,
        divergingInfo,
        dtsExt,
        options,
      ),
    renderUtil: (used, header) => renderOpenApiUtilDts(used, { header }),
  });
}
