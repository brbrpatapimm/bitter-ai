import "server-only";
import {
  fingerprintFileOnDisk,
  isBuildOrTestArtifactPath,
  parsePorcelainZ,
  readHeadBlobFingerprint,
  runGitSync,
} from "./baseline";
import type { WorktreeDelta, WorkspaceFileFingerprint, WorkspaceStartManifest } from "./types";

interface DiffAccumulator {
  changedFiles: string[];
  deletedFiles: string[];
  artifactFiles: string[];
  fileContents: Map<string, Buffer>;
  deletedHashes: Map<string, string>;
  createdHashes: Map<string, string>;
  diffInsertions: number;
  diffDeletions: number;
  diffSnippets: string[];
}

function isBinaryBuf(buf: Buffer | null): boolean {
  if (!buf) return false;
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function estimateLineStats(beforeBuf: Buffer | null, afterBuf: Buffer | null): { ins: number; del: number } {
  if (isBinaryBuf(beforeBuf) || isBinaryBuf(afterBuf)) {
    return { ins: afterBuf ? 1 : 0, del: beforeBuf ? 1 : 0 };
  }
  const beforeLines = beforeBuf ? beforeBuf.toString("utf8").split(/\r?\n/) : [];
  const afterLines = afterBuf ? afterBuf.toString("utf8").split(/\r?\n/) : [];
  const beforeSet = new Map<string, number>();
  for (const line of beforeLines) beforeSet.set(line, (beforeSet.get(line) ?? 0) + 1);
  let matched = 0;
  for (const line of afterLines) {
    const rem = beforeSet.get(line) ?? 0;
    if (rem > 0) { matched += 1; beforeSet.set(line, rem - 1); }
  }
  return { ins: Math.max(0, afterLines.length - matched), del: Math.max(0, beforeLines.length - matched) };
}

function buildCompactFileDiff(rel: string, beforeBuf: Buffer | null, afterBuf: Buffer | null): string {
  if (isBinaryBuf(beforeBuf) || isBinaryBuf(afterBuf)) {
    return `--- a/${rel}\n+++ b/${rel}\nBinary files differ`;
  }
  const oldLines = beforeBuf ? beforeBuf.toString("utf8").split(/\r?\n/).slice(0, 40) : [];
  const newLines = afterBuf ? afterBuf.toString("utf8").split(/\r?\n/).slice(0, 40) : [];
  const removed = oldLines.filter((l) => !newLines.includes(l)).slice(0, 15).map((l) => `-${l}`);
  const added = newLines.filter((l) => !oldLines.includes(l)).slice(0, 15).map((l) => `+${l}`);
  return [`--- a/${rel}`, `+++ b/${rel}`, ...removed, ...added].join("\n");
}

function detectCandidateRenames(
  deletedHashes: Map<string, string>,
  createdHashes: Map<string, string>
): Array<{ from: string; to: string }> {
  const renamedFiles: Array<{ from: string; to: string }> = [];
  const matchedTo = new Set<string>();
  for (const [fromPath, dHash] of deletedHashes.entries()) {
    for (const [toPath, cHash] of createdHashes.entries()) {
      if (dHash === cHash && !matchedTo.has(toPath)) {
        renamedFiles.push({ from: fromPath, to: toPath });
        matchedTo.add(toPath);
        break;
      }
    }
  }
  return renamedFiles;
}

function recordBaselinePathDiff(params: {
  rel: string;
  wtRoot: string;
  headOid: string;
  baselineOverlay: Map<string, WorkspaceFileFingerprint>;
  startManifest?: WorkspaceStartManifest;
  acc: DiffAccumulator;
}): void {
  const { rel, wtRoot, headOid, baselineOverlay, startManifest, acc } = params;
  const baseEntry = baselineOverlay.get(rel);
  const headBlob = baseEntry ? null : readHeadBlobFingerprint(wtRoot, headOid, rel);
  const baseFp = baseEntry ?? headBlob!.fp;
  const baseBuf = baseEntry ? (startManifest?.startContents.get(rel) ?? null) : headBlob!.buf;
  const cur = fingerprintFileOnDisk(wtRoot, rel);
  if (cur.fp.existed === baseFp.existed && (!cur.fp.existed || cur.fp.hash === baseFp.hash)) return;

  if (isBuildOrTestArtifactPath(rel)) { acc.artifactFiles.push(rel); return; }
  if (!cur.fp.existed) {
    acc.deletedFiles.push(rel);
    if (baseFp.hash) acc.deletedHashes.set(rel, baseFp.hash);
    acc.diffDeletions += estimateLineStats(baseBuf, null).del;
    acc.diffSnippets.push(buildCompactFileDiff(rel, baseBuf, null));
    return;
  }
  if (!cur.fp.isSymlink && cur.buf) {
    acc.changedFiles.push(rel);
    acc.fileContents.set(rel, cur.buf);
    if (!baseFp.existed && cur.fp.hash) acc.createdHashes.set(rel, cur.fp.hash);
    const st = estimateLineStats(baseBuf, cur.buf);
    acc.diffInsertions += st.ins;
    acc.diffDeletions += st.del;
    acc.diffSnippets.push(buildCompactFileDiff(rel, baseBuf, cur.buf));
  }
}

export function diffWorktreeAgainstBaseline(
  wtRoot: string,
  baselineOverlay: Map<string, WorkspaceFileFingerprint>,
  headOid: string,
  startManifest?: WorkspaceStartManifest
): WorktreeDelta {
  const acc: DiffAccumulator = {
    changedFiles: [], deletedFiles: [], artifactFiles: [],
    fileContents: new Map(), deletedHashes: new Map(), createdHashes: new Map(),
    diffInsertions: 0, diffDeletions: 0, diffSnippets: [],
  };
  const candidatePaths = new Set<string>(baselineOverlay.keys());
  const statusRes = runGitSync(["status", "--porcelain=v1", "-z", "-uall"], wtRoot);
  if (statusRes.ok) {
    for (const e of parsePorcelainZ(statusRes.stdout)) {
      candidatePaths.add(e.relPath);
      if (e.origPath) candidatePaths.add(e.origPath);
    }
  }
  for (const rel of Array.from(candidatePaths).sort()) {
    recordBaselinePathDiff({ rel, wtRoot, headOid, baselineOverlay, startManifest, acc });
  }
  return {
    changedFiles: acc.changedFiles, deletedFiles: acc.deletedFiles,
    renamedFiles: detectCandidateRenames(acc.deletedHashes, acc.createdHashes),
    artifactFiles: acc.artifactFiles, diffInsertions: acc.diffInsertions,
    diffDeletions: acc.diffDeletions, diffLines: acc.diffInsertions + acc.diffDeletions,
    diffText: acc.diffSnippets.join("\n\n").slice(0, 6_000),
    fileContents: acc.fileContents,
  };
}
