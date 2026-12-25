import "server-only";
import fs from "fs";
import os from "os";
import path from "path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { readJsonFileSync } from "@/lib/local-fs/json-file";
import {
  migrateLegacyWorkspaceMemory,
  normalizeWorkspaceIdentity,
  requireWorkspaceKey,
  sanitizeMemoryText,
} from "@/lib/memory/workspace-identity";
import type { EffortLevel, OutputStyle, PersonalizationConfig } from "@/lib/types";
import type { SubagentRoleKey, SubagentRoutingMode, SubagentRoutingPreferences } from "@/lib/subagents/types";
import {
  DEFAULT_PERSONALIZATION,
  compilePersonalizationPrompt,
  deriveLegacyOutputStyle,
  normalizePersonalizationConfig,
} from "@/lib/personalization";

export interface AgentPreferences {
  autoMemoryEnabled: boolean;
  autoSubagentsEnabled: boolean;
  defaultEffort: EffortLevel;
  outputStyle: OutputStyle;
  customStylePrompt: string;
  personalization: PersonalizationConfig;
  /** Strict Air-Gapped / Local-Only Privacy Mode: blocks all outbound cloud LLMs & web tools. */
  localOnlyPrivacyMode: boolean;
  /** Optional custom local OpenAI-compatible inference URL (e.g. http://127.0.0.1:8080/v1). */
  customLocalLlmUrl: string;
  /** Session sub-agent routing policy (R01-R06): default inherit_parent with cross-provider fallback OFF. */
  subagentRouting?: SubagentRoutingPreferences;
}

const VALID_SUBAGENT_ROLES: SubagentRoleKey[] = ["planner", "explorer", "coder", "reviewer", "verifier"];

function normalizeSubagentRouting(raw: unknown): SubagentRoutingPreferences {
  const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const mode: SubagentRoutingMode =
    rec.mode === "auto" || rec.mode === "custom" || rec.mode === "inherit_parent"
      ? rec.mode
      : "inherit_parent";
  const allowCrossProviderFallback =
    typeof rec.allowCrossProviderFallback === "boolean"
      ? rec.allowCrossProviderFallback
      : mode === "auto";
  const roleModels: Partial<Record<SubagentRoleKey, string>> = {};
  if (rec.roleModels && typeof rec.roleModels === "object") {
    for (const role of VALID_SUBAGENT_ROLES) {
      const val = (rec.roleModels as Record<string, unknown>)[role];
      if (typeof val === "string" && val.trim()) roleModels[role] = val.trim().slice(0, 200);
    }
  }
  const allowedFallbackModels = Array.isArray(rec.allowedFallbackModels)
    ? [...new Set(rec.allowedFallbackModels.map((v) => String(v ?? "").trim()).filter(Boolean))].slice(0, 12)
    : undefined;
  return {
    mode,
    allowCrossProviderFallback,
    roleModels,
    ...(allowedFallbackModels ? { allowedFallbackModels } : {}),
  };
}

const DEFAULT_SUBAGENT_ROUTING: SubagentRoutingPreferences = {
  mode: "inherit_parent",
  allowCrossProviderFallback: false,
  roleModels: {},
};

const DEFAULT_PREFERENCES: AgentPreferences = {
  autoMemoryEnabled: true,
  autoSubagentsEnabled: true,
  defaultEffort: "high",
  outputStyle: "concise",
  customStylePrompt: "",
  personalization: {
    ...DEFAULT_PERSONALIZATION,
    traits: [...DEFAULT_PERSONALIZATION.traits],
  },
  localOnlyPrivacyMode: false,
  customLocalLlmUrl: "",
  subagentRouting: DEFAULT_SUBAGENT_ROUTING,
};

function getPreferencesPath(): string {
  return path.join(getBitterDataDir(), "agent-preferences.json");
}

function getMemoryRootDir(): string {
  const dir = path.join(getBitterDataDir(), "memory");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getWorkspaceMemoryPath(workspaceKey?: string): string | null {
  const validKey = requireWorkspaceKey(workspaceKey);
  if (!validKey) return null;
  const wsDir = path.join(getMemoryRootDir(), "workspaces");
  if (!fs.existsSync(wsDir)) {
    fs.mkdirSync(wsDir, { recursive: true });
  }
  const identity = normalizeWorkspaceIdentity(validKey);
  return path.join(wsDir, `${identity.stableId}.md`);
}

function getGlobalMemoryPath(): string {
  return path.join(getMemoryRootDir(), "global.md");
}

export function readAgentPreferences(): AgentPreferences {
  const filePath = getPreferencesPath();
  if (!fs.existsSync(filePath)) {
    return {
      ...DEFAULT_PREFERENCES,
      personalization: {
        ...DEFAULT_PERSONALIZATION,
        traits: [...DEFAULT_PERSONALIZATION.traits],
      },
    };
  }
  try {
    const raw = readJsonFileSync<Partial<AgentPreferences>>(filePath);
    const effort: EffortLevel =
      raw.defaultEffort === "low" ||
      raw.defaultEffort === "medium" ||
      raw.defaultEffort === "high" ||
      raw.defaultEffort === "max"
        ? raw.defaultEffort
        : DEFAULT_PREFERENCES.defaultEffort;
    const style: OutputStyle =
      raw.outputStyle === "concise" ||
      raw.outputStyle === "detailed" ||
      raw.outputStyle === "explanatory" ||
      raw.outputStyle === "custom"
        ? raw.outputStyle
        : DEFAULT_PREFERENCES.outputStyle;
    const customStylePrompt =
      typeof raw.customStylePrompt === "string"
        ? raw.customStylePrompt.slice(0, 4000)
        : "";
    const personalization = normalizePersonalizationConfig(raw.personalization, {
      outputStyle: style,
      customStylePrompt,
    });
    return {
      autoMemoryEnabled:
        typeof raw.autoMemoryEnabled === "boolean"
          ? raw.autoMemoryEnabled
          : DEFAULT_PREFERENCES.autoMemoryEnabled,
      autoSubagentsEnabled:
        typeof raw.autoSubagentsEnabled === "boolean"
          ? raw.autoSubagentsEnabled
          : DEFAULT_PREFERENCES.autoSubagentsEnabled,
      defaultEffort: effort,
      outputStyle: style,
      customStylePrompt: personalization.customInstructions,
      personalization,
      localOnlyPrivacyMode:
        typeof raw.localOnlyPrivacyMode === "boolean"
          ? raw.localOnlyPrivacyMode
          : DEFAULT_PREFERENCES.localOnlyPrivacyMode,
      customLocalLlmUrl:
        typeof raw.customLocalLlmUrl === "string"
          ? raw.customLocalLlmUrl.trim().slice(0, 300)
          : "",
      subagentRouting: normalizeSubagentRouting(raw.subagentRouting),
    };
  } catch {
    return {
      ...DEFAULT_PREFERENCES,
      personalization: {
        ...DEFAULT_PERSONALIZATION,
        traits: [...DEFAULT_PERSONALIZATION.traits],
      },
      subagentRouting: { ...DEFAULT_SUBAGENT_ROUTING, roleModels: {} },
    };
  }
}

export function writeAgentPreferences(patch: Partial<AgentPreferences>): AgentPreferences {
  const current = readAgentPreferences();
  let nextPersonalization = current.personalization;

  if (patch.personalization) {
    nextPersonalization = normalizePersonalizationConfig({
      ...current.personalization,
      ...patch.personalization,
    });
  } else if (patch.outputStyle || typeof patch.customStylePrompt === "string") {
    nextPersonalization = normalizePersonalizationConfig(
      {
        ...current.personalization,
        ...(patch.outputStyle === "detailed"
          ? { responseLength: "detailed" }
          : patch.outputStyle === "concise"
            ? { responseLength: "balanced" }
            : {}),
        ...(typeof patch.customStylePrompt === "string"
          ? { customInstructions: patch.customStylePrompt }
          : {}),
      }
    );
  }

  const next: AgentPreferences = {
    ...current,
    ...patch,
    personalization: nextPersonalization,
    outputStyle: patch.outputStyle ?? deriveLegacyOutputStyle(nextPersonalization),
    customStylePrompt: nextPersonalization.customInstructions,
    subagentRouting: patch.subagentRouting
      ? normalizeSubagentRouting({ ...current.subagentRouting, ...patch.subagentRouting })
      : current.subagentRouting,
  };
  fs.writeFileSync(getPreferencesPath(), JSON.stringify(next, null, 2), "utf8");
  return next;
}

export function readMemoryContent(
  scope: "global" | "workspace",
  workspaceKey?: string,
  options?: {
    knownWorkspaceKeys?: string[];
    chosenOwnerKey?: string;
    allowLegacyMigration?: boolean;
  }
): string {
  const filePath =
    scope === "global" ? getGlobalMemoryPath() : getWorkspaceMemoryPath(workspaceKey);
  if (!filePath) return "";
  if (scope === "workspace" && !fs.existsSync(filePath) && options?.allowLegacyMigration !== false) {
    const validKey = requireWorkspaceKey(workspaceKey);
    if (validKey) {
      const memRoot = getMemoryRootDir();
      migrateLegacyWorkspaceMemory({
        workspacesDir: path.join(memRoot, "workspaces"),
        backupsDir: path.join(memRoot, "backups"),
        memoryRootDir: memRoot,
        workspaceKey: validKey,
        knownWorkspaceKeys: options?.knownWorkspaceKeys,
        chosenOwnerKey: options?.chosenOwnerKey,
      });
    }
  }
  if (!fs.existsSync(filePath)) return "";
  try {
    return sanitizeMemoryText(fs.readFileSync(filePath, "utf8")).text.trim();
  } catch {
    return "";
  }
}

export function writeMemoryContent(
  scope: "global" | "workspace",
  content: string,
  workspaceKey?: string
): string {
  const filePath =
    scope === "global" ? getGlobalMemoryPath() : getWorkspaceMemoryPath(workspaceKey);
  if (!filePath) return "";
  const sanitized = sanitizeMemoryText(content).text.trim();
  if (!sanitized) {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    return "";
  }
  fs.writeFileSync(filePath, sanitized + "\n", "utf8");
  return sanitized;
}

export function writeMemoryContentChecked(
  scope: "global" | "workspace",
  content: string,
  workspaceKey?: string
): {
  ok: boolean;
  saved: boolean;
  redacted: boolean;
  content: string;
  reason?: string;
} {
  if (scope === "workspace" && !requireWorkspaceKey(workspaceKey)) {
    return {
      ok: false,
      saved: false,
      redacted: false,
      content: "",
      reason: "A valid workspace key is required for workspace memory.",
    };
  }
  const check = sanitizeMemoryText(content);
  if (check.redacted) {
    return {
      ok: false,
      saved: false,
      redacted: true,
      content: readMemoryContent(scope, workspaceKey, { allowLegacyMigration: false }),
      reason: "Sensitive secret detected and blocked from memory without altering existing notes.",
    };
  }
  const written = writeMemoryContent(scope, check.text, workspaceKey);
  return { ok: true, saved: true, redacted: false, content: written };
}

export function appendMemoryNote(
  note: string,
  scope: "global" | "workspace",
  workspaceKey?: string
): string {
  if (scope === "workspace" && !requireWorkspaceKey(workspaceKey)) {
    return "";
  }
  const check = sanitizeMemoryText(note.trim().replace(/^[-*]\s*/, ""));
  const clean = check.text.trim();
  if (!clean || check.redacted) {
    return readMemoryContent(scope, workspaceKey, { allowLegacyMigration: false });
  }
  const existing = readMemoryContent(scope, workspaceKey, { allowLegacyMigration: false });
  const lines = existing ? existing.split(/\r?\n/) : [];
  if (lines.some((l) => l.replace(/^[-*]\s*/, "").trim().toLowerCase() === clean.toLowerCase())) {
    return existing;
  }
  lines.push(`- ${clean}`);
  const capped = lines.slice(-80).join("\n");
  return writeMemoryContent(scope, capped, workspaceKey);
}

/**
 * Resolves `@relative/path.md` imports inside BITTER.md / CLAUDE.md / AGENTS.md
 * up to depth 2, safely confined to the base directory.
 */
function expandAtImports(
  rawText: string,
  baseDir: string,
  depth = 0,
  visited = new Set<string>()
): string {
  if (depth >= 2) return rawText;
  const resolvedBase = path.resolve(baseDir);

  return rawText.replace(/(?:^|\n)@([a-zA-Z0-9_./\\-]+\.(?:md|txt|json|yaml|yml))(?=\s|$)/g, (full, relRef: string) => {
    try {
      const targetPath = path.resolve(resolvedBase, relRef.trim());
      if (!targetPath.toLowerCase().startsWith(resolvedBase.toLowerCase())) {
        return full;
      }
      if (!fs.existsSync(targetPath) || visited.has(targetPath)) {
        return full;
      }
      const stat = fs.statSync(targetPath);
      if (!stat.isFile() || stat.size > 60_000) return full;
      visited.add(targetPath);
      const importedRaw = fs.readFileSync(targetPath, "utf8");
      const expanded = expandAtImports(importedRaw, path.dirname(targetPath), depth + 1, visited);
      return `\n<!-- Imported from @${relRef} -->\n${expanded.trim()}\n`;
    } catch {
      return full;
    }
  });
}

export interface LoadedInstructionFile {
  label: string;
  filePath: string;
  charCount: number;
}

/**
 * Loads global and workspace instruction files:
 * - ~/.bitter-ai/BITTER.md, ~/.claude/CLAUDE.md
 * - <cwd>/BITTER.md, <cwd>/AGENTS.md, <cwd>/CLAUDE.md, <cwd>/.bitter/BITTER.md, <cwd>/.claude/CLAUDE.md
 */
export function loadProjectInstructions(
  workspaceCwd?: string,
  options?: { excludeManagedAgentsDoc?: boolean }
): {
  files: LoadedInstructionFile[];
  promptBlock: string;
} {
  const home = os.homedir();
  const candidates: Array<{ label: string; filePath: string }> = [
    { label: "Global (~/.bitter-ai/BITTER.md)", filePath: path.join(getBitterDataDir(), "BITTER.md") },
    { label: "Global (~/.claude/CLAUDE.md)", filePath: path.join(home, ".claude", "CLAUDE.md") },
  ];

  if (workspaceCwd && fs.existsSync(workspaceCwd)) {
    const cwd = path.resolve(workspaceCwd);
    candidates.push(
      { label: "BITTER.md", filePath: path.join(cwd, "BITTER.md") },
      ...(!options?.excludeManagedAgentsDoc
        ? [
            { label: "AGENTS.md", filePath: path.join(cwd, "AGENTS.md") },
            { label: "AGENT.md", filePath: path.join(cwd, "AGENT.md") },
          ]
        : []),
      { label: "CLAUDE.md", filePath: path.join(cwd, "CLAUDE.md") },
      { label: "GEMINI.md", filePath: path.join(cwd, "GEMINI.md") },
      { label: ".cursorrules", filePath: path.join(cwd, ".cursorrules") },
      { label: ".windsurfrules", filePath: path.join(cwd, ".windsurfrules") },
      { label: ".bitter/BITTER.md", filePath: path.join(cwd, ".bitter", "BITTER.md") },
      { label: ".claude/CLAUDE.md", filePath: path.join(cwd, ".claude", "CLAUDE.md") }
    );
  }

  const loadedFiles: LoadedInstructionFile[] = [];
  const sections: string[] = [];
  const seenRealPaths = new Set<string>();
  const MAX_TOTAL_CHARS = 10_000;
  let totalChars = 0;

  for (const cand of candidates) {
    if (!fs.existsSync(cand.filePath)) continue;
    try {
      const real = fs.realpathSync(cand.filePath);
      if (seenRealPaths.has(real)) continue;
      seenRealPaths.add(real);

      const stat = fs.statSync(real);
      if (!stat.isFile() || stat.size === 0) continue;

      const raw = fs.readFileSync(real, "utf8");
      const expanded = expandAtImports(raw, path.dirname(real)).trim();
      if (!expanded) continue;

      const remaining = MAX_TOTAL_CHARS - totalChars;
      if (remaining <= 0) break;

      const clipped =
        expanded.length > remaining
          ? `${expanded.slice(0, remaining)}\n... (instruction file truncated at 24k context budget)`
          : expanded;

      totalChars += clipped.length;
      loadedFiles.push({
        label: cand.label,
        filePath: cand.filePath,
        charCount: clipped.length,
      });
      sections.push(`### ${cand.label}\n${clipped}`);
    } catch {
      // Ignore unreadable instruction files
    }
  }

  if (sections.length === 0) {
    return { files: [], promptBlock: "" };
  }

  return {
    files: loadedFiles,
    promptBlock: [
      "",
      "<project_instructions>",
      "Follow these project & user instructions strictly throughout the session:",
      ...sections,
      "</project_instructions>",
    ].join("\n\n"),
  };
}

export function buildAutoMemoryPromptBlock(workspaceKey?: string): string {
  const prefs = readAgentPreferences();
  if (!prefs.autoMemoryEnabled) return "";

  const globalMem = readMemoryContent("global");
  // Chat prompt construction does not carry full workspace ownership lists, so it
  // must stay strictly read-only and never auto-claim unverified/ambiguous legacy files.
  const wsMem = requireWorkspaceKey(workspaceKey)
    ? readMemoryContent("workspace", workspaceKey, { allowLegacyMigration: false })
    : "";

  const blocks: string[] = [];
  if (globalMem) blocks.push(`### Global Memory\n${globalMem}`);
  if (wsMem) blocks.push(`### Workspace Memory\n${wsMem}`);

  return [
    "",
    "<auto_memory>",
    blocks.length > 0
      ? blocks.join("\n\n")
      : "(No saved memories yet. Use save_memory when you learn durable user preferences, architecture conventions, build commands, or recurring fixes.)",
    "</auto_memory>",
  ].join("\n");
}

export function buildEffortAndStylePromptBlock(
  effort: EffortLevel,
  prefs: AgentPreferences
): string {
  const effortGuide =
    effort === "low"
      ? "Effort level: LOW — answer quickly and directly with minimal exploration unless strictly required."
      : effort === "medium"
      ? "Effort level: MEDIUM — balance speed and thoroughness; check relevant files before acting."
      : effort === "max"
      ? "Effort level: MAX (Deep Thinking) — perform exhaustive root-cause analysis, verify edge cases, cross-check callers/types, and validate thoroughly before concluding."
      : "Effort level: HIGH — think carefully through architecture, edge cases, and verification.";

  const personalization = normalizePersonalizationConfig(prefs.personalization, {
    outputStyle: prefs.outputStyle,
    customStylePrompt: prefs.customStylePrompt,
  });
  const styleGuide = compilePersonalizationPrompt(personalization);

  return `\n<response_controls>\n${effortGuide}\n${styleGuide}\n</response_controls>`;
}

export function mapEffortToReasoningParam(
  effort: EffortLevel
): "low" | "medium" | "high" {
  if (effort === "low") return "low";
  if (effort === "medium") return "medium";
  return "high";
}
