import "server-only";
import {
  executeLocalShellCommand, formatFileWithHashAnchors, listLocalEntries,
  readLocalFile, resolveLocalPath, writeLocalFile,
} from "@/lib/local-fs";
import { AtomicWriteConflictError, type ExpectedFileBase } from "@/lib/local-fs/atomic-write";
import fs from "node:fs";
import { validateDestructiveOverwrite } from "@/lib/bitter-guards";
import {
  completeFileCheckpointSnapshot, markFileCheckpointFailed, recordFileCheckpointSnapshot,
  type CheckpointOwner,
} from "@/lib/checkpoints";
import {
  buildDependencyGraph, editLocalFileBatch, editLocalFileSurgical,
  findSymbolInWorkspace, searchCodeInWorkspace,
} from "@/lib/code-intel";
import {
  findSymbolCallers, generateRepoMap, readSymbolSource, reindexFileInCodeGraph,
} from "@/lib/code-graph";
import { getFileDiagnostics, invalidateDiagnosticsCache } from "@/lib/lsp-diagnostics";
import { queryLspSymbol } from "@/lib/lsp-engine";
import { semanticCodeSearch } from "@/lib/semantic-code-search";
import { runGitInspect, runProjectVerification } from "@/lib/project-intel";
import { evaluateLocalCommandPolicy } from "@/lib/command-policy";
import { runDeepResearch } from "@/lib/deep-research";
import { scanProposedCodeQuality } from "@/lib/code-quality";
import { runWebSearch, scrapeWebUrl } from "@/lib/web-tools";
import { isTargetPermittedByScope } from "@/lib/subagents/delegation";
import { evaluateDeterministicActionPolicy } from "@/lib/workforce/action-reviewer";

export interface SubagentToolContext {
  canUseLocalFs: boolean;
  canWrite: boolean;
  canVerify: boolean;
  localCwd: string;
  fileMap: Map<string, string>;
  role: string;
  subCheckpointId: string;
  checkpointOwner?: CheckpointOwner;
  allowedTargets?: string[];
  forbiddenTargets?: string[];
  signal?: AbortSignal;
  onStepLabel?: (label: string) => void;
  onFileEdited: () => void;
  onProjectVerified: () => void;
}

type ToolHandler = (args: Record<string, unknown>, ctx: SubagentToolContext) => Promise<string> | string;

const optStr = (v: unknown) => (typeof v === "string" ? v : undefined);
const optNum = (v: unknown) => (typeof v === "number" ? v : undefined);

function execReadFile(args: Record<string, unknown>, ctx: SubagentToolContext): string {
  const p = String(args.path ?? "");
  const startLine = optNum(args.start_line);
  const endLine = optNum(args.end_line);
  ctx.onStepLabel?.(`Read ${p.split(/[\\/]/).pop() || p}`);
  if (ctx.canUseLocalFs) {
    const res = readLocalFile(p, ctx.localCwd);
    const numbered = res.content ? formatFileWithHashAnchors(res.content, startLine, endLine).slice(0, 32_000) : undefined;
    return JSON.stringify({ path: res.resolvedPath, content: numbered, error: res.error });
  }
  const raw = ctx.fileMap.get(p);
  const numbered = raw !== undefined ? formatFileWithHashAnchors(raw, startLine, endLine).slice(0, 32_000) : null;
  return JSON.stringify({ path: p, content: numbered, error: ctx.fileMap.has(p) ? undefined : "File not found" });
}

const LOCAL_CODE_INTEL_HANDLERS: Record<string, ToolHandler> = {
  repo_map: (args, ctx) => {
    const res = generateRepoMap(ctx.localCwd, {
      focusQuery: optStr(args.focus_query),
      subpath: optStr(args.subpath),
      maxTokens: optNum(args.max_tokens) ?? 900,
    });
    return res.ok ? res.formattedMap : JSON.stringify(res);
  },
  find_callers: (args, ctx) =>
    JSON.stringify(findSymbolCallers(ctx.localCwd, String(args.symbol ?? ""), { fileHint: optStr(args.file_hint) })),
  read_symbol: (args, ctx) =>
    JSON.stringify(readSymbolSource(ctx.localCwd, String(args.symbol ?? ""), { fileHint: optStr(args.file_hint) })),
  lsp_query: async (args, ctx) => {
    const rawAct = String(args.action ?? "definition");
    const action = rawAct === "references" || rawAct === "hover" || rawAct === "diagnostics" ? rawAct : "definition";
    return JSON.stringify(
      await queryLspSymbol({
        cwd: ctx.localCwd,
        action,
        filePath: String(args.path ?? ""),
        line: optNum(args.line),
        column: optNum(args.column),
        symbol: optStr(args.symbol),
      })
    );
  },
  semantic_code_search: (args, ctx) =>
    JSON.stringify(
      semanticCodeSearch(ctx.localCwd, String(args.query ?? ""), {
        subpath: optStr(args.subpath),
        limit: optNum(args.limit) ?? 8,
      })
    ),
  search_code: (args, ctx) =>
    JSON.stringify(
      searchCodeInWorkspace(ctx.localCwd, String(args.query ?? ""), {
        subpath: optStr(args.path),
        extension: optStr(args.extension),
        maxMatches: 40,
      })
    ),
  find_symbol: (args, ctx) => JSON.stringify(findSymbolInWorkspace(ctx.localCwd, String(args.symbol ?? ""))),
  get_dependency_graph: (args, ctx) =>
    JSON.stringify(buildDependencyGraph(ctx.localCwd, optStr(args.focus_file))),
  git_inspect: async (args, ctx) => {
    const raw = String(args.mode ?? "status");
    const mode = raw === "diff" || raw === "staged" || raw === "log" || raw === "blame" ? raw : "status";
    return JSON.stringify(await runGitInspect(ctx.localCwd, mode, optStr(args.target)));
  },
};

function mapBatchEditItem(item: unknown) {
  const rec = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
  const sAnc = String(rec.start_anchor ?? rec.startAnchor ?? "").trim();
  const eAnc = String(rec.end_anchor ?? rec.endAnchor ?? "").trim();
  const insAnc = String(rec.insert_after ?? rec.insertAfter ?? "").trim();
  return {
    ...(sAnc ? { start_anchor: sAnc } : {}),
    ...(eAnc ? { end_anchor: eAnc } : {}),
    ...(insAnc ? { insert_after: insAnc } : {}),
    target: String(rec.target ?? rec.old_string ?? ""),
    replacement: String(rec.replacement ?? rec.new_string ?? ""),
    replaceAll: Boolean(rec.replace_all ?? rec.replaceAll),
  };
}

function applySubagentEdit(
  p: string,
  args: Record<string, unknown>,
  localCwd: string,
  expectedBase?: ExpectedFileBase
) {
  const opts = expectedBase ? { expectedBase } : undefined;
  const rawEdits = Array.isArray(args.edits) ? args.edits : null;
  if (rawEdits && rawEdits.length > 0) return editLocalFileBatch(p, rawEdits.map(mapBatchEditItem), localCwd, opts);

  const startAnchor = String(args.start_anchor ?? args.startAnchor ?? "").trim();
  const endAnchor = String(args.end_anchor ?? args.endAnchor ?? "").trim();
  const insertAfter = String(args.insert_after ?? args.insertAfter ?? "").trim();
  if (startAnchor || insertAfter) {
    return editLocalFileBatch(
      p,
      [
        {
          ...(startAnchor ? { start_anchor: startAnchor } : {}),
          ...(endAnchor ? { end_anchor: endAnchor } : {}),
          ...(insertAfter ? { insert_after: insertAfter } : {}),
          replacement: String(args.replacement ?? ""),
        },
      ],
      localCwd,
      opts
    );
  }
  return editLocalFileSurgical(p, String(args.target ?? ""), String(args.replacement ?? ""), localCwd, {
    replaceAll: Boolean(args.replace_all),
    expectedBase,
  });
}

function blockedCheckpointResponse(targetPath: string, reason?: string, isWrite = false): string {
  return JSON.stringify({
    ...(isWrite ? { ok: false, blocked: true } : { applied: false }),
    path: targetPath, checkpointBlocked: true, checkpointReason: reason ?? "snapshot_unavailable",
    error: `Blocked ${isWrite ? "write" : "edit"} because a recoverable checkpoint snapshot could not be recorded (${reason ?? "unknown"}).`,
  });
}

function canProceedWithSnapshot(snap: { recorded: boolean; reason?: string; backupValid?: boolean }): boolean {
  return snap.recorded || (snap.reason === "already_snapshotted" && snap.backupValid !== false);
}

function toExpectedBase(snap: { validatedBaseExisted?: boolean; validatedBaseHash?: string | null }): ExpectedFileBase | undefined {
  return typeof snap.validatedBaseExisted === "boolean"
    ? { existed: snap.validatedBaseExisted, hash: snap.validatedBaseHash ?? null }
    : undefined;
}

async function formatSubagentPostWrite(targetPath: string, content: string, ctx: SubagentToolContext) {
  ctx.onFileEdited();
  invalidateDiagnosticsCache(targetPath, ctx.localCwd);
  reindexFileInCodeGraph(ctx.localCwd, targetPath);
  const qualityWarnings = scanProposedCodeQuality(targetPath, content);
  const diag = await getFileDiagnostics(targetPath, ctx.localCwd);
  return {
    ...(qualityWarnings.length > 0 ? { qualityWarnings } : {}),
    ...(diag.diagnostics.length > 0 ? { diagnostics: diag.diagnostics, diagnosticsSummary: diag.summary } : {}),
  };
}

async function execEditFileTool(args: Record<string, unknown>, ctx: SubagentToolContext): Promise<string> {
  const p = String(args.path ?? "");
  ctx.onStepLabel?.(`Edit ${p.split(/[\\/]/).pop() || p}`);
  const detPolicy = evaluateDeterministicActionPolicy({
    ownerId: ctx.subCheckpointId || "local",
    workspaceRoot: ctx.localCwd,
    origin: "subagent",
    actorId: ctx.role,
    tool: "edit_file",
    capability: "write",
    targetPath: p,
    args,
    targetSha: "HEAD",
    impactSummary: `Edit ${p}`,
    allowedTargets: ctx.allowedTargets,
    forbiddenTargets: ctx.forbiddenTargets,
  });
  if (detPolicy.decision === "deny") {
    return JSON.stringify({ applied: false, blocked: true, path: p, error: detPolicy.reasonDetail });
  }
  const scopeCheck = isTargetPermittedByScope({
    targetPath: p,
    localCwd: ctx.localCwd,
    allowedTargets: ctx.allowedTargets,
    forbiddenTargets: ctx.forbiddenTargets,
  });
  if (!scopeCheck.allowed) {
    return JSON.stringify({ applied: false, blocked: true, path: p, error: scopeCheck.reason });
  }
  const resolvedTarget = resolveLocalPath(p, ctx.localCwd);
  const cpOpts = { checkpointId: ctx.subCheckpointId, owner: ctx.checkpointOwner, cwd: ctx.localCwd, operation: "edit" as const };
  const snapshot = await recordFileCheckpointSnapshot({ ...cpOpts, targetPath: resolvedTarget, label: `Sub-agent (${ctx.role}) snapshot` });
  if (!canProceedWithSnapshot(snapshot)) return blockedCheckpointResponse(resolvedTarget, snapshot.reason);

  const res = applySubagentEdit(p, args, ctx.localCwd, toExpectedBase(snapshot));
  if (res.ok) {
    const completion = await completeFileCheckpointSnapshot({
      ...cpOpts, targetPath: res.resolvedPath, operationId: snapshot.operationId, expectedAfterContent: res.proposedContent,
    });
    if (!completion.completed) {
      return JSON.stringify({
        applied: false, conflict: true, path: res.resolvedPath,
        error: `File was modified externally after edit (${completion.reason ?? "checkpoint_conflict"}); preserved external version as conflict.`,
      });
    }
    const post = await formatSubagentPostWrite(res.resolvedPath, res.proposedContent, ctx);
    return JSON.stringify({ applied: true, path: res.resolvedPath, replacementsCount: res.replacementsCount, ...post });
  }
  await markFileCheckpointFailed({ ...cpOpts, targetPath: resolvedTarget, operationId: snapshot.operationId, reason: res.error ?? "edit_failed" });
  return JSON.stringify({
    applied: false, path: res.resolvedPath, replacementsCount: res.replacementsCount, error: res.error,
    ...(res.conflict ? { conflict: true } : {}),
  });
}

async function execWriteFileTool(args: Record<string, unknown>, ctx: SubagentToolContext): Promise<string> {
  const p = String(args.path ?? "");
  const content = String(args.content ?? "");
  ctx.onStepLabel?.(`Write ${p.split(/[\\/]/).pop() || p}`);
  const detPolicy = evaluateDeterministicActionPolicy({
    ownerId: ctx.subCheckpointId || "local",
    workspaceRoot: ctx.localCwd,
    origin: "subagent",
    actorId: ctx.role,
    tool: "write_file",
    capability: "write",
    targetPath: p,
    args: { path: p },
    targetSha: "HEAD",
    impactSummary: `Write ${p}`,
    allowedTargets: ctx.allowedTargets,
    forbiddenTargets: ctx.forbiddenTargets,
  });
  if (detPolicy.decision === "deny") {
    return JSON.stringify({ ok: false, blocked: true, path: p, error: detPolicy.reasonDetail });
  }
  const scopeCheck = isTargetPermittedByScope({
    targetPath: p,
    localCwd: ctx.localCwd,
    allowedTargets: ctx.allowedTargets,
    forbiddenTargets: ctx.forbiddenTargets,
  });
  if (!scopeCheck.allowed) {
    return JSON.stringify({ ok: false, blocked: true, path: p, error: scopeCheck.reason });
  }
  const resolvedTarget = resolveLocalPath(p, ctx.localCwd);
  const existing = readLocalFile(resolvedTarget, ctx.localCwd);
  const check = validateDestructiveOverwrite({ targetPath: resolvedTarget, existingContent: existing.content ?? "", proposedContent: content });
  if (!check.allowed) return JSON.stringify({ ok: false, blocked: true, error: check.reason });

  const cpOpts = { checkpointId: ctx.subCheckpointId, owner: ctx.checkpointOwner, cwd: ctx.localCwd, operation: (fs.existsSync(resolvedTarget) ? "edit" : "create") as "edit" | "create" };
  const snapshot = await recordFileCheckpointSnapshot({ ...cpOpts, targetPath: resolvedTarget, expectedAfterContent: content, label: `Sub-agent (${ctx.role}) snapshot` });
  if (!canProceedWithSnapshot(snapshot)) return blockedCheckpointResponse(resolvedTarget, snapshot.reason, true);

  try {
    const expectedBase = toExpectedBase(snapshot);
    const written = writeLocalFile(p, content, ctx.localCwd, expectedBase ? { expectedBase } : undefined);
    const completion = await completeFileCheckpointSnapshot({
      ...cpOpts, operation: snapshot.validatedBaseExisted ? "edit" : "create", targetPath: written, operationId: snapshot.operationId, expectedAfterContent: content,
    });
    if (!completion.completed) {
      return JSON.stringify({
        ok: false, conflict: true, path: written,
        error: `File was modified externally after write (${completion.reason ?? "checkpoint_conflict"}); preserved external version as conflict.`,
      });
    }
    const post = await formatSubagentPostWrite(written, content, ctx);
    return JSON.stringify({ ok: true, path: written, ...post });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to write file";
    await markFileCheckpointFailed({ checkpointId: ctx.subCheckpointId, owner: ctx.checkpointOwner, cwd: ctx.localCwd, targetPath: resolvedTarget, operationId: snapshot.operationId, reason: message });
    return JSON.stringify({ ok: false, ...(err instanceof AtomicWriteConflictError ? { conflict: true } : {}), error: message });
  }
}

const WEB_TOOL_HANDLERS: Record<string, ToolHandler> = {
  deep_research: async (args, ctx) => {
    const topic = String(args.topic ?? "");
    ctx.onStepLabel?.(`Deep research: ${topic.slice(0, 28)}`);
    const res = await runDeepResearch(topic, { maxSources: optNum(args.max_sources) ?? 5 });
    return JSON.stringify(
      res.ok ? { ok: true, sources: res.sources, evidence: res.evidenceBlock.slice(0, 12_000) } : { ok: false, error: res.error }
    );
  },
  web_search: async (args) => JSON.stringify(await runWebSearch(String(args.query ?? ""), optNum(args.max_results) ?? 6)),
  scrape_url: async (args) => {
    const res = await scrapeWebUrl(String(args.url ?? ""), "markdown");
    return JSON.stringify({ ...res, content: res.content?.slice(0, 12_000) });
  },
};

async function execRunVerification(args: Record<string, unknown>, ctx: SubagentToolContext): Promise<string> {
  const raw = String(args.kind ?? "auto");
  const kind = raw === "typecheck" || raw === "lint" || raw === "test" || raw === "build" ? raw : "auto";
  ctx.onStepLabel?.(`Verify (${kind})`);
  const res = await runProjectVerification(ctx.localCwd, kind);
  if (
    !ctx.signal?.aborted &&
    res.exitCode === 0 &&
    res.status === "passed" &&
    res.ok !== false &&
    !res.zeroTestsDetected
  ) {
    ctx.onProjectVerified();
  }
  return JSON.stringify(res);
}

async function execRunCommand(args: Record<string, unknown>, ctx: SubagentToolContext): Promise<string> {
  const cmd = String(args.command ?? "");
  const policy = evaluateLocalCommandPolicy(cmd);
  if (!policy.allowed) return JSON.stringify({ ok: false, blocked: true, reason: policy.reason });
  ctx.onStepLabel?.(`Run ${cmd.slice(0, 32)}`);
  return JSON.stringify(
    await executeLocalShellCommand(cmd, ctx.localCwd, ctx.signal ? { signal: ctx.signal } : undefined)
  );
}

const WRITE_TOOL_HANDLERS: Record<string, ToolHandler> = {
  edit_file: execEditFileTool,
  write_file: execWriteFileTool,
  run_command: execRunCommand,
};

export async function executeSubagentToolCall(
  name: string,
  args: Record<string, unknown>,
  ctx: SubagentToolContext
): Promise<string> {
  if (name === "list_files") {
    return ctx.canUseLocalFs
      ? JSON.stringify(listLocalEntries(optStr(args.path), ctx.localCwd))
      : JSON.stringify({ entries: Array.from(ctx.fileMap.keys()) });
  }
  if (name === "read_file") return execReadFile(args, ctx);
  if (ctx.canUseLocalFs && LOCAL_CODE_INTEL_HANDLERS[name]) return LOCAL_CODE_INTEL_HANDLERS[name](args, ctx);
  if (WEB_TOOL_HANDLERS[name]) return WEB_TOOL_HANDLERS[name](args, ctx);
  if (ctx.canWrite && WRITE_TOOL_HANDLERS[name]) return WRITE_TOOL_HANDLERS[name](args, ctx);
  if (name === "run_verification" && ctx.canVerify) return execRunVerification(args, ctx);
  return JSON.stringify({ error: `Tool ${name} not permitted in sub-agent.` });
}
