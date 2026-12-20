import "server-only";
import fs from "node:fs";
import {
  formatFileWithHashAnchors,
  invalidateLocalFileReadCache,
  resolveLocalPath,
} from "@/lib/local-fs";
import { writeFileAtomicSync } from "@/lib/local-fs/atomic-write";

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
  cwd: string
): { ok: true; resolvedPath: string; originalContent: string } | { ok: false; resolvedPath: string; error: string } {
  const resolvedPath = resolveLocalPath(rawPath, cwd);
  if (!rawPath || !rawPath.trim()) {
    return { ok: false, resolvedPath, error: "Missing required 'path' parameter. Specify the exact file path to edit." };
  }
  if (!fs.existsSync(resolvedPath)) {
    return { ok: false, resolvedPath, error: `File does not exist: ${resolvedPath}` };
  }
  try {
    if (fs.statSync(resolvedPath).isDirectory()) {
      return { ok: false, resolvedPath, error: `Path is a directory, not a file: ${resolvedPath}. Specify an exact file path.` };
    }
    return { ok: true, resolvedPath, originalContent: fs.readFileSync(resolvedPath, "utf8") };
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

export function editLocalFileSurgical(
  rawPath: string,
  target: string,
  replacement: string,
  cwd: string,
  replaceAll = false
): {
  ok: boolean;
  resolvedPath: string;
  originalContent: string;
  proposedContent: string;
  replacementsCount: number;
  matchStrategy?: SurgicalMatchStrategy;
  editPreview?: string;
  error?: string;
} {
  const read = readEditableLocalFile(rawPath, cwd);
  if (!read.ok) {
    return { ok: false, resolvedPath: read.resolvedPath, originalContent: "", proposedContent: "", replacementsCount: 0, error: read.error };
  }
  if (!target) {
    return { ok: false, resolvedPath: read.resolvedPath, originalContent: "", proposedContent: "", replacementsCount: 0, error: "Target text cannot be empty." };
  }

  const { resolvedPath, originalContent } = read;
  const hasCrlf = originalContent.includes("\r\n");
  const attempt = attemptSurgicalMatchWithPrefixFallback(
    originalContent.replace(/\r\n/g, "\n"),
    target.replace(/\r\n/g, "\n"),
    replacement.replace(/\r\n/g, "\n"),
    replaceAll
  );

  if (attempt.ok) {
    const proposedContent = hasCrlf ? attempt.nextNormalized.replace(/\n/g, "\r\n") : attempt.nextNormalized;
    writeFileAtomicSync(resolvedPath, proposedContent);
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

  return {
    ok: false,
    resolvedPath,
    originalContent,
    proposedContent: originalContent,
    replacementsCount: 0,
    error: attempt.error || "Target text not found in file. Read the file first and copy the exact lines including indentation.",
  };
}
