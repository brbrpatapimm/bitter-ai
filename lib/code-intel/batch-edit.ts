import "server-only";
import { computeLineHash, invalidateLocalFileReadCache } from "@/lib/local-fs";
import {
  AtomicWriteConflictError,
  writeFileAtomicSync,
  type ExpectedFileBase,
} from "@/lib/local-fs/atomic-write";
import {
  attemptSurgicalMatchWithPrefixFallback,
  computeEditContextSnippet,
  readEditableLocalFile,
  type SurgicalMatchStrategy,
} from "./surgical-edit";

export interface BatchEditOp {
  target?: string;
  replacement: string;
  replaceAll?: boolean;
  start_anchor?: string;
  end_anchor?: string;
  insert_after?: string;
}

export interface ParsedLineAnchor {
  line: number;
  hash: string;
}

interface ResolvedHashOp {
  opIndex: number;
  mode: "replace" | "insert_after";
  startIdx: number;
  endIdx: number;
  replacementLines: string[];
  isDelete: boolean;
}

export function parseLineAnchor(raw: string): ParsedLineAnchor | null {
  const m = /^\s*L?(\d+)#([0-9a-f]{3})\s*$/i.exec(raw || "");
  if (!m) return null;
  const line = Number(m[1]);
  if (!Number.isFinite(line) || line < 1) return null;
  return { line: Math.floor(line), hash: m[2].toLowerCase() };
}

function resolveAnchorLineIndex(
  lines: string[],
  anchor: ParsedLineAnchor
): { ok: true; index: number } | { ok: false; error: string } {
  const exactIdx = anchor.line - 1;
  if (exactIdx >= 0 && exactIdx < lines.length && computeLineHash(lines[exactIdx]) === anchor.hash) {
    return { ok: true, index: exactIdx };
  }
  const lo = Math.max(0, exactIdx - 8);
  const hi = Math.min(lines.length - 1, exactIdx + 8);
  const matches: number[] = [];
  for (let i = lo; i <= hi; i++) {
    if (computeLineHash(lines[i]) === anchor.hash) matches.push(i);
  }
  if (matches.length === 1) return { ok: true, index: matches[0] };

  const winLo = Math.max(0, Math.min(lines.length - 1, exactIdx - 2));
  const winHi = Math.min(lines.length - 1, Math.max(0, exactIdx + 2));
  const preview = lines
    .slice(winLo, winHi + 1)
    .map((l, k) => `${winLo + k + 1}#${computeLineHash(l)}: ${l}`)
    .join("\n");
  return { ok: false, error: `Anchor "${anchor.line}#${anchor.hash}" did not match current file contents. Current lines:\n${preview}` };
}

function parseSingleHashOp(
  opIndex: number,
  op: BatchEditOp,
  origLines: string[]
): { ok: true; resolved: ResolvedHashOp } | { ok: false; error: string } {
  const rawStart = typeof op.start_anchor === "string" ? op.start_anchor.trim() : "";
  const rawEnd = typeof op.end_anchor === "string" ? op.end_anchor.trim() : "";
  const rawInsertAfter = typeof op.insert_after === "string" ? op.insert_after.trim() : "";
  const normalizedRepl = (typeof op.replacement === "string" ? op.replacement : "").replace(/\r\n/g, "\n");
  const cleanReplLines = normalizedRepl === "" ? [] : normalizedRepl.split("\n");

  if (rawInsertAfter) {
    const parsedAfter = parseLineAnchor(rawInsertAfter);
    if (!parsedAfter) return { ok: false, error: `Edit #${opIndex + 1}: invalid insert_after anchor "${rawInsertAfter}" (expected e.g. "42#a9f").` };
    const resolved = resolveAnchorLineIndex(origLines, parsedAfter);
    if (!resolved.ok) return { ok: false, error: `Edit #${opIndex + 1}: ${resolved.error}` };
    return {
      ok: true,
      resolved: { opIndex, mode: "insert_after", startIdx: resolved.index, endIdx: resolved.index, replacementLines: cleanReplLines, isDelete: false },
    };
  }

  const parsedStart = parseLineAnchor(rawStart);
  if (!parsedStart) return { ok: false, error: `Edit #${opIndex + 1}: invalid start_anchor "${rawStart}" (expected e.g. "42#a9f").` };
  const startRes = resolveAnchorLineIndex(origLines, parsedStart);
  if (!startRes.ok) return { ok: false, error: `Edit #${opIndex + 1}: ${startRes.error}` };

  let endIdx = startRes.index;
  if (rawEnd) {
    const parsedEnd = parseLineAnchor(rawEnd);
    if (!parsedEnd) return { ok: false, error: `Edit #${opIndex + 1}: invalid end_anchor "${rawEnd}" (expected e.g. "58#c1d").` };
    const endRes = resolveAnchorLineIndex(origLines, parsedEnd);
    if (!endRes.ok) return { ok: false, error: `Edit #${opIndex + 1}: ${endRes.error}` };
    if (endRes.index < startRes.index) {
      return { ok: false, error: `Edit #${opIndex + 1}: end_anchor line (${endRes.index + 1}) precedes start_anchor line (${startRes.index + 1}).` };
    }
    endIdx = endRes.index;
  }

  return {
    ok: true,
    resolved: { opIndex, mode: "replace", startIdx: startRes.index, endIdx, replacementLines: cleanReplLines, isDelete: normalizedRepl === "" },
  };
}

function validateHashOpOverlaps(hashOps: ResolvedHashOp[], failures: string[]): void {
  const replaceOps = hashOps.filter((op) => op.mode === "replace").sort((a, b) => a.startIdx - b.startIdx);
  for (let k = 1; k < replaceOps.length; k++) {
    const prev = replaceOps[k - 1];
    const cur = replaceOps[k];
    if (cur.startIdx <= prev.endIdx) {
      failures.push(`Edit #${prev.opIndex + 1} (L${prev.startIdx + 1}-L${prev.endIdx + 1}) overlaps with Edit #${cur.opIndex + 1} (L${cur.startIdx + 1}-L${cur.endIdx + 1}).`);
    }
  }
  for (const ins of hashOps.filter((op) => op.mode === "insert_after")) {
    for (const rep of replaceOps) {
      if (rep.startIdx <= ins.startIdx && ins.startIdx < rep.endIdx) {
        failures.push(`Edit #${ins.opIndex + 1} (insert_after L${ins.startIdx + 1}) falls inside replace Edit #${rep.opIndex + 1} (L${rep.startIdx + 1}-L${rep.endIdx + 1}).`);
      }
    }
  }
}

function applyHashOpsBottomUp(origLines: string[], hashOps: ResolvedHashOp[]): string {
  const workingLines = [...origLines];
  const desc = [...hashOps].sort((a, b) => b.startIdx - a.startIdx || b.opIndex - a.opIndex);
  for (const h of desc) {
    if (h.mode === "insert_after") {
      workingLines.splice(h.startIdx + 1, 0, ...h.replacementLines);
    } else {
      const deleteCount = h.endIdx - h.startIdx + 1;
      if (h.isDelete) workingLines.splice(h.startIdx, deleteCount);
      else workingLines.splice(h.startIdx, deleteCount, ...h.replacementLines);
    }
  }
  return workingLines.join("\n");
}

function applyTextBatchOps(
  workingNormalized: string,
  textOps: Array<{ opIndex: number; op: BatchEditOp }>,
  failures: string[]
): { workingNormalized: string; replacementsCount: number; lastStrategy?: SurgicalMatchStrategy } {
  let current = workingNormalized;
  let count = 0;
  let lastStrategy: SurgicalMatchStrategy | undefined;

  for (const { opIndex, op } of textOps) {
    const target = typeof op?.target === "string" ? op.target : "";
    const replacement = typeof op?.replacement === "string" ? op.replacement : "";
    if (!target) {
      failures.push(`Edit #${opIndex + 1}: target text (or start_anchor/insert_after) cannot be empty.`);
      continue;
    }
    const attempt = attemptSurgicalMatchWithPrefixFallback(
      current,
      target.replace(/\r\n/g, "\n"),
      replacement.replace(/\r\n/g, "\n"),
      Boolean(op?.replaceAll)
    );
    if (!attempt.ok) {
      failures.push(`Edit #${opIndex + 1}: ${attempt.error || "Target text not found in file."}`);
      continue;
    }
    current = attempt.nextNormalized;
    count += attempt.replacementsCount;
    lastStrategy = attempt.matchStrategy;
  }
  return { workingNormalized: current, replacementsCount: count, lastStrategy };
}

function partitionBatchEdits(
  edits: BatchEditOp[],
  origLines: string[],
  failures: string[]
): { hashOps: ResolvedHashOp[]; textOps: Array<{ opIndex: number; op: BatchEditOp }> } {
  const hashOps: ResolvedHashOp[] = [];
  const textOps: Array<{ opIndex: number; op: BatchEditOp }> = [];
  for (let i = 0; i < edits.length; i++) {
    const op = edits[i];
    const hasAnchor = (typeof op?.start_anchor === "string" && op.start_anchor.trim())
      || (typeof op?.insert_after === "string" && op.insert_after.trim());
    if (hasAnchor) {
      const parsed = parseSingleHashOp(i, op, origLines);
      if (parsed.ok) hashOps.push(parsed.resolved);
      else failures.push(parsed.error);
    } else {
      textOps.push({ opIndex: i, op });
    }
  }
  return { hashOps, textOps };
}

export function editLocalFileBatch(
  rawPath: string,
  edits: BatchEditOp[],
  cwd: string,
  options?: { expectedBase?: ExpectedFileBase }
): {
  ok: boolean;
  conflict?: boolean;
  resolvedPath: string;
  originalContent: string;
  proposedContent: string;
  replacementsCount: number;
  appliedEdits: number;
  matchStrategy?: SurgicalMatchStrategy | "hash_anchor";
  editPreview?: string;
  error?: string;
} {
  const read = readEditableLocalFile(rawPath, cwd, options?.expectedBase);
  if (!read.ok) {
    return {
      ok: false,
      ...(read.conflict ? { conflict: true } : {}),
      resolvedPath: read.resolvedPath,
      originalContent: "",
      proposedContent: "",
      replacementsCount: 0,
      appliedEdits: 0,
      error: read.error,
    };
  }
  if (!Array.isArray(edits) || edits.length === 0) {
    return { ok: false, resolvedPath: read.resolvedPath, originalContent: "", proposedContent: "", replacementsCount: 0, appliedEdits: 0, error: "Edits list cannot be empty." };
  }

  const { resolvedPath, originalContent, baseHash } = read;
  const hasCrlf = originalContent.includes("\r\n");
  let workingNormalized = originalContent.replace(/\r\n/g, "\n");
  const origLines = workingNormalized.split("\n");
  const failures: string[] = [];
  const { hashOps, textOps } = partitionBatchEdits(edits, origLines, failures);

  if (hashOps.length > 1 && failures.length === 0) validateHashOpOverlaps(hashOps, failures);

  let totalReplacements = 0;
  let lastStrategy: SurgicalMatchStrategy | "hash_anchor" = "exact";
  if (hashOps.length > 0 && failures.length === 0) {
    workingNormalized = applyHashOpsBottomUp(origLines, hashOps);
    totalReplacements += hashOps.length;
    lastStrategy = "hash_anchor";
  }

  const textRes = applyTextBatchOps(workingNormalized, textOps, failures);
  workingNormalized = textRes.workingNormalized;
  totalReplacements += textRes.replacementsCount;
  if (textRes.lastStrategy) lastStrategy = textRes.lastStrategy;

  if (failures.length > 0) {
    return {
      ok: false, resolvedPath, originalContent, proposedContent: originalContent,
      replacementsCount: 0, appliedEdits: 0,
      error: `Atomic batch edit aborted (0 changes written):\n- ${failures.join("\n- ")}`,
    };
  }

  const proposedContent = hasCrlf ? workingNormalized.replace(/\n/g, "\r\n") : workingNormalized;
  const writeBase: ExpectedFileBase = options?.expectedBase ?? { existed: true, hash: baseHash };
  try {
    writeFileAtomicSync(resolvedPath, proposedContent, { expectedBase: writeBase });
  } catch (err) {
    const isConflict = err instanceof AtomicWriteConflictError;
    return {
      ok: false,
      ...(isConflict ? { conflict: true } : {}),
      resolvedPath,
      originalContent,
      proposedContent: originalContent,
      replacementsCount: 0,
      appliedEdits: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  invalidateLocalFileReadCache(resolvedPath);
  return {
    ok: true, resolvedPath, originalContent, proposedContent,
    replacementsCount: totalReplacements, appliedEdits: edits.length,
    matchStrategy: lastStrategy, editPreview: computeEditContextSnippet(originalContent, proposedContent),
  };
}
