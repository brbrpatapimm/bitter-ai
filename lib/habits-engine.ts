import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { scanMemorySafety } from "@/lib/bitter-memory";
import { getBitterDataDir } from "@/lib/mcp-store";
import { readJsonFileSync } from "@/lib/local-fs/json-file";
import { redactSecrets } from "@/lib/secret-mask";
import {
  EXPLICIT_GLOBAL_SCOPE_RE,
  PROJECT_ONLY_SCOPE_RE,
  canonicalWorkspaceEpisodicScope,
  canonicalWorkspaceRootHash,
  normalizeCanonicalRootPath,
  resolveCorrectionScope,
} from "@/lib/memory/workspace-identity";

export type HabitSafetyLevel = "auto" | "confirm";
export type HabitStatus = "confirmed" | "candidate";

export interface UserHabit {
  id: string;
  /** "global", "ws:<stableId>", "project:<slug>", or "stack:<gradle|node|rust|python|tauri>" */
  scope: string;
  /** Canonical 8-hex hash of resolved workspace root to prevent basename collisions (e.g. two `app` dirs). */
  rootHash?: string;
  /** "always" | "after_build" | "after_bugfix" | "on_release" | "ui_design" | "before_edit" | "smoke_test" */
  trigger: string;
  action: string;
  safety: HabitSafetyLevel;
  status: HabitStatus;
  evidenceCount: number;
  updatedAt: string;
}

export interface HabitCandidateObservation {
  key: string;
  scope: string;
  rootHash?: string;
  trigger: string;
  action: string;
  safety: HabitSafetyLevel;
  count: number;
  lastSeenAt: string;
  proposed?: boolean;
}

const MAX_HABITS_TOTAL = 40;
const MAX_HABITS_PROMPT_CHARS = 1_200;

export function getGlobalHabitsPath(baseDataDir?: string): string {
  const dir = baseDataDir ?? getBitterDataDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, "HABITS.md");
}

function getHabitCandidatesPath(baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "memory");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, "habit-candidates.json");
}

function getHabitRootsPath(baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "memory");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, "habit-roots.json");
}

function readSeenHabitRoots(baseDataDir?: string): Record<string, string[]> {
  const filePath = getHabitRootsPath(baseDataDir);
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = readJsonFileSync<unknown>(filePath);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string[]>) : {};
  } catch {
    return {};
  }
}

function recordSeenHabitRoot(cwd: string | undefined, baseDataDir?: string): void {
  const projectScope = normalizeProjectScopeSlug(cwd);
  const canonicalRoot = normalizeCanonicalRootPath(cwd);
  if (!projectScope || !canonicalRoot) return;
  try {
    const store = readSeenHabitRoots(baseDataDir);
    const existing = Array.isArray(store[projectScope]) ? store[projectScope] : [];
    if (!existing.includes(canonicalRoot)) {
      store[projectScope] = [...existing, canonicalRoot].slice(-20);
      fs.writeFileSync(getHabitRootsPath(baseDataDir), JSON.stringify(store, null, 2), "utf8");
    }
  } catch {
    // Non-fatal root registry update
  }
}

function isLegacyProjectScopeAmbiguous(
  projectScope: string,
  baseDataDir?: string,
  knownWorkspaceRoots?: string[]
): boolean {
  const roots = new Set<string>(readSeenHabitRoots(baseDataDir)[projectScope] ?? []);
  for (const rawRoot of knownWorkspaceRoots ?? []) {
    if (normalizeProjectScopeSlug(rawRoot) === projectScope) {
      const normalized = normalizeCanonicalRootPath(rawRoot);
      if (normalized) roots.add(normalized);
    }
  }
  return roots.size > 1;
}

export function normalizeProjectScopeSlug(cwd?: string): string | null {
  if (!cwd || !cwd.trim()) return null;
  const base = path.basename(path.resolve(cwd)).toLowerCase();
  const slug = base.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return slug ? `project:${slug}` : null;
}

export function detectWorkspaceStacks(cwd?: string): string[] {
  if (!cwd || !fs.existsSync(cwd)) return [];
  const stacks: string[] = [];
  const has = (rel: string) => fs.existsSync(path.join(cwd, rel));
  if (has("build.gradle") || has("build.gradle.kts") || has("gradlew") || has("gradlew.bat")) {
    stacks.push("stack:gradle");
  }
  if (has("package.json")) stacks.push("stack:node");
  if (has("src-tauri/Cargo.toml")) stacks.push("stack:tauri");
  if (has("Cargo.toml") || has("src-tauri/Cargo.toml")) stacks.push("stack:rust");
  if (has("pyproject.toml") || has("requirements.txt") || has("pytest.ini")) {
    stacks.push("stack:python");
  }
  return stacks;
}

function sanitizeScope(raw: string | undefined): string {
  const clean = (raw || "global").trim().toLowerCase();
  if (clean === "global") return "global";
  if (/^ws:[a-z0-9_-]{1,80}$/.test(clean)) return clean;
  if (/^(?:project|stack):[a-z0-9_-]{1,64}$/.test(clean)) return clean;
  const slug = clean.replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return slug ? `project:${slug}` : "global";
}

function sanitizeRootHash(raw: string | undefined): string | undefined {
  const clean = (raw || "").trim().toLowerCase();
  if (/^[0-9a-f]{8,16}$/.test(clean)) return clean.slice(0, 8);
  return undefined;
}

function normalizeOptionalWorkspaceScope(raw?: string): string | undefined {
  const clean = (raw || "").trim();
  if (!clean || clean === "global") return undefined;
  return canonicalWorkspaceEpisodicScope(clean);
}

/**
 * Unified server-side scope decision for both automatic habit observation and
 * manual `manage_habits(action="save")` calls.
 */
export function resolveHabitScopeForSave(options: {
  text: string;
  requestedScope?: string;
  workspaceScope?: string;
  cwd?: string;
}): { scope: string; rootHash?: string } | null {
  const cleanText = (options.text || "").trim();
  const reqScope = (options.requestedScope || "").trim().toLowerCase();
  const wsScope = normalizeOptionalWorkspaceScope(options.workspaceScope);
  const projectScope = normalizeProjectScopeSlug(options.cwd);
  const rootHash = canonicalWorkspaceRootHash(options.cwd) ?? undefined;
  const isProjectOnly = PROJECT_ONLY_SCOPE_RE.test(cleanText);
  const isExplicitGlobal = EXPLICIT_GLOBAL_SCOPE_RE.test(cleanText) && !isProjectOnly;

  if (reqScope) {
    if (reqScope.startsWith("stack:")) {
      return { scope: sanitizeScope(reqScope) };
    }
    if (reqScope === "global") {
      if (isProjectOnly) {
        if (wsScope) return { scope: wsScope, ...(rootHash ? { rootHash } : {}) };
        if (projectScope) return { scope: projectScope, ...(rootHash ? { rootHash } : {}) };
        return null;
      }
      return { scope: "global" };
    }
    return { scope: sanitizeScope(reqScope), ...(rootHash ? { rootHash } : {}) };
  }

  if (wsScope) {
    const resolved = resolveCorrectionScope(cleanText, wsScope);
    if (!resolved) return null;
    if (resolved === "global") return { scope: "global" };
    return { scope: resolved, ...(rootHash ? { rootHash } : {}) };
  }

  if (isProjectOnly) {
    if (projectScope) return { scope: projectScope, ...(rootHash ? { rootHash } : {}) };
    return null;
  }

  if (isExplicitGlobal) {
    return { scope: "global" };
  }

  const isProjectSpecificKeyword = /\b(mod|mods|jar|gradlew|minecraft|tauri|installer)\b/i.test(cleanText);
  if (isProjectSpecificKeyword) {
    if (projectScope) return { scope: projectScope, ...(rootHash ? { rootHash } : {}) };
    return null;
  }

  return { scope: "global" };
}

function sanitizeTrigger(raw: string | undefined): string {
  const clean = (raw || "always").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_");
  return clean.slice(0, 36) || "always";
}

const HABIT_LINE_RE =
  /^-\s*\[([^|\]]+?)(?:\s*\|\s*root:([0-9a-fA-F]{8,16}))?\s*\|\s*trigger:([^|\]]+?)\s*\|\s*safety:(auto|confirm)(?:\s*\|\s*status:(confirmed|candidate))?(?:\s*\|\s*id:([a-zA-Z0-9_-]+))?\s*\]\s*(.+)$/;

export function parseHabitsMarkdown(md: string): UserHabit[] {
  const habits: UserHabit[] = [];
  const lines = (md || "").split(/\r?\n/);
  let fallbackIdx = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith("- ")) continue;
    const m = line.match(HABIT_LINE_RE);
    if (m) {
      const action = m[7].trim();
      if (!action) continue;
      const parsedRootHash = sanitizeRootHash(m[2]);
      habits.push({
        id: m[6]?.trim() || `h_parsed_${++fallbackIdx}`,
        scope: sanitizeScope(m[1]),
        ...(parsedRootHash ? { rootHash: parsedRootHash } : {}),
        trigger: sanitizeTrigger(m[3]),
        safety: m[4] === "confirm" ? "confirm" : "auto",
        status: m[5] === "candidate" ? "candidate" : "confirmed",
        action,
        evidenceCount: m[5] === "candidate" ? 2 : 3,
        updatedAt: new Date().toISOString(),
      });
      continue;
    }
    // Preserve freeform manually-written bullet points as global confirmed habits
    const freeform = line.slice(2).trim();
    if (freeform.length >= 6 && !freeform.startsWith("<!--")) {
      habits.push({
        id: `h_manual_${++fallbackIdx}`,
        scope: "global",
        trigger: "always",
        safety: "auto",
        status: "confirmed",
        action: freeform,
        evidenceCount: 3,
        updatedAt: new Date().toISOString(),
      });
    }
  }
  return habits.slice(0, MAX_HABITS_TOTAL);
}

export function serializeHabitsMarkdown(habits: UserHabit[]): string {
  const confirmed = habits.filter((h) => h.status === "confirmed").slice(0, MAX_HABITS_TOTAL);
  const candidates = habits.filter((h) => h.status === "candidate").slice(0, 10);

  const formatLine = (h: UserHabit) => {
    const rootSegment = h.rootHash ? ` | root:${h.rootHash}` : "";
    return `- [${h.scope}${rootSegment} | trigger:${h.trigger} | safety:${h.safety} | status:${h.status} | id:${h.id}] ${h.action}`;
  };

  const lines: string[] = [
    "# Bitter AI — Global User Habits",
    "<!-- Format: - [scope | root:<hash>? | trigger:<event> | safety:auto|confirm | status:confirmed|candidate | id:<id>] Action -->",
    "",
  ];

  if (confirmed.length > 0) {
    lines.push("## Active Habits");
    for (const h of confirmed) {
      lines.push(formatLine(h));
    }
    lines.push("");
  }

  if (candidates.length > 0) {
    lines.push("## Suggested Habits (Detected 2x — Awaiting Confirmation)");
    for (const h of candidates) {
      lines.push(formatLine(h));
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd() + "\n";
}

export function readGlobalHabitsMarkdown(baseDataDir?: string): string {
  const filePath = getGlobalHabitsPath(baseDataDir);
  if (!fs.existsSync(filePath)) return "";
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

export function writeGlobalHabitsMarkdown(content: string, baseDataDir?: string): { ok: boolean; error?: string } {
  const clean = (content || "").slice(0, 24_000);
  const safety = scanMemorySafety(clean);
  if (!safety.safe || redactSecrets(clean) !== clean) {
    return { ok: false, error: "Blocked unsafe or sensitive habit content." };
  }
  const filePath = getGlobalHabitsPath(baseDataDir);
  fs.writeFileSync(filePath, clean, "utf8");
  return { ok: true };
}

export function listGlobalHabits(baseDataDir?: string): UserHabit[] {
  const raw = readGlobalHabitsMarkdown(baseDataDir);
  if (!raw.trim()) return [];
  return parseHabitsMarkdown(raw);
}

export function upsertGlobalHabit(
  input: {
    id?: string;
    scope?: string;
    rootHash?: string;
    cwd?: string;
    trigger?: string;
    action: string;
    safety?: HabitSafetyLevel;
    status?: HabitStatus;
  },
  baseDataDir?: string
): { ok: true; habit: UserHabit } | { ok: false; error: string } {
  const cleanAction = (input.action || "").replace(/\s+/g, " ").trim().slice(0, 220);
  if (cleanAction.length < 5) {
    return { ok: false, error: "Habit action must be at least 5 characters." };
  }
  const safeCheck = scanMemorySafety(cleanAction);
  if (!safeCheck.safe || redactSecrets(cleanAction) !== cleanAction) {
    return { ok: false, error: "Blocked unsafe or sensitive habit content." };
  }

  const scope = sanitizeScope(input.scope);
  const effectiveRootHash =
    scope === "global" || scope.startsWith("stack:")
      ? undefined
      : sanitizeRootHash(input.rootHash) ?? canonicalWorkspaceRootHash(input.cwd) ?? undefined;
  const trigger = sanitizeTrigger(input.trigger);
  const safety: HabitSafetyLevel = input.safety === "confirm" ? "confirm" : "auto";
  const status: HabitStatus = input.status === "candidate" ? "candidate" : "confirmed";

  if (input.cwd) {
    recordSeenHabitRoot(input.cwd, baseDataDir);
  }

  const existing = listGlobalHabits(baseDataDir);
  const normAction = cleanAction.toLowerCase();
  const matchIdx = existing.findIndex(
    (h) =>
      (input.id && h.id === input.id) ||
      (h.scope === scope &&
        (h.rootHash ?? "") === (effectiveRootHash ?? "") &&
        h.trigger === trigger &&
        (h.action.toLowerCase() === normAction ||
          h.action.toLowerCase().includes(normAction.slice(0, 36))))
  );

  const habit: UserHabit = {
    id:
      matchIdx >= 0
        ? existing[matchIdx].id
        : input.id && /^[a-zA-Z0-9_-]{3,40}$/.test(input.id)
          ? input.id
          : `h_${crypto.randomUUID().slice(0, 8)}`,
    scope,
    ...(effectiveRootHash ? { rootHash: effectiveRootHash } : {}),
    trigger,
    action: cleanAction,
    safety,
    status: matchIdx >= 0 && existing[matchIdx].status === "confirmed" ? "confirmed" : status,
    evidenceCount: matchIdx >= 0 ? existing[matchIdx].evidenceCount + 1 : status === "confirmed" ? 3 : 2,
    updatedAt: new Date().toISOString(),
  };

  if (matchIdx >= 0) {
    existing[matchIdx] = habit;
  } else {
    existing.unshift(habit);
  }

  const md = serializeHabitsMarkdown(existing.slice(0, MAX_HABITS_TOTAL));
  fs.writeFileSync(getGlobalHabitsPath(baseDataDir), md, "utf8");
  return { ok: true, habit };
}

export function confirmGlobalHabit(id: string, baseDataDir?: string): boolean {
  const existing = listGlobalHabits(baseDataDir);
  const idx = existing.findIndex((h) => h.id === id);
  if (idx < 0) return false;
  existing[idx] = {
    ...existing[idx],
    status: "confirmed",
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(getGlobalHabitsPath(baseDataDir), serializeHabitsMarkdown(existing), "utf8");
  return true;
}

export function deleteGlobalHabit(id: string, baseDataDir?: string): boolean {
  const existing = listGlobalHabits(baseDataDir);
  const filtered = existing.filter((h) => h.id !== id);
  if (filtered.length === existing.length) return false;
  fs.writeFileSync(getGlobalHabitsPath(baseDataDir), serializeHabitsMarkdown(filtered), "utf8");
  return true;
}

function readCandidatesStore(baseDataDir?: string): Record<string, HabitCandidateObservation> {
  const p = getHabitCandidatesPath(baseDataDir);
  if (!fs.existsSync(p)) return {};
  try {
    const parsed = readJsonFileSync<unknown>(p);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, HabitCandidateObservation>) : {};
  } catch {
    return {};
  }
}

function writeCandidatesStore(
  data: Record<string, HabitCandidateObservation>,
  baseDataDir?: string
): void {
  const entries = Object.entries(data)
    .sort((a, b) => b[1].lastSeenAt.localeCompare(a[1].lastSeenAt))
    .slice(0, 60);
  fs.writeFileSync(
    getHabitCandidatesPath(baseDataDir),
    JSON.stringify(Object.fromEntries(entries), null, 2),
    "utf8"
  );
}

interface DetectedHabitSignal {
  key: string;
  scope: string;
  rootHash?: string;
  trigger: string;
  action: string;
  safety: HabitSafetyLevel;
  explicit: boolean;
}

const EXPLICIT_HABIT_RE =
  /\b(?:selalu\s+(?:ingat\s+)?(?:otomatis\s+)?|otomatis\s+(?:langsung\s+)?(?:setiap|tiap|habis|setelah)\s+|every\s+time\s+(?:after\s+)?|always\s+(?:automatically\s+)?)(.{8,180})/i;

/**
 * Deterministic 2-tier habit detector (runs post-turn asynchronously, <2ms, 0 LLM cost):
 * - Tier 2 (immediate confirmed): explicit user habit directives ("selalu...", "otomatis setiap...")
 * - Tier 1 (candidate after 2x repeats): implicit repeated operational commands like
 *   "replace mod nya", "commit push release", "spawn sub agent untuk review", "smoke test".
 */
export function detectBehavioralHabitSignal(options: {
  userMessage: string;
  cwd?: string;
  workspaceScope?: string;
}): DetectedHabitSignal | null {
  const msg = (options.userMessage || "").replace(/\s+/g, " ").trim();
  if (msg.length < 8 || msg.length > 500) return null;
  if (!scanMemorySafety(msg).safe) return null;

  const wsScope = normalizeOptionalWorkspaceScope(options.workspaceScope);
  const projectScope = normalizeProjectScopeSlug(options.cwd);
  const rootHash = canonicalWorkspaceRootHash(options.cwd) ?? undefined;
  const implicitScope = wsScope ?? projectScope ?? (PROJECT_ONLY_SCOPE_RE.test(msg) ? null : "global");
  const implicitKeySuffix = rootHash ? `:${rootHash}` : "";

  // 1. Explicit habit rule from user — uses the single server scope policy
  const expMatch = msg.match(EXPLICIT_HABIT_RE);
  if (expMatch) {
    const actionText = expMatch[1].replace(/[.!?]+$/, "").trim();
    if (actionText.length >= 8) {
      const resolvedScope = resolveHabitScopeForSave({
        text: msg,
        workspaceScope: options.workspaceScope,
        cwd: options.cwd,
      });
      if (!resolvedScope) return null;
      const isPublicOrIrreversible = /\b(push|release|publish|delete|hapus|force|deploy\s+prod)\b/i.test(
        actionText
      );
      const trigger = /\b(build|compile|gradle|jar)\b/i.test(actionText)
        ? "after_build"
        : /\b(release|rilis|commit|push)\b/i.test(actionText)
          ? "on_release"
          : /\b(fix|bug|edit|review|smoke\s*test)\b/i.test(actionText)
            ? "after_bugfix"
            : /\b(ui|ux|design|desain|referensi|tampilan)\b/i.test(actionText)
              ? "ui_design"
              : "always";
      const keyRoot = resolvedScope.rootHash ? `:${resolvedScope.rootHash}` : "";
      return {
        key: `explicit:${resolvedScope.scope}${keyRoot}:${trigger}:${actionText.toLowerCase().slice(0, 42)}`,
        scope: resolvedScope.scope,
        ...(resolvedScope.rootHash ? { rootHash: resolvedScope.rootHash } : {}),
        trigger,
        action: actionText.slice(0, 180),
        safety: isPublicOrIrreversible ? "confirm" : "auto",
        explicit: true,
      };
    }
  }

  // 2. Implicit recurring workflow patterns (require 2x observations before promoting to candidate)
  if (/\b(?:replace|copy|salin|pindah(?:kan)?)\s+(?:mod|jar)\b|\bke\s+folder\s+mods?\b|\budah\s+(?:kamu|kmau)\s+replace\b/i.test(msg)) {
    if (!implicitScope) return null;
    return {
      key: `${implicitScope}${implicitKeySuffix}:after_build:replace_mod_jar`,
      scope: implicitScope,
      ...(implicitScope !== "global" && rootHash ? { rootHash } : {}),
      trigger: "after_build",
      action: "After building the mod JAR successfully, automatically copy/replace the built JAR into the mods folder (unless locked by a running game client).",
      safety: "auto",
      explicit: false,
    };
  }

  if (/\bcommit\b.*\bpush\b.*\b(?:rilis|release)\b|\b(?:rilis|release)\b.*\binstall\s+local/i.test(msg)) {
    if (!implicitScope) return null;
    return {
      key: `${implicitScope}${implicitKeySuffix}:on_release:commit_push_release`,
      scope: implicitScope,
      ...(implicitScope !== "global" && rootHash ? { rootHash } : {}),
      trigger: "on_release",
      action: "When releasing, bump version files, commit, push to origin, build installer/artifact, and publish GitHub release end-to-end.",
      safety: "confirm",
      explicit: false,
    };
  }

  if (/\bspawn\s+sub[\s-]?agent\b.*\b(?:review|riview|audit)\b|\bfix\s+bug\s+logika\b.*\bsub[\s-]?agent\b/i.test(msg)) {
    const reviewScope = resolveHabitScopeForSave({
      text: msg,
      workspaceScope: options.workspaceScope,
      cwd: options.cwd,
    });
    if (!reviewScope) return null;
    const keyRoot = reviewScope.rootHash ? `:${reviewScope.rootHash}` : "";
    return {
      key: `${reviewScope.scope}${keyRoot}:after_bugfix:subagent_code_review`,
      scope: reviewScope.scope,
      ...(reviewScope.rootHash ? { rootHash: reviewScope.rootHash } : {}),
      trigger: "after_bugfix",
      action: "After fixing multi-file logic bugs, spawn a read-only sub-agent to audit the diff for regressions before concluding.",
      safety: "auto",
      explicit: false,
    };
  }

  if (/\bsmoke\s*test\b/i.test(msg)) {
    if (!implicitScope) return null;
    return {
      key: `${implicitScope}${implicitKeySuffix}:after_bugfix:run_smoke_test`,
      scope: implicitScope,
      ...(implicitScope !== "global" && rootHash ? { rootHash } : {}),
      trigger: "after_bugfix",
      action: "After applying fixes and building, run an end-to-end smoke test against the live/compiled artifact to confirm zero runtime regressions.",
      safety: "auto",
      explicit: false,
    };
  }

  return null;
}

export function observeTurnForHabits(options: {
  userMessage: string;
  cwd?: string;
  workspaceScope?: string;
  baseDataDir?: string;
}): { promotedHabit: UserHabit | null; candidateCount: number } {
  const signal = detectBehavioralHabitSignal(options);
  if (!signal) return { promotedHabit: null, candidateCount: 0 };

  if (signal.explicit) {
    const saved = upsertGlobalHabit(
      {
        scope: signal.scope,
        rootHash: signal.rootHash,
        cwd: options.cwd,
        trigger: signal.trigger,
        action: signal.action,
        safety: signal.safety,
        status: "confirmed",
      },
      options.baseDataDir
    );
    return { promotedHabit: saved.ok ? saved.habit : null, candidateCount: 0 };
  }

  const store = readCandidatesStore(options.baseDataDir);
  const prev = store[signal.key];
  const nextCount = (prev?.count ?? 0) + 1;
  store[signal.key] = {
    key: signal.key,
    scope: signal.scope,
    ...(signal.rootHash ? { rootHash: signal.rootHash } : {}),
    trigger: signal.trigger,
    action: signal.action,
    safety: signal.safety,
    count: nextCount,
    lastSeenAt: new Date().toISOString(),
    proposed: prev?.proposed ?? false,
  };
  writeCandidatesStore(store, options.baseDataDir);

  if (nextCount >= 2) {
    const saved = upsertGlobalHabit(
      {
        scope: signal.scope,
        rootHash: signal.rootHash,
        cwd: options.cwd,
        trigger: signal.trigger,
        action: signal.action,
        safety: signal.safety,
        status: "candidate",
      },
      options.baseDataDir
    );
    return { promotedHabit: saved.ok ? saved.habit : null, candidateCount: nextCount };
  }

  return { promotedHabit: null, candidateCount: nextCount };
}

function isTriggerRelevantForTurn(
  trigger: string,
  userMessage: string,
  toolProfile: string
): boolean {
  if (trigger === "always") return true;
  const msg = (userMessage || "").toLowerCase();
  if (trigger === "ui_design") {
    return /\b(ui|ux|gui|design|desain|tampilan|layout|css|komponen|component|referensi|button|tombol|theme|warna)\b/i.test(
      msg
    );
  }
  if (trigger === "on_release") {
    return /\b(release|rilis|commit|push|publish|tag|version|versi|install|update)\b/i.test(msg);
  }
  if (trigger === "after_build") {
    return (
      toolProfile === "coding" ||
      toolProfile === "full" ||
      /\b(build|compile|gradle|jar|mod|replace|fix|test|smoke|lanjut)\b/i.test(msg)
    );
  }
  if (trigger === "after_bugfix" || trigger === "smoke_test" || trigger === "before_edit") {
    return toolProfile === "coding" || toolProfile === "full";
  }
  return toolProfile !== "casual";
}

/**
 * Compiles ONLY scope-matched & trigger-relevant habits from global ~/.bitter-ai/HABITS.md
 * (hard-capped <= 1,200 chars so unrelated project habits consume 0 tokens).
 */
export function buildRelevantHabitsPromptBlock(options: {
  cwd?: string;
  workspaceScope?: string;
  knownWorkspaceRoots?: string[];
  userMessage: string;
  toolProfile: string;
  baseDataDir?: string;
}): { promptBlock: string; activeCount: number; candidateCount: number; ambiguousLegacyHabits: UserHabit[] } {
  if (options.cwd) {
    recordSeenHabitRoot(options.cwd, options.baseDataDir);
  }
  const allHabits = listGlobalHabits(options.baseDataDir);
  if (allHabits.length === 0) {
    return { promptBlock: "", activeCount: 0, candidateCount: 0, ambiguousLegacyHabits: [] };
  }

  const projectScope = normalizeProjectScopeSlug(options.cwd);
  const currentRootHash = canonicalWorkspaceRootHash(options.cwd);
  const currentWsScope = normalizeOptionalWorkspaceScope(options.workspaceScope);
  const workspaceStacks = new Set(detectWorkspaceStacks(options.cwd));
  const ambiguousLegacyHabits: UserHabit[] = [];
  const seenAmbiguousIds = new Set<string>();

  const scopeMatches = (habit: UserHabit): boolean => {
    const scope = habit.scope;
    if (scope === "global") return true;
    if (scope.startsWith("stack:")) return workspaceStacks.has(scope);
    if (scope.startsWith("ws:")) {
      if (currentWsScope) {
        return scope === currentWsScope;
      }
      return Boolean(habit.rootHash && currentRootHash && habit.rootHash === currentRootHash);
    }
    if (scope.startsWith("project:")) {
      if (habit.rootHash) {
        return Boolean(currentRootHash && habit.rootHash === currentRootHash);
      }
      if (projectScope && scope === projectScope) {
        if (isLegacyProjectScopeAmbiguous(scope, options.baseDataDir, options.knownWorkspaceRoots)) {
          if (!seenAmbiguousIds.has(habit.id)) {
            seenAmbiguousIds.add(habit.id);
            ambiguousLegacyHabits.push(habit);
          }
          return false;
        }
        return true;
      }
      return false;
    }
    return false;
  };

  const matchedActive = allHabits.filter(
    (h) =>
      h.status === "confirmed" &&
      scopeMatches(h) &&
      isTriggerRelevantForTurn(h.trigger, options.userMessage, options.toolProfile)
  );

  const matchedCandidates = allHabits
    .filter(
      (h) =>
        h.status === "candidate" &&
        scopeMatches(h) &&
        isTriggerRelevantForTurn(h.trigger, options.userMessage, options.toolProfile)
    )
    .slice(0, 1);

  if (matchedActive.length === 0 && matchedCandidates.length === 0) {
    return { promptBlock: "", activeCount: 0, candidateCount: 0, ambiguousLegacyHabits };
  }

  const lines: string[] = ["<user_habits source=\"~/.bitter-ai/HABITS.md\">"];
  let usedChars = lines[0].length;

  for (const h of matchedActive) {
    const modeTag =
      h.safety === "confirm" ? "confirm-if-risky" : "auto";
    const line = `- [${h.scope} | ${h.trigger} | ${modeTag}] ${h.action}`;
    if (usedChars + line.length + 1 > MAX_HABITS_PROMPT_CHARS - 220) break;
    lines.push(line);
    usedChars += line.length + 1;
  }

  if (matchedCandidates.length > 0) {
    const cand = matchedCandidates[0];
    const hint = `Candidate habit detected 2x (id=${cand.id}, scope=${cand.scope}): "${cand.action}". At the end of a relevant reply, you may offer 1 brief line asking if the user wants to enable it automatically (and call manage_habits(action="confirm", id="${cand.id}") if they agree).`;
    if (usedChars + hint.length + 1 <= MAX_HABITS_PROMPT_CHARS) {
      lines.push(hint);
    }
  }

  lines.push("</user_habits>");
  return {
    promptBlock: `\n\n${lines.join("\n")}`,
    activeCount: matchedActive.length,
    candidateCount: matchedCandidates.length,
    ambiguousLegacyHabits,
  };
}
