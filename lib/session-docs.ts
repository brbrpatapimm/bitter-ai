import "server-only";

import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { scanMemorySafety } from "@/lib/bitter-memory";
import { sanitizeMemoryText } from "@/lib/memory/workspace-identity";
import { getGlobalHabitsPath } from "@/lib/habits-engine";
import {
  buildDynamicSessionStateBlock,
  getSessionDocPath,
  readSessionStateDoc,
} from "@/lib/session-state-doc";
import type { TurnTraceRecord } from "@/lib/chat/turn-state";
import type { PlanStep } from "@/lib/types";
import {
  computeTaskProgress,
  type DocsSnapshot,
  type ManagedDocItem,
  type SessionDocKind,
} from "@/lib/session-docs-types";

export const MAX_MANAGED_DOC_CHARS = 60_000;
export const MAX_DYNAMIC_DOCS_CONTEXT_CHARS = 1_800;

const CHECKBOX_LINE_RE = /^(\s*[-*]\s+)\[([ xX/])\](\s+.+)$/;

const PROJECT_DOC_CANDIDATES: ReadonlyArray<{
  id: string;
  name: string;
  relPath: string;
  subtitle: string;
}> = [
  { id: "project:bitter", name: "BITTER.md", relPath: "BITTER.md", subtitle: "Project rules & instructions" },
  { id: "project:bitter_dir", name: ".bitter/BITTER.md", relPath: path.join(".bitter", "BITTER.md"), subtitle: "Workspace Bitter instructions" },
  { id: "project:agents", name: "AGENTS.md", relPath: "AGENTS.md", subtitle: "Agent workflow guide" },
  { id: "project:agent", name: "AGENT.md", relPath: "AGENT.md", subtitle: "Agent instructions" },
  { id: "project:claude", name: "CLAUDE.md", relPath: "CLAUDE.md", subtitle: "Repository instructions" },
  { id: "project:gemini", name: "GEMINI.md", relPath: "GEMINI.md", subtitle: "Repository instructions" },
  { id: "project:design", name: "DESIGN.md", relPath: "DESIGN.md", subtitle: "Design system & UI rules" },
  { id: "project:architecture", name: "ARCHITECTURE.md", relPath: "ARCHITECTURE.md", subtitle: "Architecture overview" },
];

function sanitizeConvId(conversationId: string): string {
  return (conversationId || "default").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "default";
}

function readFileSafe(filePath: string): { exists: boolean; content: string; updatedAt: string | null } {
  try {
    if (!fs.existsSync(filePath)) {
      return { exists: false, content: "", updatedAt: null };
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return { exists: false, content: "", updatedAt: null };
    }
    const content = fs.readFileSync(filePath, "utf8").slice(0, MAX_MANAGED_DOC_CHARS);
    return {
      exists: true,
      content,
      updatedAt: stat.mtime.toISOString(),
    };
  } catch {
    return { exists: false, content: "", updatedAt: null };
  }
}

export function getSessionDocsDir(conversationId: string, baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "sessions", sanitizeConvId(conversationId));
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function getManagedSessionDocPath(
  conversationId: string,
  kind: SessionDocKind,
  baseDataDir?: string
): string {
  if (kind === "session") {
    return getSessionDocPath(conversationId, baseDataDir);
  }
  const fileName = kind === "task" ? "task.md" : "plan.md";
  return path.join(getSessionDocsDir(conversationId, baseDataDir), fileName);
}

export function readSessionDoc(
  conversationId: string,
  kind: SessionDocKind,
  baseDataDir?: string
): string {
  if (!conversationId) return "";
  if (kind === "session") {
    return readSessionStateDoc(conversationId, baseDataDir);
  }
  const filePath = getManagedSessionDocPath(conversationId, kind, baseDataDir);
  return readFileSafe(filePath).content.trim();
}

export function writeSessionDoc(
  conversationId: string,
  kind: SessionDocKind,
  content: string,
  baseDataDir?: string
): string {
  if (!conversationId) return "";
  const trimmed = String(content ?? "").slice(0, MAX_MANAGED_DOC_CHARS).trim();
  const filePath = getManagedSessionDocPath(conversationId, kind, baseDataDir);
  fs.writeFileSync(filePath, trimmed ? `${trimmed}\n` : "", "utf8");
  return trimmed;
}

function stepMarker(status: PlanStep["status"]): string {
  if (status === "done") return "x";
  if (status === "in_progress") return "/";
  return " ";
}

function normalizeStepKey(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function extractExistingTaskChecks(markdown: string): Map<string, boolean> {
  const map = new Map<string, boolean>();
  for (const line of (markdown || "").split(/\r?\n/)) {
    const m = line.match(CHECKBOX_LINE_RE);
    if (!m) continue;
    const done = m[2] === "x" || m[2] === "X";
    const key = normalizeStepKey(m[3]);
    if (key) map.set(key, done);
  }
  return map;
}

/**
 * Keeps both `plan.md` and `task.md` up-to-date whenever the agent presents or updates a plan.
 */
export function syncSessionPlanDoc(
  conversationId: string,
  input: {
    title?: string;
    summary?: string;
    steps: PlanStep[];
    status?: string;
  },
  baseDataDir?: string
): { planContent: string; taskContent: string } {
  if (!conversationId || !Array.isArray(input.steps) || input.steps.length === 0) {
    return { planContent: "", taskContent: "" };
  }

  const existingPlan = readSessionDoc(conversationId, "plan", baseDataDir);
  const existingTitleMatch = existingPlan.match(/^#\s+(.+)$/m);
  const existingSummaryMatch = existingPlan.match(/^>\s+(.+)$/m);
  const title = (input.title || existingTitleMatch?.[1] || "Session Plan").trim();
  const summary = (input.summary || existingSummaryMatch?.[1] || "").trim();
  const statusLabel = input.status || (input.steps.every((s) => s.status === "done") ? "done" : "in_progress");

  const planLines: string[] = [`# ${title}`];
  if (summary) planLines.push(`> ${summary}`);
  planLines.push(`- Status: ${statusLabel}`);
  planLines.push("");
  planLines.push("## Steps");
  for (const step of input.steps) {
    const cleanTitle = String(step.title ?? "").trim();
    if (!cleanTitle) continue;
    planLines.push(`- [${stepMarker(step.status)}] ${cleanTitle}`);
  }
  const planContent = writeSessionDoc(conversationId, "plan", planLines.join("\n"), baseDataDir);

  // Sync steps into task.md while preserving any checked items matching the same step text
  const existingTask = readSessionDoc(conversationId, "task", baseDataDir);
  const prevChecks = extractExistingTaskChecks(existingTask);
  const taskLines: string[] = [`# Session Tasks`, ""];
  for (const step of input.steps) {
    const cleanTitle = String(step.title ?? "").trim();
    if (!cleanTitle) continue;
    const key = normalizeStepKey(cleanTitle);
    const marker =
      step.status === "done" || prevChecks.get(key) === true
        ? "x"
        : step.status === "in_progress"
          ? "/"
          : " ";
    taskLines.push(`- [${marker}] ${cleanTitle}`);
  }

  // Preserve status footer from previous task.md if present
  const footerMatch = existingTask.match(/(?:^|\n)(## Latest Turn[\s\S]*)$/);
  if (footerMatch?.[1]) {
    taskLines.push("", footerMatch[1].trim());
  }

  const taskContent = writeSessionDoc(conversationId, "task", taskLines.join("\n"), baseDataDir);
  return { planContent, taskContent };
}

function extractTurnTouchedFiles(trace: TurnTraceRecord): string[] {
  const files: string[] = [];
  for (const tool of trace.tools) {
    if (!tool.target) continue;
    if (tool.name === "edit_file" || tool.name === "write_file") {
      const base = path.basename(tool.target);
      if (base && !files.includes(base)) files.push(base);
    }
  }
  return files.slice(-6);
}

function extractTurnVerificationSummary(trace: TurnTraceRecord): string {
  for (let i = trace.tools.length - 1; i >= 0; i--) {
    const tool = trace.tools[i];
    if (
      tool.name === "run_verification" ||
      (tool.name === "run_command" &&
        tool.target &&
        /\b(vitest|jest|pytest|npm\s+(?:run\s+)?test|tsc|eslint|cargo\s+test|verify-core)\b/i.test(tool.target))
    ) {
      return `${tool.target?.slice(0, 64) || tool.name}: ${tool.ok ? "PASS" : "FAIL"}`;
    }
  }
  return "";
}

/**
 * Updates `task.md` automatically after every turn so per-session tasks never go stale.
 */
export function syncSessionTaskDocFromTurn(
  trace: TurnTraceRecord,
  options: {
    userMessage: string;
    assistantReply: string;
    baseDataDir?: string;
  }
): string {
  const convId = trace.conversationId;
  if (!convId) return "";

  const existingTask = readSessionDoc(convId, "task", options.baseDataDir);
  const existingChecklist = existingTask
    .split(/\r?\n/)
    .filter((line) => CHECKBOX_LINE_RE.test(line));

  const cleanUser = (options.userMessage || "").replace(/\s+/g, " ").trim();
  const isShortFollowUp =
    cleanUser.length <= 24 &&
    /^(?:ya|iya|ok|oke|lanjut(?:kan)?|gas|continue|yes|resume|approve)\b/i.test(cleanUser);
  const turnSucceeded = trace.outcome === "success" && trace.unrecoveredErrors === 0;

  let checklistLines = [...existingChecklist];
  if (!isShortFollowUp && cleanUser.length >= 6) {
    const taskLabel = cleanUser.slice(0, 130);
    const normLabel = normalizeStepKey(taskLabel);
    const existingIdx = checklistLines.findIndex((line) => {
      const m = line.match(CHECKBOX_LINE_RE);
      return m ? normalizeStepKey(m[3]) === normLabel : false;
    });
    if (existingIdx >= 0) {
      if (turnSucceeded) {
        checklistLines[existingIdx] = `- [x] ${taskLabel}`;
      }
    } else {
      checklistLines.push(`- [${turnSucceeded ? "x" : " "}] ${taskLabel}`);
    }
  } else if (checklistLines.length === 0) {
    checklistLines.push(`- [${turnSucceeded ? "x" : " "}] Active workspace session`);
  }

  // Keep checklist tidy (cap at 30 most recent items)
  if (checklistLines.length > 30) {
    checklistLines = checklistLines.slice(-30);
  }

  const touched = extractTurnTouchedFiles(trace);
  const verification = extractTurnVerificationSummary(trace);
  const footer: string[] = [
    "## Latest Turn",
    `- Outcome: ${trace.outcome} (${trace.tools.length} tools, ${trace.unrecoveredErrors} unrecovered errors)`,
  ];
  if (touched.length > 0) footer.push(`- Files: ${touched.join(", ")}`);
  if (verification) footer.push(`- Verification: ${verification}`);

  const body = ["# Session Tasks", "", ...checklistLines, "", ...footer].join("\n");
  try {
    return writeSessionDoc(convId, "task", body, options.baseDataDir);
  } catch {
    return "";
  }
}

export function toggleSessionTaskItem(
  conversationId: string,
  taskIndex: number,
  baseDataDir?: string
): { ok: boolean; content: string; error?: string } {
  if (!conversationId) return { ok: false, content: "", error: "Missing conversationId." };
  if (!Number.isInteger(taskIndex) || taskIndex < 0) {
    return { ok: false, content: "", error: "Invalid task index." };
  }
  const existing = readSessionDoc(conversationId, "task", baseDataDir);
  if (!existing) return { ok: false, content: "", error: "task.md not found." };

  const lines = existing.split(/\r?\n/);
  let currentIdx = 0;
  let toggled = false;
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(CHECKBOX_LINE_RE);
    if (!match) continue;
    if (currentIdx === taskIndex) {
      const nextMark = match[2] === "x" || match[2] === "X" ? " " : "x";
      lines[i] = `${match[1]}[${nextMark}]${match[3]}`;
      toggled = true;
      break;
    }
    currentIdx += 1;
  }

  if (!toggled) {
    return { ok: false, content: existing, error: "Task item out of range." };
  }
  const updated = writeSessionDoc(conversationId, "task", lines.join("\n"), baseDataDir);
  return { ok: true, content: updated };
}

function resolveCuratedGlobalPath(
  fileName: "MEMORY.md" | "USER.md",
  baseDataDir?: string
): string {
  const root = baseDataDir ?? getBitterDataDir();
  const primary = path.join(root, "memory", "curated", fileName);
  const legacy = path.join(root, "memory", "hermes", fileName);
  if (!fs.existsSync(primary) && fs.existsSync(legacy)) {
    return legacy;
  }
  return primary;
}

function resolveGlobalDocCandidates(baseDataDir?: string): Array<{
  id: string;
  name: string;
  filePath: string;
  subtitle: string;
  requiresMemorySafety: boolean;
}> {
  const root = baseDataDir ?? getBitterDataDir();
  return [
    {
      id: "global:bitter",
      name: "BITTER.md",
      filePath: path.join(root, "BITTER.md"),
      subtitle: "Global Bitter AI instructions",
      requiresMemorySafety: false,
    },
    {
      id: "global:memory",
      name: "MEMORY.md",
      filePath: resolveCuratedGlobalPath("MEMORY.md", baseDataDir),
      subtitle: "Curated long-term memory",
      requiresMemorySafety: true,
    },
    {
      id: "global:user",
      name: "USER.md",
      filePath: resolveCuratedGlobalPath("USER.md", baseDataDir),
      subtitle: "User profile & preferences",
      requiresMemorySafety: true,
    },
    {
      id: "global:habits",
      name: "HABITS.md",
      filePath: getGlobalHabitsPath(baseDataDir),
      subtitle: "Learned workflow habits",
      requiresMemorySafety: true,
    },
  ];
}

export function listManagedDocs(options: {
  conversationId?: string;
  cwd?: string;
  baseDataDir?: string;
}): DocsSnapshot {
  const { conversationId, cwd, baseDataDir } = options;

  // 1. Per-session docs (always available when conversationId is active)
  const sessionDocs: ManagedDocItem[] = [];
  if (conversationId) {
    const taskFile = readFileSafe(getManagedSessionDocPath(conversationId, "task", baseDataDir));
    const planFile = readFileSafe(getManagedSessionDocPath(conversationId, "plan", baseDataDir));
    const summaryFile = readFileSafe(getManagedSessionDocPath(conversationId, "session", baseDataDir));
    const progress = computeTaskProgress(taskFile.content);

    sessionDocs.push(
      {
        id: "session:task",
        name: "task.md",
        scope: "session",
        badge: taskFile.exists ? "Live" : "New",
        subtitle:
          progress.total > 0
            ? `${progress.done}/${progress.total} completed · auto-updated`
            : "Per-session checklist · auto-updated",
        content: taskFile.content,
        exists: taskFile.exists,
        editable: true,
        updatedAt: taskFile.updatedAt,
        taskProgress: progress,
      },
      {
        id: "session:plan",
        name: "plan.md",
        scope: "session",
        badge: planFile.exists ? "Live" : "New",
        subtitle: planFile.exists ? "Active session plan · auto-updated" : "No plan yet for this session",
        content: planFile.content,
        exists: planFile.exists,
        editable: true,
        updatedAt: planFile.updatedAt,
      },
      {
        id: "session:summary",
        name: "session.md",
        scope: "session",
        badge: summaryFile.exists ? "Auto" : "New",
        subtitle: summaryFile.exists
          ? `Rolling context · ${summaryFile.content.length} chars`
          : "Rolling session context",
        content: summaryFile.content,
        exists: summaryFile.exists,
        editable: true,
        updatedAt: summaryFile.updatedAt,
      }
    );
  }

  // 2. Conditional workspace/project docs (ONLY existing files in cwd)
  const projectDocs: ManagedDocItem[] = [];
  let hasBitterMd = false;
  const hasValidCwd = Boolean(cwd && fs.existsSync(cwd) && fs.statSync(cwd).isDirectory());
  if (hasValidCwd && cwd) {
    const resolvedCwd = path.resolve(cwd);
    const seenReal = new Set<string>();
    for (const cand of PROJECT_DOC_CANDIDATES) {
      const targetPath = path.resolve(resolvedCwd, cand.relPath);
      const rel = path.relative(resolvedCwd, targetPath);
      if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
      if (!fs.existsSync(targetPath)) continue;
      try {
        const real = fs.realpathSync(targetPath).toLowerCase();
        if (seenReal.has(real)) continue;
        seenReal.add(real);
      } catch {
        continue;
      }
      const file = readFileSafe(targetPath);
      if (!file.exists) continue;
      if (cand.id === "project:bitter") hasBitterMd = true;
      projectDocs.push({
        id: cand.id,
        name: cand.name,
        scope: "project",
        badge: "Project",
        subtitle: cand.subtitle,
        content: file.content,
        exists: true,
        editable: true,
        updatedAt: file.updatedAt,
      });
    }
  }

  // 3. Conditional global docs (ONLY existing files in ~/.bitter-ai)
  const globalDocs: ManagedDocItem[] = [];
  for (const cand of resolveGlobalDocCandidates(baseDataDir)) {
    const file = readFileSafe(cand.filePath);
    if (!file.exists || !file.content.trim()) continue;
    globalDocs.push({
      id: cand.id,
      name: cand.name,
      scope: "global",
      badge: "Global",
      subtitle: cand.subtitle,
      content: file.content,
      exists: true,
      editable: true,
      updatedAt: file.updatedAt,
    });
  }

  return {
    ok: true,
    sessionDocs,
    projectDocs,
    globalDocs,
    canCreateBitterMd: hasValidCwd && !hasBitterMd,
  };
}

export function saveManagedDoc(options: {
  docId: string;
  content: string;
  conversationId?: string;
  cwd?: string;
  baseDataDir?: string;
}): { ok: boolean; content: string; error?: string } {
  const { docId, content, conversationId, cwd, baseDataDir } = options;
  const bounded = String(content ?? "").slice(0, MAX_MANAGED_DOC_CHARS);

  if (docId === "session:task" || docId === "session:plan" || docId === "session:summary") {
    if (!conversationId) return { ok: false, content: "", error: "Missing conversationId." };
    const kind: SessionDocKind =
      docId === "session:task" ? "task" : docId === "session:plan" ? "plan" : "session";
    const saved = writeSessionDoc(conversationId, kind, bounded, baseDataDir);
    return { ok: true, content: saved };
  }

  const projectCand = PROJECT_DOC_CANDIDATES.find((c) => c.id === docId);
  if (projectCand) {
    if (!cwd || !fs.existsSync(cwd)) {
      return { ok: false, content: "", error: "Workspace directory is unavailable." };
    }
    const resolvedCwd = path.resolve(cwd);
    const targetPath = path.resolve(resolvedCwd, projectCand.relPath);
    const rel = path.relative(resolvedCwd, targetPath);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      return { ok: false, content: "", error: "Target path is outside workspace." };
    }
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, bounded.endsWith("\n") || !bounded ? bounded : `${bounded}\n`, "utf8");
    return { ok: true, content: bounded };
  }

  const globalCand = resolveGlobalDocCandidates(baseDataDir).find((c) => c.id === docId);
  if (globalCand) {
    if (globalCand.requiresMemorySafety) {
      const safety = scanMemorySafety(bounded);
      if (!safety.safe) {
        return { ok: false, content: "", error: safety.reason || "Unsafe memory content blocked." };
      }
      const secretCheck = sanitizeMemoryText(bounded);
      if (secretCheck.redacted) {
        return { ok: false, content: "", error: "Sensitive secret detected and blocked." };
      }
    }
    fs.mkdirSync(path.dirname(globalCand.filePath), { recursive: true });
    fs.writeFileSync(
      globalCand.filePath,
      bounded.endsWith("\n") || !bounded ? bounded : `${bounded}\n`,
      "utf8"
    );
    return { ok: true, content: bounded };
  }

  return { ok: false, content: "", error: "Unknown document id." };
}

export function createStarterBitterMd(cwd: string): { ok: boolean; docId: string; content: string; error?: string } {
  if (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    return { ok: false, docId: "project:bitter", content: "", error: "Workspace directory not found." };
  }
  const target = path.resolve(cwd, "BITTER.md");
  if (fs.existsSync(target)) {
    return { ok: true, docId: "project:bitter", content: fs.readFileSync(target, "utf8") };
  }
  const starter = [
    "# BITTER.md",
    "",
    "Project instructions and conventions for Bitter AI.",
    "",
    "- Keep changes focused and verify before finishing.",
    "",
  ].join("\n");
  fs.writeFileSync(target, starter, "utf8");
  return { ok: true, docId: "project:bitter", content: starter };
}

/**
 * Dynamic per-session context block placed right before the current user turn
 * (preserves static system-prompt KV-cache prefix while keeping live task/plan/session synced).
 */
export function buildDynamicSessionDocsBlock(
  conversationId?: string,
  baseDataDir?: string
): string {
  if (!conversationId) return "";
  const parts: string[] = [];
  const stateBlock = buildDynamicSessionStateBlock(conversationId, baseDataDir);
  if (stateBlock) parts.push(stateBlock);

  const taskDoc = readSessionDoc(conversationId, "task", baseDataDir);
  if (taskDoc) {
    parts.push(`<session_task>\n${taskDoc.slice(0, 600)}\n</session_task>`);
  }

  const planDoc = readSessionDoc(conversationId, "plan", baseDataDir);
  if (planDoc) {
    parts.push(`<session_plan>\n${planDoc.slice(0, 600)}\n</session_plan>`);
  }

  const joined = parts.join("\n").trim();
  if (!joined) return "";
  return joined.length > MAX_DYNAMIC_DOCS_CONTEXT_CHARS
    ? `${joined.slice(0, MAX_DYNAMIC_DOCS_CONTEXT_CHARS - 4).trimEnd()}...`
    : joined;
}
