const INDENT_UNIT = "  ";
const INDENTS: string[] = [""];

type AstKeywordTypeName =
  "string" | "number" | "boolean" | "unknown" | "undefined" | "never";

type AstBinaryOperator = "!==" | "&&" | "??";

type AstPrimitiveValue = string | number | boolean | null;

type AstPropertyName =
  | { readonly kind: "identifier"; readonly name: string }
  | { readonly kind: "stringLiteral"; readonly value: string };

type AstBlock = {
  readonly kind: "block";
  readonly statements: readonly AstStatement[];
};

type AstNamedTupleMember = {
  readonly kind: "namedTupleMember";
  readonly name: string;
  readonly type: AstTypeNode;
  readonly optional: boolean;
};

type AstPropertySignature = {
  readonly kind: "propSig";
  readonly name: AstPropertyName | string;
  readonly type: AstTypeNode;
  readonly optional: boolean;
  readonly jsDoc?: readonly string[];
};

export type AstObjectMember =
  | {
      readonly kind: "property";
      readonly name: AstPropertyName;
      readonly initializer: AstExpression;
      readonly jsDoc?: readonly string[];
    }
  | {
      readonly kind: "shorthandProperty";
      readonly name: string;
    }
  | {
      readonly kind: "getter";
      readonly name: AstPropertyName;
      readonly returnValue: AstExpression;
      readonly jsDoc?: readonly string[];
    };

export type AstExpression =
  | AstPropertyName
  | {
      readonly kind: "primitiveLiteral";
      readonly value: number | boolean | null;
    }
  | {
      readonly kind: "propertyAccess";
      readonly expression: AstExpression;
      readonly name: string;
      readonly optional: boolean;
    }
  | {
      readonly kind: "call";
      readonly callee: AstExpression;
      readonly args: readonly AstExpression[];
      readonly pure?: boolean;
    }
  | {
      readonly kind: "new";
      readonly callee: AstExpression;
      readonly args: readonly AstExpression[];
    }
  | {
      readonly kind: "array";
      readonly elements: readonly AstExpression[];
      readonly multiLine: boolean;
    }
  | {
      readonly kind: "object";
      readonly properties: readonly AstObjectMember[];
      readonly multiLine: boolean;
    }
  | {
      readonly kind: "arrowFunction";
      readonly params: readonly string[];
      readonly body: AstExpression | AstBlock;
    }
  | {
      readonly kind: "binary";
      readonly left: AstExpression;
      readonly operator: AstBinaryOperator;
      readonly right: AstExpression;
    }
  | {
      readonly kind: "conditional";
      readonly condition: AstExpression;
      readonly whenTrue: AstExpression;
      readonly whenFalse: AstExpression;
    };

export type AstStatement =
  | {
      readonly kind: "variable";
      readonly name: string;
      readonly initializer?: AstExpression;
      readonly type?: AstTypeNode;
      readonly isExport?: boolean;
      readonly isDeclare?: boolean;
      readonly jsDoc?: readonly string[];
    }
  | {
      readonly kind: "if";
      readonly condition: AstExpression;
      readonly body: AstBlock;
    }
  | {
      readonly kind: "return";
      readonly expression: AstExpression;
    }
  | {
      readonly kind: "expressionStmt";
      readonly expression: AstExpression;
    }
  | {
      readonly kind: "import";
      readonly names: readonly string[];
      readonly specifier: string;
      readonly isTypeOnly: boolean;
    }
  | {
      readonly kind: "exportAll";
      readonly specifier: string;
    }
  | {
      readonly kind: "emptyExport";
    }
  | {
      readonly kind: "typeAlias";
      readonly name: string;
      readonly type: AstTypeNode;
      readonly jsDoc?: readonly string[];
    };

export type AstTypeNode =
  | {
      readonly kind: "keywordType";
      readonly keyword: AstKeywordTypeName;
    }
  | {
      readonly kind: "literalType";
      readonly value: AstPrimitiveValue;
    }
  | {
      readonly kind: "typeRef";
      readonly name: string;
      readonly typeArguments?: readonly AstTypeNode[];
    }
  | {
      readonly kind: "arrayType";
      readonly elementType: AstTypeNode;
    }
  | {
      readonly kind: "tupleType";
      readonly elements: readonly (AstTypeNode | AstNamedTupleMember)[];
    }
  | {
      readonly kind: "union";
      readonly types: readonly AstTypeNode[];
    }
  | {
      readonly kind: "intersection";
      readonly types: readonly AstTypeNode[];
    }
  | {
      readonly kind: "indexSigType";
      readonly keyName: string;
      readonly valueType: AstTypeNode;
    }
  | {
      readonly kind: "typeLiteral";
      readonly members: readonly AstPropertySignature[];
    }
  | {
      readonly kind: "typeQuery";
      readonly name: string;
    };

export interface PlannedAstFile {
  readonly path: string;
  readonly header: string;
  readonly groups: readonly (readonly AstStatement[])[];
}

const BINARY_PREC: { readonly [K in AstBinaryOperator]: number } = {
  "!==": 8,
  "&&": 4,
  "??": 3,
};

export function id(name: string): {
  readonly kind: "identifier";
  readonly name: string;
} {
  return { kind: "identifier", name };
}

export function str(value: string): {
  readonly kind: "stringLiteral";
  readonly value: string;
} {
  return { kind: "stringLiteral", value };
}

export function literalExpr(value: AstPrimitiveValue): AstExpression {
  return typeof value === "string"
    ? str(value)
    : { kind: "primitiveLiteral", value };
}

export function propAccess(
  expression: AstExpression,
  name: string,
  optional = false,
): AstExpression {
  return { kind: "propertyAccess", expression, name, optional };
}

export function callExpr(
  callee: AstExpression,
  args: readonly AstExpression[] = [],
  pure = false,
): AstExpression {
  return { kind: "call", callee, args, pure };
}

export function markPure(expr: AstExpression): AstExpression {
  return expr.kind === "call" ? { ...expr, pure: true } : expr;
}

export function newExpr(
  callee: AstExpression,
  args: readonly AstExpression[] = [],
): AstExpression {
  return { kind: "new", callee, args };
}

export function arrExpr(
  elements: readonly AstExpression[],
  multiLine = false,
): AstExpression {
  return { kind: "array", elements, multiLine };
}

export function objExpr(
  properties: readonly AstObjectMember[],
  multiLine: boolean,
): AstExpression {
  return { kind: "object", properties, multiLine };
}

export function propAssign(
  name: AstPropertyName,
  initializer: AstExpression,
  jsDoc?: readonly string[],
): AstObjectMember {
  return { kind: "property", name, initializer, jsDoc };
}

export function shorthandProp(name: string): AstObjectMember {
  return { kind: "shorthandProperty", name };
}

export function getterProp(
  name: AstPropertyName,
  returnValue: AstExpression,
  jsDoc?: readonly string[],
): AstObjectMember {
  return { kind: "getter", name, returnValue, jsDoc };
}

export function arrowFn(
  params: readonly string[],
  body: AstExpression | AstBlock,
): AstExpression {
  return { kind: "arrowFunction", params, body };
}

export function block(statements: readonly AstStatement[]): AstBlock {
  return { kind: "block", statements };
}

export function constDecl(
  name: string,
  initializer: AstExpression,
  options?: {
    readonly isExport?: boolean;
    readonly type?: AstTypeNode;
    readonly jsDoc?: readonly string[];
  },
): AstStatement {
  return {
    kind: "variable",
    name,
    initializer,
    isExport: options?.isExport,
    type: options?.type,
    jsDoc: options?.jsDoc,
  };
}

export function declareConst(
  name: string,
  type: AstTypeNode,
  options?: { readonly jsDoc?: readonly string[] },
): AstStatement {
  return {
    kind: "variable",
    name,
    type,
    isExport: true,
    isDeclare: true,
    jsDoc: options?.jsDoc,
  };
}

export function ifStmt(
  condition: AstExpression,
  statements: readonly AstStatement[],
): AstStatement {
  return { kind: "if", condition, body: block(statements) };
}

export function retStmt(expression: AstExpression): AstStatement {
  return { kind: "return", expression };
}

export function exprStmt(expression: AstExpression): AstStatement {
  return { kind: "expressionStmt", expression };
}

export function binaryExpr(
  left: AstExpression,
  operator: AstBinaryOperator,
  right: AstExpression,
): AstExpression {
  return { kind: "binary", left, operator, right };
}

export function condExpr(
  condition: AstExpression,
  whenTrue: AstExpression,
  whenFalse: AstExpression,
): AstExpression {
  return { kind: "conditional", condition, whenTrue, whenFalse };
}

export function importNamed(
  names: readonly string[],
  specifier: string,
  isTypeOnly = false,
): AstStatement {
  return { kind: "import", names, specifier, isTypeOnly };
}

export function exportAll(specifier: string): AstStatement {
  return { kind: "exportAll", specifier };
}

export function emptyExport(): AstStatement {
  return { kind: "emptyExport" };
}

export function exportTypeAlias(
  name: string,
  type: AstTypeNode,
  options?: { readonly jsDoc?: readonly string[] },
): AstStatement {
  return { kind: "typeAlias", name, type, jsDoc: options?.jsDoc };
}

export function typeRef(
  name: string,
  typeArguments?: readonly AstTypeNode[],
): AstTypeNode {
  return {
    kind: "typeRef",
    name,
    typeArguments:
      typeArguments && typeArguments.length > 0 ? typeArguments : undefined,
  };
}

export function kwType(keyword: AstKeywordTypeName): AstTypeNode {
  return { kind: "keywordType", keyword };
}

export function literalType(value: AstPrimitiveValue): AstTypeNode {
  return { kind: "literalType", value };
}

export function arrayType(elementType: AstTypeNode): AstTypeNode {
  return { kind: "arrayType", elementType };
}

export function tupleType(
  elements: readonly (AstTypeNode | AstNamedTupleMember)[],
): AstTypeNode {
  return { kind: "tupleType", elements };
}

export function namedTupleMember(
  name: string,
  type: AstTypeNode,
  optional: boolean,
): AstNamedTupleMember {
  return { kind: "namedTupleMember", name, type, optional };
}

export function unionType(types: readonly AstTypeNode[]): AstTypeNode {
  return { kind: "union", types };
}

export function intersectionType(types: readonly AstTypeNode[]): AstTypeNode {
  return { kind: "intersection", types };
}

export function indexSigType(
  keyName: string,
  valueType: AstTypeNode,
): AstTypeNode {
  return { kind: "indexSigType", keyName, valueType };
}

export function propSig(
  name: AstPropertyName | string,
  type: AstTypeNode,
  optional: boolean,
  jsDoc?: readonly string[],
): AstPropertySignature {
  return { kind: "propSig", name, type, optional, jsDoc };
}

export function typeLit(members: readonly AstPropertySignature[]): AstTypeNode {
  return { kind: "typeLiteral", members };
}

export function typeQuery(name: string): AstTypeNode {
  return { kind: "typeQuery", name };
}

export function renderJsDoc(
  lines: readonly string[] | undefined,
  indent = "",
): string {
  const first = lines?.[0];
  if (!lines || first === undefined) {
    return "";
  }
  if (lines.length === 1 && !/[\r\n]|\*\//.test(first)) {
    return `${indent}/** ${first} */\n`;
  }
  const expanded: string[] = [];
  for (const line of lines) {
    for (const part of line.replaceAll("*/", "*\\/").split(/\r?\n/)) {
      expanded.push(part);
    }
  }
  if (expanded.length === 1) {
    return `${indent}/** ${expanded.join("")} */\n`;
  }
  const body = expanded
    .map((line) => (line === "" ? `${indent} *` : `${indent} * ${line}`))
    .join("\n");
  return `${indent}/**\n${body}\n${indent} */\n`;
}

function indentStr(depth: number): string {
  let cached = INDENTS[depth];
  if (cached === undefined) {
    cached = INDENT_UNIT.repeat(depth);
    INDENTS[depth] = cached;
  }
  return cached;
}

function printPrimitive(value: AstPrimitiveValue): string {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

function printPropertyName(name: AstPropertyName): string {
  return name.kind === "identifier" ? name.name : JSON.stringify(name.value);
}

function printInlineJsDoc(lines: readonly string[] | undefined): string {
  if (!lines || lines.length === 0) {
    return "";
  }
  const flattened = lines
    .join(" ")
    .replaceAll("*/", "*\\/")
    .replace(/\r?\n/g, " ");
  return `/** ${flattened} */ `;
}

function printObjectMember(
  member: AstObjectMember,
  depth: number,
  multiLine: boolean,
): string {
  switch (member.kind) {
    case "shorthandProperty":
      return member.name;
    case "property":
      return `${printPropertyName(member.name)}: ${printExpression(member.initializer, depth)}`;
    case "getter": {
      if (!multiLine) {
        return `get ${printPropertyName(member.name)}() { return ${printExpression(member.returnValue, depth)}; }`;
      }
      const bodyIndent = indentStr(depth + 1);
      const closeIndent = indentStr(depth);
      return `get ${printPropertyName(member.name)}() {\n${bodyIndent}return ${printExpression(member.returnValue, depth + 1)};\n${closeIndent}}`;
    }
  }
}

function exprPrecedence(expr: AstExpression): number {
  switch (expr.kind) {
    case "identifier":
    case "stringLiteral":
    case "array":
    case "object":
      return 20;
    case "primitiveLiteral":
      return typeof expr.value === "number" ? 17 : 20;
    case "propertyAccess":
    case "call":
    case "new":
      return 18;
    case "binary":
      return BINARY_PREC[expr.operator];
    case "conditional":
      return 2;
    case "arrowFunction":
      return 1;
  }
}

function hasOptionalChain(expr: AstExpression): boolean {
  return expr.kind === "propertyAccess"
    ? expr.optional || hasOptionalChain(expr.expression)
    : false;
}

function wrapExprIf(
  expr: AstExpression,
  needsParens: boolean,
  depth: number,
): string {
  const printed = printExpression(expr, depth);
  return needsParens ? `(${printed})` : printed;
}

function printExprList(exprs: readonly AstExpression[], depth: number): string {
  return exprs.map((expr) => printExpression(expr, depth)).join(", ");
}

function isMixedAndCoalesce(
  parentOp: AstBinaryOperator,
  child: AstExpression,
): boolean {
  return (
    child.kind === "binary" &&
    ((parentOp === "&&" && child.operator === "??") ||
      (parentOp === "??" && child.operator === "&&"))
  );
}

function printExpression(expr: AstExpression, depth: number): string {
  switch (expr.kind) {
    case "identifier":
      return expr.name;
    case "stringLiteral":
    case "primitiveLiteral":
      return printPrimitive(expr.value);
    case "propertyAccess": {
      const baseNeedsParens =
        exprPrecedence(expr.expression) < 18 ||
        (expr.expression.kind === "call" && expr.expression.pure === true);
      return `${wrapExprIf(expr.expression, baseNeedsParens, depth)}${expr.optional ? "?." : "."}${expr.name}`;
    }
    case "call": {
      const purePrefix = expr.pure ? "/*#__PURE__*/ " : "";
      const calleeNeedsParens = exprPrecedence(expr.callee) < 18;
      return `${purePrefix}${wrapExprIf(expr.callee, calleeNeedsParens, depth)}(${printExprList(expr.args, depth)})`;
    }
    case "new": {
      const calleeNeedsParens =
        exprPrecedence(expr.callee) < 18 ||
        expr.callee.kind === "call" ||
        hasOptionalChain(expr.callee);
      return `new ${wrapExprIf(expr.callee, calleeNeedsParens, depth)}(${printExprList(expr.args, depth)})`;
    }
    case "array": {
      if (expr.elements.length === 0) {
        return "[]";
      }
      if (!expr.multiLine) {
        return `[${printExprList(expr.elements, depth)}]`;
      }
      const itemIndent = indentStr(depth + 1);
      const closeIndent = indentStr(depth);
      const items = expr.elements
        .map((el) => `${itemIndent}${printExpression(el, depth + 1)},`)
        .join("\n");
      return `[\n${items}\n${closeIndent}]`;
    }
    case "object": {
      if (expr.properties.length === 0) {
        return "{}";
      }
      if (!expr.multiLine) {
        const inline = expr.properties
          .map((member) => {
            const doc =
              member.kind === "shorthandProperty"
                ? ""
                : printInlineJsDoc(member.jsDoc);
            return `${doc}${printObjectMember(member, depth, false)}`;
          })
          .join(", ");
        return `{ ${inline} }`;
      }
      const memberIndent = indentStr(depth + 1);
      const closeIndent = indentStr(depth);
      const lines = expr.properties.map((member) => {
        const doc =
          member.kind === "shorthandProperty"
            ? ""
            : renderJsDoc(member.jsDoc, memberIndent);
        return `${doc}${memberIndent}${printObjectMember(member, depth + 1, true)},`;
      });
      return `{\n${lines.join("\n")}\n${closeIndent}}`;
    }
    case "arrowFunction": {
      const paramsText = `(${expr.params.join(", ")})`;
      if (expr.body.kind === "block") {
        return `${paramsText} => ${printBlock(expr.body, depth)}`;
      }
      const bodyText = printExpression(expr.body, depth);
      return bodyText.startsWith("{")
        ? `${paramsText} => (${bodyText})`
        : `${paramsText} => ${bodyText}`;
    }
    case "binary": {
      const myPrec = exprPrecedence(expr);
      const leftNeedsParens =
        exprPrecedence(expr.left) < myPrec ||
        isMixedAndCoalesce(expr.operator, expr.left);
      const rightNeedsParens =
        exprPrecedence(expr.right) < myPrec ||
        (expr.right.kind === "binary" &&
          exprPrecedence(expr.right) === myPrec) ||
        isMixedAndCoalesce(expr.operator, expr.right);
      return `${wrapExprIf(expr.left, leftNeedsParens, depth)} ${expr.operator} ${wrapExprIf(expr.right, rightNeedsParens, depth)}`;
    }
    case "conditional": {
      const condNeedsParens = exprPrecedence(expr.condition) <= 2;
      return `${wrapExprIf(expr.condition, condNeedsParens, depth)} ? ${printExpression(expr.whenTrue, depth)} : ${printExpression(expr.whenFalse, depth)}`;
    }
  }
}

function printBlock(blk: AstBlock, depth: number): string {
  if (blk.statements.length === 0) {
    return "{}";
  }
  const body = blk.statements
    .map((stmt) => printStatement(stmt, depth + 1))
    .join("\n");
  return `{\n${body}\n${indentStr(depth)}}`;
}

function printType(typeNode: AstTypeNode, depth: number): string {
  switch (typeNode.kind) {
    case "keywordType":
      return typeNode.keyword;
    case "literalType":
      return printPrimitive(typeNode.value);
    case "typeRef":
      return typeNode.typeArguments
        ? `${typeNode.name}<${typeNode.typeArguments.map((arg) => printType(arg, depth)).join(", ")}>`
        : typeNode.name;
    case "arrayType": {
      const inner = printType(typeNode.elementType, depth);
      const needsParens =
        typeNode.elementType.kind === "union" ||
        typeNode.elementType.kind === "intersection" ||
        typeNode.elementType.kind === "typeQuery";
      return needsParens ? `(${inner})[]` : `${inner}[]`;
    }
    case "tupleType": {
      const items = typeNode.elements.map((el) =>
        el.kind === "namedTupleMember"
          ? `${el.name}${el.optional ? "?" : ""}: ${printType(el.type, depth)}`
          : printType(el, depth),
      );
      return `[${items.join(", ")}]`;
    }
    case "union":
    case "intersection": {
      const wrapKind = typeNode.kind === "union" ? "intersection" : "union";
      const sep = typeNode.kind === "union" ? " | " : " & ";
      return typeNode.types
        .map((member) => {
          const text = printType(member, depth);
          return member.kind === wrapKind ? `(${text})` : text;
        })
        .join(sep);
    }
    case "indexSigType":
      return `{ [${typeNode.keyName}: string]: ${printType(typeNode.valueType, depth)}; }`;
    case "typeLiteral": {
      if (typeNode.members.length === 0) {
        return "{}";
      }
      const memberIndent = indentStr(depth + 1);
      const lines = typeNode.members.map((member) => {
        const doc = renderJsDoc(member.jsDoc, memberIndent);
        const opt = member.optional ? "?" : "";
        const propName =
          typeof member.name === "string"
            ? member.name
            : printPropertyName(member.name);
        return `${doc}${memberIndent}${propName}${opt}: ${printType(member.type, depth + 1)};`;
      });
      return `{\n${lines.join("\n")}\n${indentStr(depth)}}`;
    }
    case "typeQuery":
      return `typeof ${typeNode.name}`;
  }
}

export function printStatement(stmt: AstStatement, depth = 0): string {
  const indent = indentStr(depth);
  switch (stmt.kind) {
    case "variable": {
      const doc = renderJsDoc(stmt.jsDoc, indent);
      const modExport = stmt.isExport ? "export " : "";
      const modDeclare = stmt.isDeclare ? "declare " : "";
      const typeAnn = stmt.type ? `: ${printType(stmt.type, depth)}` : "";
      const init = stmt.initializer
        ? ` = ${printExpression(stmt.initializer, depth)}`
        : "";
      return `${doc}${indent}${modExport}${modDeclare}const ${stmt.name}${typeAnn}${init};`;
    }
    case "if":
      return `${indent}if (${printExpression(stmt.condition, depth)}) ${printBlock(stmt.body, depth)}`;
    case "return":
      return `${indent}return ${printExpression(stmt.expression, depth)};`;
    case "expressionStmt":
      return `${indent}${printExpression(stmt.expression, depth)};`;
    case "import": {
      const typeKw = stmt.isTypeOnly ? "type " : "";
      return `${indent}import ${typeKw}{ ${stmt.names.join(", ")} } from ${JSON.stringify(stmt.specifier)};`;
    }
    case "exportAll":
      return `${indent}export * from ${JSON.stringify(stmt.specifier)};`;
    case "emptyExport":
      return `${indent}export {};`;
    case "typeAlias": {
      const doc = renderJsDoc(stmt.jsDoc, indent);
      return `${doc}${indent}export type ${stmt.name} = ${printType(stmt.type, depth)};`;
    }
  }
}

export function printPlannedAstFiles(
  files: readonly PlannedAstFile[],
): { readonly path: string; readonly content: string }[] {
  return files.map((file) => {
    const renderedGroups = file.groups.map((group) =>
      group.map((stmt) => printStatement(stmt)).join("\n"),
    );
    return {
      path: file.path,
      content: `${file.header}\n${renderedGroups.join("\n\n")}\n`,
    };
  });
}
