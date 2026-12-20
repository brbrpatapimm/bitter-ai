import "server-only";

import { createRequire } from "node:module";
import {
  CALL_NOISE_NAMES,
  type ExtractedFileData,
  type IndexedCallRef,
  type IndexedSymbol,
} from "./types";

export type TsModuleLike = typeof import("typescript");

let cachedTsMod: TsModuleLike | null | undefined;

export function loadTypeScriptAst(): TsModuleLike | null {
  if (cachedTsMod !== undefined) return cachedTsMod;
  try {
    const req = createRequire(import.meta.url);
    const tsName = ["type", "script"].join("");
    const mod = req(tsName) as TsModuleLike;
    if (mod && typeof mod.createSourceFile === "function") {
      cachedTsMod = mod;
      return cachedTsMod;
    }
  } catch {
    // Graceful fallback to brace-balanced structural parser
  }
  cachedTsMod = null;
  return null;
}

interface AstExtractCtx {
  ts: TsModuleLike;
  sf: import("typescript").SourceFile;
  lines: string[];
  imports: string[];
  symbols: Omit<IndexedSymbol, "filePath">[];
  callRefs: Omit<IndexedCallRef, "callerFile">[];
  seenCalls: Set<string>;
}

function lineOf(sf: import("typescript").SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function hasExportMod(ts: TsModuleLike, node: import("typescript").Node): boolean {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function clipSig(lines: string[], startLine: number): string {
  return (lines[startLine - 1] ?? "").trim().replace(/\s+/g, " ").slice(0, 180);
}

function recordCall(ctx: AstExtractCtx, name: string, pos: number, callerSym: string): void {
  if (!name || name.length < 2 || CALL_NOISE_NAMES.has(name)) return;
  if (ctx.callRefs.length >= 250) return;
  const line = lineOf(ctx.sf, pos);
  const dedup = `${name}@${line}@${callerSym}`;
  if (ctx.seenCalls.has(dedup)) return;
  ctx.seenCalls.add(dedup);
  ctx.callRefs.push({
    symbolName: name,
    callerSymbol: callerSym,
    line,
    snippet: (ctx.lines[line - 1] ?? "").trim().slice(0, 180),
  });
}

function pushNamedSymbol(
  ctx: AstExtractCtx,
  node: import("typescript").Node,
  opts: {
    name: string;
    qualifiedName: string;
    kind: string;
    exported: boolean;
    parentName: string | null;
    endNode?: import("typescript").Node;
  }
): void {
  const startLine = lineOf(ctx.sf, node.getStart(ctx.sf));
  const endLine = lineOf(ctx.sf, (opts.endNode ?? node).getEnd());
  ctx.symbols.push({
    name: opts.name,
    qualifiedName: opts.qualifiedName,
    kind: opts.kind,
    signature: clipSig(ctx.lines, startLine),
    startLine,
    endLine,
    exported: opts.exported,
    parentName: opts.parentName,
  });
}

function tryHandleDeclaration(
  ctx: AstExtractCtx,
  node: import("typescript").Node,
  parentSym: string | null
): { handled: boolean; nextParent: string | null; skipChildren?: boolean } {
  const { ts, sf } = ctx;
  if (ts.isFunctionDeclaration(node) && node.name) {
    const name = node.name.text;
    const qname = parentSym ? `${parentSym}.${name}` : name;
    pushNamedSymbol(ctx, node, {
      name,
      qualifiedName: qname,
      kind: "function",
      exported: hasExportMod(ts, node),
      parentName: parentSym,
    });
    return { handled: true, nextParent: qname };
  }
  if (ts.isClassDeclaration(node) && node.name) {
    const name = node.name.text;
    pushNamedSymbol(ctx, node, {
      name,
      qualifiedName: name,
      kind: "class",
      exported: hasExportMod(ts, node),
      parentName: parentSym,
    });
    return { handled: true, nextParent: name };
  }
  if (ts.isMethodDeclaration(node) && node.name) {
    const name = node.name.getText(sf).replace(/["'`]/g, "");
    if (name && name !== "constructor") {
      const qname = parentSym ? `${parentSym}.${name}` : name;
      pushNamedSymbol(ctx, node, {
        name,
        qualifiedName: qname,
        kind: "method",
        exported: false,
        parentName: parentSym,
      });
      return { handled: true, nextParent: qname };
    }
    return { handled: true, nextParent: parentSym };
  }
  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) {
    const kind = ts.isInterfaceDeclaration(node)
      ? "interface"
      : ts.isTypeAliasDeclaration(node)
        ? "type"
        : "enum";
    const name = node.name.text;
    pushNamedSymbol(ctx, node, {
      name,
      qualifiedName: name,
      kind,
      exported: hasExportMod(ts, node),
      parentName: parentSym,
    });
    return { handled: true, nextParent: parentSym, skipChildren: true };
  }
  return { handled: false, nextParent: parentSym };
}

function handleCallOrNew(
  ctx: AstExtractCtx,
  node: import("typescript").CallExpression | import("typescript").NewExpression,
  parentSym: string | null
): void {
  const { ts, sf } = ctx;
  const expr = node.expression;
  if (ts.isIdentifier(expr)) {
    if (
      expr.text === "require" &&
      node.arguments &&
      node.arguments.length >= 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      ctx.imports.push(node.arguments[0].text);
    } else {
      recordCall(ctx, expr.text, expr.getStart(sf), parentSym || "<module>");
    }
  } else if (ts.isPropertyAccessExpression(expr)) {
    recordCall(ctx, expr.name.text, expr.name.getStart(sf), parentSym || "<module>");
  }
}

export function extractTsJsWithAst(
  ts: TsModuleLike,
  relPath: string,
  content: string,
  lang: string
): ExtractedFileData {
  const scriptKind =
    lang === "tsx"
      ? ts.ScriptKind.TSX
      : lang === "jsx"
        ? ts.ScriptKind.JSX
        : lang === "js"
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, false, scriptKind);
  const lines = content.split(/\r?\n/);
  const ctx: AstExtractCtx = {
    ts,
    sf,
    lines,
    imports: [],
    symbols: [],
    callRefs: [],
    seenCalls: new Set<string>(),
  };

  let currentParent: string | null = null;
  const visit = (node: import("typescript").Node): void => {
    if (ts.isImportDeclaration(node)) {
      if (ts.isStringLiteral(node.moduleSpecifier)) {
        ctx.imports.push(node.moduleSpecifier.text);
      }
      return;
    }
    if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        ctx.imports.push(node.moduleSpecifier.text);
      }
      return;
    }

    if (ts.isVariableStatement(node) && !currentParent) {
      const exported = hasExportMod(ts, node);
      for (const decl of node.declarationList.declarations) {
        if (!decl.initializer) continue;
        if (!ts.isIdentifier(decl.name)) {
          visit(decl.initializer);
          continue;
        }
        const isFnLike =
          ts.isArrowFunction(decl.initializer) ||
          ts.isFunctionExpression(decl.initializer) ||
          ts.isClassExpression(decl.initializer);
        if (!isFnLike && !exported) {
          visit(decl.initializer);
          continue;
        }
        const name = decl.name.text;
        pushNamedSymbol(ctx, node, {
          name,
          qualifiedName: name,
          kind: isFnLike ? "function" : "const",
          exported,
          parentName: null,
          endNode: decl,
        });
        if (isFnLike) {
          const prev = currentParent;
          currentParent = name;
          ts.forEachChild(decl.initializer, visit);
          currentParent = prev;
        } else {
          visit(decl.initializer);
        }
      }
      return;
    }

    const declRes = tryHandleDeclaration(ctx, node, currentParent);
    if (declRes.skipChildren) return;
    if (!declRes.handled && (ts.isCallExpression(node) || ts.isNewExpression(node))) {
      handleCallOrNew(ctx, node, currentParent);
    }

    if (declRes.nextParent !== currentParent) {
      const prev = currentParent;
      currentParent = declRes.nextParent;
      ts.forEachChild(node, visit);
      currentParent = prev;
    } else {
      ts.forEachChild(node, visit);
    }
  };

  visit(sf);
  return {
    lang,
    lineCount: lines.length,
    imports: ctx.imports,
    symbols: ctx.symbols,
    callRefs: ctx.callRefs,
  };
}
