import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import {
  formatFileWithHashAnchors,
  invalidateLocalFileReadCache,
  resolveLocalPath,
} from "@/lib/local-fs";
import {
  AtomicWriteConflictError,
  writeFileAtomicSync,
  type ExpectedFileBase,
} from "@/lib/local-fs/atomic-write";

export type SurgicalMatchStrategy = "exact" | "line_trimmed" | "block_anchor";

export const LINE_PREFIX_RE = /^\s*\d+(?:#[0-9a-f]{3})?:\s?/i;

export function computeEditContextSnippet(originalContent: string, proposedContent: string): string | undefined {
  const a = originalContent.replace(/\r\n/g, "\n").split("\n");
  const b = proposedContent.replace(/\r\n/g, "\n").split("\n");
  let firstDiff = 0;
  const minLen = Math.min(a.length, b.length);
  while (firstDiff < minLen && a[firstDiff] === b[firstDiff]) firstDiff += 1;
  if (firstDiff === minLen && a.length === b.length) return undefined;
  const startLine = Math.max(1, firstDiff - 2);
  const endLine = Math.min(b.length, firstDiff + 8);
  return formatFileWithHashAnchors(proposedContent, startLine, endLine, { includeHeader: true });
}

export function readEditableLocalFile(
  rawPath: string,
  cwd: string,
  expectedBase?: ExpectedFileBase
):
  | { ok: true; resolvedPath: string; originalContent: string; baseHash: string }
  | { ok: false; resolvedPath: string; error: string; conflict?: boolean } {
  const resolvedPath = resolveLocalPath(rawPath, cwd);
  if (!rawPath || !rawPath.trim()) {
    return { ok: false, resolvedPath, error: "Missing required 'path' parameter. Specify the exact file path to edit." };
  }
  if (!fs.existsSync(resolvedPath)) {
    return { ok: false, resolvedPath, error: `File does not exist: ${resolvedPath}`, ...(expectedBase?.existed ? { conflict: true } : {}) };
  }
  try {
    const lstat = fs.lstatSync(resolvedPath);
    if (lstat.isSymbolicLink()) {
      return { ok: false, resolvedPath, conflict: true, error: `Refused to edit symlink: ${resolvedPath}` };
    }
    if (lstat.isDirectory()) {
      return { ok: false, resolvedPath, error: `Path is a directory, not a file: ${resolvedPath}. Specify an exact file path.` };
    }
    const rawBuf = fs.readFileSync(resolvedPath);
    if (
      (rawBuf.length >= 2 &&
        ((rawBuf[0] === 0xff && rawBuf[1] === 0xfe) || (rawBuf[0] === 0xfe && rawBuf[1] === 0xff))) ||
      rawBuf.subarray(0, Math.min(rawBuf.length, 8192)).includes(0)
    ) {
      return {
        ok: false,
        resolvedPath,
        error: `Refused text edit on binary or unsupported-encoding file: ${resolvedPath}`,
      };
    }
    const baseHash = crypto.createHash("sha256").update(rawBuf).digest("hex");
    if (expectedBase && (!expectedBase.existed || baseHash !== expectedBase.hash)) {
      return {
        ok: false,
        resolvedPath,
        conflict: true,
        error: "File changed externally after checkpoint snapshot was captured; re-read before editing.",
      };
    }
    return { ok: true, resolvedPath, originalContent: rawBuf.toString("utf8"), baseHash };
  } catch (err) {
    return {
      ok: false,
      resolvedPath,
      error: `Failed to read file '${resolvedPath}': ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function getLeadingIndent(line: string): string {
  const m = /^[ \t]*/.exec(line);
  return m ? m[0] : "";
}

function reindentReplacementLines(replLines: string[], targetFirstLine: string, matchedFirstLine: string): string[] {
  const targetIndent = getLeadingIndent(targetFirstLine);
  const matchIndent = getLeadingIndent(matchedFirstLine);
  if (targetIndent === matchIndent) return replLines;
  return replLines.map((line) => {
    if (!line.trim()) return line;
    if (targetIndent && line.startsWith(targetIndent)) return `${matchIndent}${line.slice(targetIndent.length)}`;
    if (!targetIndent && matchIndent) return `${matchIndent}${line}`;
    return line;
  });
}

function replaceSpanInLines(origLines: string[], startIdx: number, targetLines: string[], replLines: string[]): string[] {
  const adjusted = reindentReplacementLines(replLines, targetLines[0] ?? "", origLines[startIdx] ?? "");
  return [...origLines.slice(0, startIdx), ...adjusted, ...origLines.slice(startIdx + targetLines.length)];
}

function matchLineTrimmed(
  origLines: string[],
  targetLines: string[],
  replLines: string[],
  replaceAll: boolean
): { ok: true; nextNormalized: string; replacementsCount: number; matchStrategy: SurgicalMatchStrategy } | { ok: false; error?: string } {
  if (targetLines.length === 0 || origLines.length < targetLines.length) return { ok: false };
  const starts: number[] = [];
  for (let i = 0; i <= origLines.length - targetLines.length; i++) {
    let matched = true;
    for (let k = 0; k < targetLines.length; k++) {
      if (origLines[i + k].trim() !== targetLines[k].trim()) {
        matched = false;
        break;
      }
    }
    if (matched) starts.push(i);
  }
  if (starts.length === 0) return { ok: false };
  if (starts.length > 1 && !replaceAll) {
    return {
      ok: false,
      error: `Target text matched ${starts.length} times (trimmed). Include more surrounding context lines to make it unique, or set replace_all=true.`,
    };
  }
  let nextLines = [...origLines];
  const applyStarts = replaceAll ? [...starts].reverse() : [starts[0]];
  for (const s of applyStarts) nextLines = replaceSpanInLines(nextLines, s, targetLines, replLines);
  return { ok: true, nextNormalized: nextLines.join("\n"), replacementsCount: applyStarts.length, matchStrategy: "line_trimmed" };
}

function matchBlockAnchor(
  origLines: string[],
  targetLines: string[],
  replLines: string[],
  replaceAll: boolean
): { ok: true; nextNormalized: string; replacementsCount: number; matchStrategy: SurgicalMatchStrategy } | { ok: false } {
  if (targetLines.length < 3 || replaceAll || origLines.length < targetLines.length) return { ok: false };
  const firstTrim = targetLines[0].trim();
  const lastTrim = targetLines[targetLines.length - 1].trim();
  if (!firstTrim || !lastTrim) return { ok: false };

  const candidates: number[] = [];
  const middleCount = targetLines.length - 2;
  for (let i = 0; i <= origLines.length - targetLines.length; i++) {
    if (origLines[i].trim() !== firstTrim || origLines[i + targetLines.length - 1].trim() !== lastTrim) continue;
    let middleMatched = 0;
    for (let k = 1; k <= middleCount; k++) {
      if (origLines[i + k].trim() === targetLines[k].trim()) middleMatched += 1;
    }
    const similarity = middleCount > 0 ? middleMatched / middleCount : 1;
    if (similarity >= 0.6) candidates.push(i);
  }
  if (candidates.length !== 1) return { ok: false };
  const nextLines = replaceSpanInLines(origLines, candidates[0], targetLines, replLines);
  return { ok: true, nextNormalized: nextLines.join("\n"), replacementsCount: 1, matchStrategy: "block_anchor" };
}

export function attemptSurgicalMatch(
  normalizedOrig: string,
  normalizedTarget: string,
  normalizedRepl: string,
  replaceAll: boolean
): { ok: true; nextNormalized: string; replacementsCount: number; matchStrategy: SurgicalMatchStrategy } | { ok: false; error?: string } {
  const exactOccurrences = normalizedOrig.split(normalizedTarget).length - 1;
  if (exactOccurrences > 0) {
    if (exactOccurrences > 1 && !replaceAll) {
      return {
        ok: false,
        error: `Target text matched ${exactOccurrences} times. Include more surrounding context lines to make it unique, or set replace_all=true.`,
      };
    }
    const nextNormalized = replaceAll
      ? normalizedOrig.split(normalizedTarget).join(normalizedRepl)
      : normalizedOrig.replace(normalizedTarget, normalizedRepl);
    return { ok: true, nextNormalized, replacementsCount: replaceAll ? exactOccurrences : 1, matchStrategy: "exact" };
  }

  const origLines = normalizedOrig.split("\n");
  const targetLines = normalizedTarget.split("\n");
  const replLines = normalizedRepl.split("\n");

  const trimmed = matchLineTrimmed(origLines, targetLines, replLines, replaceAll);
  if (trimmed.ok || trimmed.error) return trimmed;

  return matchBlockAnchor(origLines, targetLines, replLines, replaceAll);
}

export function attemptSurgicalMatchWithPrefixFallback(
  normalizedOrig: string,
  normalizedTarget: string,
  normalizedRepl: string,
  replaceAll: boolean
) {
  const direct = attemptSurgicalMatch(normalizedOrig, normalizedTarget, normalizedRepl, replaceAll);
  if (direct.ok || direct.error) return direct;

  const targetLines = normalizedTarget.split("\n");
  if (targetLines.length === 0 || !targetLines.every((line) => !line.trim() || LINE_PREFIX_RE.test(line))) {
    return direct;
  }
  const strippedTarget = targetLines.map((line) => line.replace(LINE_PREFIX_RE, "")).join("\n");
  const strippedRepl = normalizedRepl.split("\n").map((line) => line.replace(LINE_PREFIX_RE, "")).join("\n");
  return attemptSurgicalMatch(normalizedOrig, strippedTarget, strippedRepl, replaceAll);
}

export function buildMismatchContextSnippet(
  normalizedOriginal: string,
  normalizedTarget: string,
  windowLines = 10
): string | undefined {
  const fileLines = normalizedOriginal.split("\n");
  if (fileLines.length === 0) return undefined;
  const targetTokens = new Set(
    normalizedTarget
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((t) => t.length >= 3)
  );
  if (targetTokens.size === 0) return undefined;

  let bestIdx = -1;
  let bestScore = 0;
  for (let i = 0; i < fileLines.length; i += 1) {
    const lineTokens = fileLines[i]
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((t) => t.length >= 3);
    if (lineTokens.length === 0) continue;
    let score = 0;
    for (const tok of lineTokens) {
      if (targetTokens.has(tok)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  if (bestIdx < 0 || bestScore === 0) return undefined;
  const half = Math.floor(windowLines / 2);
  const start = Math.max(0, bestIdx - half);
  const end = Math.min(fileLines.length, start + windowLines);
  return fileLines
    .slice(start, end)
    .map((line, offset) => `${start + offset + 1}: ${line}`)
    .join("\n");
}

export function editLocalFileSurgical(
  rawPath: string,
  target: string,
  replacement: string,
  cwd: string,
  replaceAllOrOptions: boolean | { replaceAll?: boolean; expectedBase?: ExpectedFileBase } = false
): {
  ok: boolean;
  conflict?: boolean;
  resolvedPath: string;
  originalContent: string;
  proposedContent: string;
  replacementsCount: number;
  matchStrategy?: SurgicalMatchStrategy;
  editPreview?: string;
  mismatchContext?: string;
  error?: string;
} {
  const replaceAll = typeof replaceAllOrOptions === "boolean" ? replaceAllOrOptions : Boolean(replaceAllOrOptions.replaceAll);
  const expectedBase = typeof replaceAllOrOptions === "object" ? replaceAllOrOptions.expectedBase : undefined;
  const read = readEditableLocalFile(rawPath, cwd, expectedBase);
  if (!read.ok) {
    return {
      ok: false,
      ...(read.conflict ? { conflict: true } : {}),
      resolvedPath: read.resolvedPath,
      originalContent: "",
      proposedContent: "",
      replacementsCount: 0,
      error: read.error,
    };
  }
  if (!target) {
    return { ok: false, resolvedPath: read.resolvedPath, originalContent: "", proposedContent: "", replacementsCount: 0, error: "Target text cannot be empty." };
  }

  const { resolvedPath, originalContent, baseHash } = read;
  const hasCrlf = originalContent.includes("\r\n");
  const attempt = attemptSurgicalMatchWithPrefixFallback(
    originalContent.replace(/\r\n/g, "\n"),
    target.replace(/\r\n/g, "\n"),
    replacement.replace(/\r\n/g, "\n"),
    replaceAll
  );

  if (attempt.ok) {
    const proposedContent = hasCrlf ? attempt.nextNormalized.replace(/\n/g, "\r\n") : attempt.nextNormalized;
    const writeBase: ExpectedFileBase = expectedBase ?? { existed: true, hash: baseHash };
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
        error: err instanceof Error ? err.message : String(err),
      };
    }
    invalidateLocalFileReadCache(resolvedPath);
    return {
      ok: true,
      resolvedPath,
      originalContent,
      proposedContent,
      replacementsCount: attempt.replacementsCount,
      matchStrategy: attempt.matchStrategy,
      editPreview: computeEditContextSnippet(originalContent, proposedContent),
    };
  }

  const mismatchContext = buildMismatchContextSnippet(
    originalContent.replace(/\r\n/g, "\n"),
    target.replace(/\r\n/g, "\n"),
    10
  );
  return {
    ok: false,
    resolvedPath,
    originalContent,
    proposedContent: originalContent,
    replacementsCount: 0,
    ...(mismatchContext ? { mismatchContext } : {}),
    error: attempt.error || "Target text not found in file. Read the file first and copy the exact lines including indentation.",
  };
}
