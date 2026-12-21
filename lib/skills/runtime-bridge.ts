export interface RuntimeSkillLike {
  id?: string;
  slug: string;
  name: string;
  description: string;
  content: string;
  filePath?: string;
  sourceKind?: string;
  sourceLabel?: string;
}

export const SKILL_RUNTIME_BRIDGE_BLOCK = [
  "<bitter_skill_runtime_bridge>",
  "This skill may reference tool names from Claude Code, Codex, or Antigravity. Map them to Bitter AI's native tools automatically:",
  "- Skill / load_skill -> `read_skill(name)` | AskUserQuestion / ask_question -> `ask_user(questions)`",
  "- Bash / Shell -> `run_command` | Read / Write / Edit / Grep -> `read_file` / `write_file` / `edit_file` / `search_code`",
  "- WebSearch / WebFetch -> `web_search` / `scrape_url` | Agent / Task / invoke_subagent -> `spawn_subagents`",
  "- TodoWrite / update_steps -> `update_plan` | EnterPlanMode / ExitPlanMode -> `present_plan`",
  "INTERACTIVE QUESTIONS RULE: Whenever this skill asks the user clarifying questions, decisions, confirmations, or runs an interview (even if its markdown template shows Q1/Q2, numbered lists, or emoji arrows), ALWAYS call `ask_user` with clickable options (put your recommended option first with `(Recommended)`) so Bitter AI opens its interactive floating Question Dock. Ask **1 focused question at a time** (and if the user gave no topic/context yet, ask ONLY 1 short opening question to establish what they want to work on — NEVER dump 3-5 premature questions before context exists), waiting for each answer before asking the next.",
  "COMPANION FILES RULE: If this skill references relative files (`references/...`, `scripts/...`, `templates/...`) and a `skill_dir` attribute is present, read them from `skill_dir` with `read_file` or `list_files`.",
  "</bitter_skill_runtime_bridge>",
].join("\n");

const SKILL_TOOL_ALIASES: Readonly<Record<string, string>> = {
  askuserquestion: "ask_user",
  ask_user_question: "ask_user",
  ask_question: "ask_user",
  skill: "read_skill",
  load_skill: "read_skill",
  invoke_skill: "read_skill",
  todowrite: "update_plan",
  todo_write: "update_plan",
  update_steps: "update_plan",
  enterplanmode: "present_plan",
  exitplanmode: "present_plan",
  bash: "run_command",
  shell: "run_command",
  execute_command: "run_command",
  read: "read_file",
  write: "write_file",
  edit: "edit_file",
  multiedit: "edit_file",
  grep: "search_code",
  grep_search: "search_code",
  websearch: "web_search",
  webfetch: "scrape_url",
  fetch_url: "scrape_url",
  agent: "spawn_subagents",
  task: "spawn_subagents",
  invoke_subagent: "spawn_subagents",
};

/**
 * Translates common foreign agent tool names from GitHub skills into Bitter AI's canonical tool names.
 * Security gating (`isToolAllowedForTurn`) still runs on the translated name.
 */
export function resolveSkillToolAlias(toolName: string): string {
  const normalized = (toolName || "").trim().toLowerCase();
  if (!normalized) return toolName;
  return SKILL_TOOL_ALIASES[normalized] ?? toolName;
}

export function hasDisableModelInvocationFrontmatter(content: string): boolean {
  const normalized = (content || "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return false;
  const endIdx = normalized.indexOf("\n---", 4);
  if (endIdx === -1) return false;
  const fm = normalized.slice(4, endIdx);
  return /^disable-model-invocation:\s*true\b/im.test(fm);
}

export function extractSkillDir(filePath?: string): string | null {
  if (!filePath || filePath.startsWith("builtin://")) return null;
  const trimmed = filePath.trim();
  const slashIdx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (slashIdx <= 0) return null;
  return trimmed.slice(0, slashIdx);
}

function normalizeSkillLookupKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^\/+/, "")
    .replace(/[\s_]+/g, "-");
}

export function findSkillByRef<T extends RuntimeSkillLike>(
  ref: string,
  skills: readonly T[]
): T | null {
  const raw = (ref || "").trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  const norm = normalizeSkillLookupKey(raw);
  const tail = norm.includes("/") ? norm.split("/").filter(Boolean).pop() || norm : norm;

  return (
    skills.find(
      (s) =>
        s.slug.toLowerCase() === lower ||
        s.name.toLowerCase() === lower ||
        (s.id && s.id.toLowerCase() === lower)
    ) ??
    skills.find(
      (s) =>
        normalizeSkillLookupKey(s.slug) === norm ||
        normalizeSkillLookupKey(s.name) === norm ||
        normalizeSkillLookupKey(s.slug) === tail ||
        normalizeSkillLookupKey(s.name) === tail
    ) ??
    null
  );
}

const DELEGATION_PATTERNS: readonly RegExp[] = [
  /call\s+the\s+skill\s+tool\s+with\s+["'`]?([a-z0-9_/:.-]+)["'`]?/gi,
  /(?:invoke|load|run|use|follow)\s+(?:the\s+)?["'`]?([a-z0-9_/:.-]+)["'`]?\s+skill\b/gi,
  /(?:read_skill|load_skill)\s*\(\s*["'`]([a-z0-9_/:.-]+)["'`]\s*\)/gi,
];

function stripFrontmatterBody(content: string): string {
  const normalized = (content || "").replace(/\r\n/g, "\n").trim();
  if (!normalized.startsWith("---\n")) return normalized;
  const endIdx = normalized.indexOf("\n---", 4);
  return endIdx === -1 ? normalized : normalized.slice(endIdx + 4).trim();
}

/**
 * Resolves wrapper/alias GitHub skills (e.g. `grill-me` -> `Call the Skill tool with "grilling"`)
 * into their target installed skill(s) so Step 0 has the full workflow immediately.
 */
export function resolveDelegatedSkills<T extends RuntimeSkillLike>(
  rootSkill: T,
  enabledSkills: readonly T[],
  maxDepth = 2
): T[] {
  const resolved: T[] = [];
  const visited = new Set<string>([rootSkill.slug.toLowerCase()]);

  const walk = (current: T, depth: number) => {
    if (depth >= maxDepth) return;
    const body = stripFrontmatterBody(current.content);
    // Only auto-inline delegation targets for concise wrapper skills or explicit Skill-tool handoffs
    if (!body || body.length > 2_500) return;

    for (const pattern of DELEGATION_PATTERNS) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(body)) !== null) {
        const ref = match[1]?.trim();
        if (!ref) continue;
        const target = findSkillByRef(ref, enabledSkills);
        if (!target) continue;
        const targetKey = target.slug.toLowerCase();
        if (visited.has(targetKey)) continue;
        visited.add(targetKey);
        resolved.push(target);
        walk(target, depth + 1);
      }
    }
  };

  walk(rootSkill, 0);
  return resolved;
}

const INTERACTIVE_SKILL_NAME_RE =
  /\b(grill(?:ing|-me|-with-docs)?|interview|questionnaire|wizard|brainstorm(?:ing)?|clarif(?:y|ication)|survey|triage)\b/i;

const INTERACTIVE_SKILL_BODY_RE =
  /\b(interview\s+the\s+user|relentless\s+interview|askuserquestion|ask_question|ask_user|work\s+the\s+tree\s+in\s+\*\*?rounds?\*\*?|wait\s+for\s+the\s+user(?:'s|’s)?\s+answers?\s+before\s+the\s+next\s+round|next\s+round|design\s+tree|clarifying\s+questions?\s+(?:one\s+at\s+a\s+time|in\s+rounds?)|multiple[- ]choice\s+questions?)\b/i;

export function isInteractiveQuestionSkill(skill: RuntimeSkillLike | null | undefined): boolean {
  if (!skill) return false;
  const headerText = `${skill.slug} ${skill.name} ${skill.description}`;
  if (INTERACTIVE_SKILL_NAME_RE.test(headerText)) return true;
  return INTERACTIVE_SKILL_BODY_RE.test(skill.content || "");
}

const MULTI_ROUND_HISTORY_RE =
  /(?:❓\s*\*{0,2}Q1\*{0,2}|\bround\s+\d+\b|\bstart\s+round\s+\d+\b|\bdesign\s+tree\b|\bfrontier\b|\bQ1\b[\s\S]{0,600}\bQ2\b)/i;

const EXPLICIT_EXIT_INTERVIEW_RE =
  /\b(?:approved\.\s*execute|lanjut\s+eksekusi|langsung\s+(?:kerjakan|eksekusi|buat|bikin|scaffold|bangun|coding|implement)|cukup\s+tanya(?:nya)?|stop\s+asking|just\s+build\s+it|go\s+ahead\s+and\s+(?:build|implement|execute))\b/i;

export function isExplicitInterviewExit(message: string): boolean {
  return EXPLICIT_EXIT_INTERVIEW_RE.test(message || "");
}

function isInteractiveUsedSkillEntry(
  rawEntry: unknown,
  enabledSkills: readonly RuntimeSkillLike[]
): boolean {
  if (!rawEntry || typeof rawEntry !== "object") return false;
  const entry = rawEntry as { slug?: unknown; name?: unknown };
  const slug = String(entry.slug ?? "");
  const name = String(entry.name ?? "");
  if (INTERACTIVE_SKILL_NAME_RE.test(`${slug} ${name}`)) return true;
  const matched = findSkillByRef(slug || name, enabledSkills);
  return Boolean(matched && isInteractiveQuestionSkill(matched));
}

function hasInteractiveSkillInToolCalls(
  rawTools: unknown,
  enabledSkills: readonly RuntimeSkillLike[]
): { appliedEdits: boolean; hasInteractiveSkill: boolean } {
  if (!Array.isArray(rawTools)) {
    return { appliedEdits: false, hasInteractiveSkill: false };
  }
  const appliedEdits = rawTools.some(
    (t) =>
      t &&
      typeof t === "object" &&
      (t as { kind?: string; status?: string }).kind === "proposal" &&
      (t as { status?: string }).status === "applied"
  );
  if (appliedEdits) {
    return { appliedEdits: true, hasInteractiveSkill: false };
  }
  for (const item of rawTools) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { kind?: unknown; skills?: unknown };
    if (rec.kind !== "skills_used" || !Array.isArray(rec.skills)) continue;
    if (rec.skills.some((s) => isInteractiveUsedSkillEntry(s, enabledSkills))) {
      return { appliedEdits: false, hasInteractiveSkill: true };
    }
  }
  return { appliedEdits: false, hasInteractiveSkill: false };
}

function isInteractiveUserSlashMessage(
  content: string,
  enabledSkills: readonly RuntimeSkillLike[]
): boolean {
  const slash = /^\/([a-zA-Z0-9_:-]+)\b/.exec((content || "").trim());
  if (!slash) return false;
  const cmd = slash[1].toLowerCase();
  if (INTERACTIVE_SKILL_NAME_RE.test(cmd)) return true;
  const matched = findSkillByRef(cmd, enabledSkills);
  return Boolean(matched && isInteractiveQuestionSkill(matched));
}

/**
 * Inspects recent DESC-ordered conversation history (`historyRows[0]` is newest) to detect
 * whether the user is currently inside an active multi-round interactive skill session
 * (e.g. `/grill-me`, `/to-questionnaire`, `/wizard`, `/brainstorming`).
 */
export function hasMultiRoundInterviewContext(
  historyRows: ReadonlyArray<{ role: string; content: string; tool_calls?: unknown }>,
  enabledSkills: readonly RuntimeSkillLike[]
): boolean {
  const recentRows = (historyRows ?? []).slice(0, 8);
  let sawCompletedImplementation = false;

  for (let i = 0; i < recentRows.length; i++) {
    const row = recentRows[i];
    if (row.role === "user") {
      if (i > 0 && !sawCompletedImplementation && isInteractiveUserSlashMessage(row.content, enabledSkills)) {
        return true;
      }
      continue;
    }

    if (row.role !== "assistant") continue;
    const toolInfo = hasInteractiveSkillInToolCalls(row.tool_calls, enabledSkills);
    if (toolInfo.appliedEdits) {
      sawCompletedImplementation = true;
      continue;
    }
    if (toolInfo.hasInteractiveSkill) return true;
    if (!sawCompletedImplementation && MULTI_ROUND_HISTORY_RE.test(row.content || "")) {
      return true;
    }
  }

  return false;
}

export function formatInvokedSkillBlock<T extends RuntimeSkillLike>(
  skill: T,
  enabledSkills: readonly T[],
  options?: { stubNotice?: string; maxChars?: number; includeBridge?: boolean }
): { block: string; delegatedSkills: T[] } {
  const maxChars = options?.maxChars ?? 14_000;
  const delegatedSkills = resolveDelegatedSkills(skill, enabledSkills);
  const skillDir = extractSkillDir(skill.filePath);
  const dirAttr = skillDir ? ` skill_dir="${skillDir}"` : "";
  const parts: string[] = [];

  if (options?.includeBridge !== false) {
    parts.push(SKILL_RUNTIME_BRIDGE_BLOCK);
  }

  parts.push(
    `<invoked_skill name="${skill.name}" slug="${skill.slug}"${dirAttr}>\n${options?.stubNotice ?? ""}${skill.content.slice(0, maxChars)}\n</invoked_skill>`
  );

  for (const delegated of delegatedSkills) {
    const delDir = extractSkillDir(delegated.filePath);
    const delDirAttr = delDir ? ` skill_dir="${delDir}"` : "";
    parts.push(
      `<delegated_skill name="${delegated.name}" slug="${delegated.slug}" from="${skill.slug}"${delDirAttr}>\n${delegated.content.slice(0, maxChars)}\n</delegated_skill>`
    );
  }

  return { block: parts.join("\n\n"), delegatedSkills };
}
