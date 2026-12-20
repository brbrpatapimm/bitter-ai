import "server-only";
import path from "node:path";
import { resolveLocalPath } from "@/lib/local-fs";
import type { DiagnosticItem } from "@/lib/lsp-types";
import {
  MAX_CROSS_FILE_CHECK_FILES,
  normalizeFileKey,
  type PersistentTsServiceEntry,
  type TsModule,
} from "./types";
import { getOrCreateTsLanguageService, syncSnapshotFromDisk } from "./ts-service";

function convertTsDiagnostic(
  ts: TsModule,
  diag: import("typescript").Diagnostic,
  fallbackFile: string
): DiagnosticItem {
  const filePath = diag.file ? path.resolve(diag.file.fileName) : fallbackFile;
  let line = 1;
  let col = 1;
  if (diag.file && typeof diag.start === "number") {
    const lc = diag.file.getLineAndCharacterOfPosition(diag.start);
    line = lc.line + 1;
    col = lc.character + 1;
  }
  return {
    file: filePath,
    line,
    col,
    severity: diag.category === ts.DiagnosticCategory.Warning ? "warning" : "error",
    code: `TS${diag.code}`,
    message: ts.flattenDiagnosticMessageText(diag.messageText, " ").trim(),
    source: "ts-lsp",
  };
}

function collectCrossFileDiagnostics(
  entry: PersistentTsServiceEntry,
  resolved: string
): DiagnosticItem[] {
  const { ts, service } = entry;
  const editedNorm = normalizeFileKey(resolved);
  const editedStem = path.basename(resolved, path.extname(resolved)).toLowerCase();
  const otherFiles = Array.from(entry.rootFiles).filter(
    (f) => normalizeFileKey(f) !== editedNorm && !f.endsWith(".d.ts")
  );

  const likelyDependents: string[] = [];
  const fallbackOthers: string[] = [];
  for (const f of otherFiles) {
    const snap = syncSnapshotFromDisk(entry, f, false);
    if (!snap) continue;
    if (editedStem.length >= 2 && snap.content.toLowerCase().includes(editedStem)) {
      likelyDependents.push(f);
    } else if (fallbackOthers.length < 10) {
      fallbackOthers.push(f);
    }
  }

  const crossFile: DiagnosticItem[] = [];
  for (const depFile of [...likelyDependents, ...fallbackOthers].slice(0, MAX_CROSS_FILE_CHECK_FILES)) {
    if (crossFile.length >= 12) break;
    try {
      for (const d of service.getSemanticDiagnostics(depFile)) {
        if (d.category !== ts.DiagnosticCategory.Error) continue;
        crossFile.push(convertTsDiagnostic(ts, d, depFile));
        if (crossFile.length >= 12) break;
      }
    } catch {
      // Skip unreadable or removed file
    }
  }
  return crossFile;
}

export function getPersistentTsDiagnostics(
  filePath: string,
  cwd: string,
  options?: { includeCrossFile?: boolean }
): { available: boolean; sameFile: DiagnosticItem[]; crossFile: DiagnosticItem[]; durationMs: number } {
  const startedAt = Date.now();
  const resolved = resolveLocalPath(filePath, cwd);
  const ext = path.extname(resolved).toLowerCase();
  const isTs = [".ts", ".tsx", ".mts", ".cts"].includes(ext);
  const isJs = [".js", ".jsx", ".mjs", ".cjs"].includes(ext);
  if (!isTs && !isJs) {
    return { available: false, sameFile: [], crossFile: [], durationMs: Date.now() - startedAt };
  }

  const entry = getOrCreateTsLanguageService(resolved, cwd);
  if (!entry || (isJs && !entry.compilerOptions.checkJs)) {
    return { available: false, sameFile: [], crossFile: [], durationMs: Date.now() - startedAt };
  }

  syncSnapshotFromDisk(entry, resolved, false);
  const { ts, service } = entry;
  const sameFile = [...service.getSyntacticDiagnostics(resolved), ...service.getSemanticDiagnostics(resolved)]
    .map((d) => convertTsDiagnostic(ts, d, resolved))
    .slice(0, 12);
  const crossFile = options?.includeCrossFile !== false ? collectCrossFileDiagnostics(entry, resolved) : [];

  return { available: true, sameFile, crossFile, durationMs: Date.now() - startedAt };
}
