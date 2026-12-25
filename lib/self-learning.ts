import "server-only";
import { distillProceduralSkill, manageMemoryEntry, scanMemorySafety } from "@/lib/bitter-memory";
import {
  normalizeMemoryTopicKey,
  recordSkillOutcome,
  recordTurnLesson,
  upsertEpisodicMemory,
} from "@/lib/memory-index";
import { persistRepoOperationalRules } from "@/lib/repo-learning";
import { observeTurnForHabits } from "@/lib/habits-engine";
import { updateSessionStateDoc } from "@/lib/session-state-doc";
import { syncSessionTaskDocFromTurn } from "@/lib/session-docs";
import { createLearnedSkillCandidate } from "@/lib/skills/lifecycle";
import { getLearningPolicy, recordConfirmedLessonCandidate } from "@/lib/learning/lesson-candidates";
import type { TurnTraceRecord } from "@/lib/chat/turn-state";

export interface DetectedUserCorrection {
  category: "preference" | "pitfall";
  topicKey: string;
  title: string;
  rule: string;
}

import { resolveCorrectionScope } from "@/lib/memory/workspace-identity";
export { resolveCorrectionScope };

const CORRECTION_PATTERNS: Array<{
  re: RegExp;
  category: "preference" | "pitfall";
  buildTitle: (match: RegExpMatchArray) => string;
}> = [
  {
    re: /\b(?:jangan\s+(?:pernah\s+)?(?:pakai|pake|gunak(?:an)?|bikin|tulis|tambal|kasih|stop|minta)|stop\s+(?:using|doing)|never\s+(?:use|do))\s+([^.!?\n]{4,120})/i,
    category: "pitfall",
    buildTitle: (m) => `Avoid: ${m[1].trim().slice(0, 60)}`,
  },
  {
    re: /\b(?:selalu\s+(?:pakai|pake|gunakan|jawab|fix|cek)|always\s+(?:use|reply|check|fix)|langsung\s+fix\s+ke\s+akar(?:nya)?)\s*([^.!?\n]{0,120})/i,
    category: "preference",
    buildTitle: (m) => `Always: ${(m[1] || m[0]).trim().slice(0, 60)}`,
  },
  {
    re: /\b(?:salah[,!]?\s+(?:harusnya|seharusnya|bukan)|bukan\s+itu[,!]?\s+(?:tapi|melainkan|maksudnya)|no,?\s+actually|wrong,?\s+use)\s+([^.!?\n]{4,140})/i,
    category: "pitfall",
    buildTitle: (m) => `Correction: ${m[1].trim().slice(0, 60)}`,
  },
  {
    re: /\b(?:pakai|pake|gunakan)\s+([a-z0-9_.@/-]+(?:\s+[a-z0-9_.@/-]+){0,4})\s+(?:aja|saja|instead|bukan\s+\S+)/i,
    category: "preference",
    buildTitle: (m) => `Prefer ${m[1].trim().slice(0, 50)}`,
  },
];

/**
 * Detects explicit user corrections or durable workflow preferences in Indonesian/English
 * so Bitter AI learns immediately from user feedback without waiting for manual memory commands.
 */
export function detectUserCorrection(userMessage: string): DetectedUserCorrection | null {
  const clean = (userMessage || "").trim();
  if (!clean || clean.length < 10 || clean.length > 600) return null;
  if (!scanMemorySafety(clean).safe) return null;

  for (const pat of CORRECTION_PATTERNS) {
    const m = clean.match(pat.re);
    if (!m) continue;
    const rule = clean.replace(/\s+/g, " ").trim().slice(0, 240);
    const title = pat.buildTitle(m);
    const topicKey = normalizeMemoryTopicKey(m[1] || title);
    return {
      category: pat.category,
      topicKey,
      title,
      rule,
    };
  }
  return null;
}

export interface SelfLearningReflectionResult {
  correctionSaved: boolean;
  episodeIndexed: boolean;
  lessonRecorded: boolean;
  distilledSkillName: string | null;
  skillsUpdated: number;
  repoRulesSaved: number;
  habitPromoted: string | null;
  sessionDocUpdated: boolean;
}

/**
 * Closed-loop post-turn reflector (runs asynchronously after the final SSE `done` event
 * so it adds 0ms latency to chat replies):
 *  1. Updates skill telemetry (`success` / `failure` / `correction`) for activated skills.
 *  2. Extracts explicit user corrections into SQLite FTS5 (superseding conflicts) + `USER.md`.
 *  3. Indexes substantive solved turns into SQLite FTS5 episodic memory for future recall.
 *  4. Autonomously distills reusable procedural skills from complex self-recovered turns.
 */
export function reflectAndLearnFromTurn(
  trace: TurnTraceRecord,
  options: {
    userMessage: string;
    assistantReply: string;
    previousTurnSkills?: string[];
    cwd?: string;
    baseDataDir?: string;
    skillsDir?: string;
    autoMemoryEnabled?: boolean;
    ownerId?: string;
    receiptId?: string;
    expectedScopeGeneration?: number;
  }
): SelfLearningReflectionResult {
  const result: SelfLearningReflectionResult = {
    correctionSaved: false,
    episodeIndexed: false,
    lessonRecorded: false,
    distilledSkillName: null,
    skillsUpdated: 0,
    repoRulesSaved: 0,
    habitPromoted: null,
    sessionDocUpdated: false,
  };
  if (options.autoMemoryEnabled === false || trace.outcome === "aborted") {
    return result;
  }
  if (options.ownerId && trace.workspaceScope) {
    const policy = getLearningPolicy({
      ownerId: options.ownerId,
      workspaceScope: trace.workspaceScope,
      baseDataDir: options.baseDataDir,
    });
    if (!policy.autoMemoryEnabled || !policy.allowWrite || policy.frozen) {
      return result;
    }
  }

  try {
    const correction = detectUserCorrection(options.userMessage);

    // 1. Update skill telemetry for skills activated in this turn (and mark correction on prior skills if corrected)
    if (correction && Array.isArray(options.previousTurnSkills)) {
      for (const prevSkill of options.previousTurnSkills) {
        if (
          recordSkillOutcome({
            skillName: prevSkill,
            outcome: "correction",
            durationMs: trace.durationMs,
            error: correction.title,
            baseDataDir: options.baseDataDir,
          })
        ) {
          result.skillsUpdated++;
        }
      }
    }

    const turnOutcomeForSkills: "success" | "failure" =
      trace.outcome === "success" && trace.unrecoveredErrors === 0 ? "success" : "failure";
    const firstErr = trace.tools.find((t) => !t.ok)?.error;
    for (const skillName of trace.skillsActivated) {
      if (
        recordSkillOutcome({
          skillName,
          outcome: turnOutcomeForSkills,
          durationMs: trace.durationMs,
          error: turnOutcomeForSkills === "failure" ? firstErr : undefined,
          baseDataDir: options.baseDataDir,
        })
      ) {
        result.skillsUpdated++;
      }
    }

    // 2. Persist explicit user corrections / preferences with strict workspace isolation
    if (correction) {
      const targetScope = resolveCorrectionScope(options.userMessage, trace.workspaceScope);
      if (targetScope) {
        const up = upsertEpisodicMemory({
          scope: targetScope,
          category: correction.category,
          topicKey: correction.topicKey,
          title: correction.title,
          content: correction.rule,
          confidence: 0.94,
          sourceTurnId: trace.turnId,
          baseDataDir: options.baseDataDir,
        });
        if (up.ok) {
          result.correctionSaved = true;
          // Mirror into global USER.md only for explicitly cross-project global rules
          if (targetScope === "global") {
            manageMemoryEntry({
              action: "add",
              target: "user",
              content: `[${correction.category}] ${correction.rule}`,
              baseDataDir: options.baseDataDir,
            });
          }
        }
      }
    }

    // 3. Index substantive completed turns into SQLite FTS5 episodic memory
    const isSubstantive =
      trace.outcome === "success" &&
      (trace.tools.length >= 2 || options.assistantReply.trim().length >= 450);

    if (isSubstantive) {
      const uniqueToolNames = Array.from(new Set(trace.tools.map((t) => t.name))).slice(0, 8);
      const targets = Array.from(
        new Set(trace.tools.map((t) => t.target).filter((x): x is string => Boolean(x)))
      ).slice(0, 5);
      const cleanPrompt = options.userMessage.replace(/\s+/g, " ").trim().slice(0, 140);
      const cleanReplySnippet = options.assistantReply
        .replace(/```[\s\S]*?```/g, "[code]")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 420);

      const episodeContent = [
        `Request: ${cleanPrompt}`,
        uniqueToolNames.length > 0 ? `Tools: ${uniqueToolNames.join(", ")}` : "",
        targets.length > 0 ? `Targets: ${targets.join(", ")}` : "",
        `Outcome: ${cleanReplySnippet}`,
      ]
        .filter(Boolean)
        .join(" | ");

      const ep = upsertEpisodicMemory({
        scope: trace.workspaceScope || "global",
        category: trace.recoveredErrors > 0 ? "workflow" : "episode",
        topicKey: normalizeMemoryTopicKey(`${trace.turnMode} ${cleanPrompt}`),
        title: `${trace.turnMode}: ${cleanPrompt.slice(0, 80)}`,
        content: episodeContent,
        confidence: trace.recoveredErrors > 0 ? 0.9 : 0.78,
        sourceTurnId: trace.turnId,
        baseDataDir: options.baseDataDir,
      });
      if (ep.ok) {
        result.episodeIndexed = true;
      }
    }

    // 4. Autonomous Closed-Loop Procedural Skill Distillation:
    // Only distill reusable procedural skills from genuine engineering/automation workflows that
    // encountered & recovered from a real procedural failure — NEVER from pure web-search Q&A,
    // ad-hoc general chat exploration with generic `exitCode=1`, malformed tool schemas, or loop nudges.
    const NON_PROCEDURAL_ERROR_RE =
      /^(?:(?:failed|error)\.?$|exitcode\s*=\s*\d+$|no relevant search results|command is empty|invalid\s+\w+\s+arguments|already_in_context|loop breaker|exploration|web research budget|file read cap)/i;
    const realFailedSteps = trace.tools
      .filter((t) => {
        if (t.ok) return false;
        if (t.name === "web_search" || t.name === "scrape_url") return false;
        const err = (t.error || "").trim();
        if (!err || NON_PROCEDURAL_ERROR_RE.test(err)) return false;
        return true;
      })
      .slice(0, 3);
    const hasDurableEngineeringTool = trace.tools.some(
      (t) =>
        t.ok &&
        (t.name === "write_file" ||
          t.name === "edit_file" ||
          t.name === "run_verification" ||
          t.name === "preview_web" ||
          t.name === "control_app" ||
          t.name.startsWith("mcp__"))
    );
    const isEngineeringOrDesktopMode =
      trace.turnMode === "coding" || trace.turnMode === "desktop";
    const qualifiesForAutoDistill =
      trace.outcome === "success" &&
      trace.tools.length >= 4 &&
      trace.recoveredErrors >= 1 &&
      trace.unrecoveredErrors === 0 &&
      isEngineeringOrDesktopMode &&
      realFailedSteps.length >= 1 &&
      hasDurableEngineeringTool;

    if (qualifiesForAutoDistill) {
      const failedSteps = realFailedSteps;
      const succeedingTools = Array.from(
        new Set(trace.tools.filter((t) => t.ok).map((t) => t.name))
      ).slice(0, 8);
      // Language-agnostic semantic slug derivation:
      // Prefer concrete technical targets from verified tool calls (file basenames, paths,
      // extensions) plus code-shaped tokens, never brittle natural-language word lists.
      const targetTokens = trace.tools
        .map((t) => (typeof t.target === "string" ? t.target : ""))
        .filter(Boolean)
        .flatMap((raw) => {
          const base = raw.split(/[\\/]/).pop() ?? raw;
          const cleanBase = base.replace(/\.(?:test|spec)\.[a-z0-9]+$/i, "").replace(/\.[a-z0-9]+$/i, "");
          return normalizeMemoryTopicKey(cleanBase)
            .split("-")
            .filter((tok) => tok.length >= 3 && !/^\d+$/.test(tok) && !/^(src|lib|app|dist|test|tests|index|main|page|route|utils|helper|helpers|package|tsconfig|config|json|file|files)$/.test(tok));
        });
      const promptTechTokens = Array.from(
        new Set(
          (options.userMessage.match(/[a-zA-Z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|py|rs|go|sql|css|html)|`([a-zA-Z0-9_-]{3,24})`|([a-z]+(?:_[a-z]+)+|[a-z]+[A-Z][a-zA-Z]+)/g) ?? [])
            .map((m) => normalizeMemoryTopicKey(m.replace(/[`]/g, "").replace(/\.[a-z0-9]+$/i, "")))
            .flatMap((s) => s.split("-"))
            .filter((tok) => tok.length >= 3 && !/^\d+$/.test(tok))
        )
      );
      const uniqueTargets = Array.from(new Set(targetTokens));
      const domainTokens = Array.from(new Set([...uniqueTargets, ...promptTechTokens])).slice(0, 5);
      const fallbackTools = succeedingTools
        .map((t) => normalizeMemoryTopicKey(t))
        .filter((t) => t && t !== "run-command" && t !== "read-file" && t !== "list-files")
        .slice(0, 2);
      const slugParts = (domainTokens.length >= 2 ? domainTokens : [...domainTokens, ...fallbackTools]).slice(0, 3);
      const topicSlug = slugParts.join("-") || "workflow";
      const skillName = `learned-${trace.turnMode}-${topicSlug}`.slice(0, 48);
      const triggers = Array.from(new Set([...domainTokens, ...fallbackTools])).slice(0, 5);

      // Deduplicate pitfalls by normalized signature so repeated tool errors do not clutter SKILL.md
      const seenPitfallSigs = new Set<string>();
      const uniquePitfalls: string[] = [];
      for (const f of failedSteps) {
        const errText = (f.error || "failure").replace(/\s+/g, " ").trim().slice(0, 180);
        const sig = `${f.name}:${errText.toLowerCase()}`;
        if (seenPitfallSigs.has(sig)) continue;
        seenPitfallSigs.add(sig);
        uniquePitfalls.push(`Guard against ${f.name} error: ${errText}`);
        if (uniquePitfalls.length >= 6) break;
      }

      const lessonBody = [
        `Mode: ${trace.turnMode} (${trace.tools.length} tool calls, ${trace.recoveredErrors} recovered errors).`,
        `Pitfalls hit & recovered:`,
        ...uniquePitfalls.map((p) => `- ${p}`),
        `Verified tool sequence that succeeded: ${succeedingTools.join(" -> ")}.`,
      ].join("\n");

      const distilled =
        triggers.length >= 2 && Boolean(topicSlug)
          ? distillProceduralSkill({
              name: skillName,
              description: `Auto-distilled verified ${trace.turnMode} workflow from self-recovered run (${topicSlug})`,
              triggers,
              procedure: [
                `Use this proven tool sequence for ${trace.turnMode} tasks: ${succeedingTools.join(" -> ")}.`,
                "Verify outputs cleanly before concluding and avoid repeating the failure modes below.",
              ],
              pitfalls: uniquePitfalls,
              verification: `Confirm zero unrecovered tool errors across ${succeedingTools.join(", ")}.`,
              autoDistilled: true,
              baseSkillsDir: options.skillsDir,
            })
          : { ok: false, slug: undefined };

      result.lessonRecorded = recordTurnLesson({
        turnId: trace.turnId,
        conversationId: trace.conversationId,
        workspaceScope: trace.workspaceScope,
        turnMode: trace.turnMode,
        summary: options.userMessage.replace(/\s+/g, " ").trim().slice(0, 180),
        lesson: lessonBody,
        distilledSkill: distilled.ok ? distilled.slug : null,
        baseDataDir: options.baseDataDir,
      });

      if (options.ownerId && options.receiptId && trace.workspaceScope) {
        recordConfirmedLessonCandidate({
          ownerId: options.ownerId,
          workspaceScope: trace.workspaceScope,
          patternKey: topicSlug || skillName,
          symptom: failedSteps[0]?.error || "Confirmed procedural failure",
          precondition: `Mode ${trace.turnMode} in ${trace.workspaceScope}`,
          action: `Apply verified tool sequence: ${succeedingTools.join(" -> ")}`,
          expectedResult: "Verification passes with zero unrecovered tool errors.",
          counterexample: "Do not apply when verification receipt or scope mismatches.",
          source: "turn_failure_fix",
          evidence: {
            reproductionCommand: failedSteps[0]?.name || "run_verification",
            failureSummary: failedSteps[0]?.error || "failure",
            changeSummary: `Recovered via ${succeedingTools.join(", ")}`,
            receiptId: options.receiptId,
            receiptWorkspaceScope: trace.workspaceScope,
            verificationPassed: trace.outcome === "success" && trace.unrecoveredErrors === 0,
          },
          autoMemoryEnabledOverride: options.autoMemoryEnabled,
          baseDataDir: options.baseDataDir,
        });
      }

      if (distilled.ok && distilled.slug) {
        result.distilledSkillName = distilled.slug;
        // Register in skill lifecycle ledger as candidate (never silently enabled without evaluation)
        createLearnedSkillCandidate({
          slug: distilled.slug,
          scope: trace.workspaceScope,
          goal: `Auto-distilled verified ${trace.turnMode} workflow from self-recovered run`,
          prerequisites: [`Mode: ${trace.turnMode}`],
          triggers,
          procedure: [
            `Follow verified tool sequence: ${succeedingTools.join(" -> ")}.`,
            "Verify outputs cleanly before concluding.",
          ],
          failureControls: failedSteps.map(
            (f) => `Guard against ${f.name} error: ${(f.error || "failure").slice(0, 120)}`
          ),
          verificationEvidence: `Zero unrecovered tool errors across ${succeedingTools.join(", ")}.`,
          prohibitions: ["Do not skip verification or widen tool policy."],
          verificationPassed: trace.outcome === "success" && trace.unrecoveredErrors === 0,
          evidenceFresh: true,
          autoMemoryEnabled: options.autoMemoryEnabled,
          filePath: distilled.filePath,
          baseDataDir: options.baseDataDir,
        });
      }
    }

    // 5. Repo-Specific Operational Self-Learning (<200 token turn-start brief):
    // Deterministically extract & persist verified test/verify/build commands + recovered
    // repo pitfalls strictly scoped to this repository.
    const repoLearning = persistRepoOperationalRules(trace, {
      workspaceScope: trace.workspaceScope,
      cwd: options.cwd,
      baseDataDir: options.baseDataDir,
    });
    result.repoRulesSaved = repoLearning.savedCount;

    // 6. Global 2-Tier Behavioral Habit Observation (~/.bitter-ai/HABITS.md):
    // Detects explicit habits immediately & promotes implicit repeated workflows at 2x repeats,
    // sharing the same server-side workspace scope policy as episodic corrections.
    const habitObs = observeTurnForHabits({
      userMessage: options.userMessage,
      cwd: options.cwd,
      workspaceScope: trace.workspaceScope,
      baseDataDir: options.baseDataDir,
    });
    if (habitObs.promotedHabit) {
      result.habitPromoted = habitObs.promotedHabit.id;
    }

    // 7. Rolling Per-Session Docs (session.md + live task.md):
    // Persists active goal, checklist, verified commands, touched files, and pending items.
    if (trace.conversationId) {
      const updatedDoc = updateSessionStateDoc(trace, {
        userMessage: options.userMessage,
        assistantReply: options.assistantReply,
        cwd: options.cwd,
        baseDataDir: options.baseDataDir,
      });
      syncSessionTaskDocFromTurn(trace, {
        userMessage: options.userMessage,
        assistantReply: options.assistantReply,
        baseDataDir: options.baseDataDir,
      });
      result.sessionDocUpdated = Boolean(updatedDoc);
    }
  } catch {
    // Background reflection must never throw into request lifecycle
  }

  return result;
}
