import { describe, expect, it, vi } from "vitest";
import {
  extractSkillDir,
  findSkillByRef,
  formatInvokedSkillBlock,
  hasDisableModelInvocationFrontmatter,
  hasMultiRoundInterviewContext,
  isInteractiveQuestionSkill,
  resolveDelegatedSkills,
  resolveSkillToolAlias,
  SKILL_RUNTIME_BRIDGE_BLOCK,
  type RuntimeSkillLike,
} from "@/lib/skills/runtime-bridge";
import { extractImplicitUserQuestion } from "@/lib/stream-guard/turn-detectors";
import { handleAskUser } from "@/lib/chat/tools/interaction-tools";
import { prepareTurnCatalog } from "@/lib/chat/turn-tool-catalog";
import type { InstalledSkill } from "@/lib/skills/types";

const GRILL_ME_SKILL: InstalledSkill = {
  id: "bitter:bitter-ai:grill-me",
  slug: "grill-me",
  name: "grill-me",
  description: "A relentless interview to sharpen a plan or design.",
  sourceKind: "bitter",
  sourceLabel: "Bitter AI",
  filePath: "C:\\Users\\Administrator\\.bitter-ai\\skills\\grill-me\\SKILL.md",
  enabled: true,
  removable: true,
  content: `---
name: grill-me
description: A relentless interview to sharpen a plan or design.
disable-model-invocation: true
---

Call the Skill tool with "grilling".`,
};

const GRILLING_SKILL: InstalledSkill = {
  id: "bitter:bitter-ai:grilling",
  slug: "grilling",
  name: "grilling",
  description: "Grill the user relentlessly about a plan, decision, or idea.",
  sourceKind: "bitter",
  sourceLabel: "Bitter AI",
  filePath: "C:\\Users\\Administrator\\.bitter-ai\\skills\\grilling\\SKILL.md",
  enabled: true,
  removable: true,
  content: `---
name: grilling
description: Grill the user relentlessly about a plan, decision, or idea.
---

Interview the user relentlessly until you reach a shared understanding.`,
};

const NORMAL_SKILL: InstalledSkill = {
  id: "bitter:bitter-ai:ts-refactor",
  slug: "ts-refactor",
  name: "ts-refactor",
  description: "Refactor TypeScript modules cleanly.",
  sourceKind: "bitter",
  sourceLabel: "Bitter AI",
  filePath: "C:\\Users\\Administrator\\.bitter-ai\\skills\\ts-refactor\\SKILL.md",
  enabled: true,
  removable: true,
  content: `---
name: ts-refactor
description: Refactor TypeScript modules cleanly.
---

Extract pure helpers and keep types strict.`,
};

describe("Universal GitHub skill runtime bridge", () => {
  it("translates foreign Claude Code / Antigravity / Codex tool aliases", () => {
    expect(resolveSkillToolAlias("AskUserQuestion")).toBe("ask_user");
    expect(resolveSkillToolAlias("ask_question")).toBe("ask_user");
    expect(resolveSkillToolAlias("Skill")).toBe("read_skill");
    expect(resolveSkillToolAlias("load_skill")).toBe("read_skill");
    expect(resolveSkillToolAlias("Bash")).toBe("run_command");
    expect(resolveSkillToolAlias("TodoWrite")).toBe("update_plan");
    expect(resolveSkillToolAlias("EnterPlanMode")).toBe("present_plan");
    expect(resolveSkillToolAlias("Agent")).toBe("spawn_subagents");
    expect(resolveSkillToolAlias("read_file")).toBe("read_file");
  });

  it("auto-resolves wrapper/delegation skills and attaches runtime bridge + skill_dir", () => {
    const delegated = resolveDelegatedSkills(GRILL_ME_SKILL, [GRILL_ME_SKILL, GRILLING_SKILL]);
    expect(delegated.map((s) => s.slug)).toEqual(["grilling"]);

    const { block } = formatInvokedSkillBlock(GRILL_ME_SKILL, [GRILL_ME_SKILL, GRILLING_SKILL]);
    expect(block).toContain(SKILL_RUNTIME_BRIDGE_BLOCK);
    expect(block).toContain('skill_dir="C:\\Users\\Administrator\\.bitter-ai\\skills\\grill-me"');
    expect(block).toContain('<delegated_skill name="grilling" slug="grilling" from="grill-me"');
    expect(extractSkillDir("builtin://bitter-concise/SKILL.md")).toBeNull();
  });

  it("respects disable-model-invocation frontmatter and fuzzy skill refs", () => {
    expect(hasDisableModelInvocationFrontmatter(GRILL_ME_SKILL.content)).toBe(true);
    expect(hasDisableModelInvocationFrontmatter(GRILLING_SKILL.content)).toBe(false);
    expect(findSkillByRef("mattpocock/skills/grill_me", [GRILL_ME_SKILL])?.slug).toBe("grill-me");
  });

  it("keeps ask_user unlocked across multi-round interview turns while still locking normal tasks", () => {
    expect(isInteractiveQuestionSkill(GRILL_ME_SKILL)).toBe(true);
    expect(isInteractiveQuestionSkill(NORMAL_SKILL)).toBe(false);

    const grillHistory = [
      { role: "user", content: "1. Project mana?\n→ saya rencana mau bikin project website", tool_calls: null },
      {
        id: "msg-a1",
        role: "assistant",
        content: "Silakan pilih opsi di atas untuk melanjutkan.",
        tool_calls: [{ kind: "ask_user", status: "pending" }],
      },
      { role: "user", content: "/grill-me", tool_calls: null },
    ];
    expect(hasMultiRoundInterviewContext(grillHistory, [GRILL_ME_SKILL, GRILLING_SKILL])).toBe(true);

    const grillCatalog = prepareTurnCatalog({
      mcpBindings: [],
      isLocalMode: true,
      localCwd: "C:\\Projects",
      enabledSkills: [GRILL_ME_SKILL, GRILLING_SKILL],
      isPlanMode: false,
      agentPrefs: { autoMemoryEnabled: true, localOnlyPrivacyMode: false } as never,
      historyRows: grillHistory,
      message: "1. Project mana?\n→ saya rencana mau bikin project website",
      isDesktopControlTurn: false,
      controlDeviceAuthorized: false,
      modelChain: ["mock"],
    });
    expect(grillCatalog.lockSecondInterview).toBe(false);
    expect(grillCatalog.allowedAgentToolNames.has("ask_user")).toBe(true);
    expect(grillCatalog.noSecondInterviewBlock).toContain("<active_interview_mode>");

    // Normal non-interview conversation after ask_user still locks second interview
    const normalHistory = [
      { role: "user", content: "1. Pilih stack?\n→ Next.js", tool_calls: null },
      {
        id: "msg-a2",
        role: "assistant",
        content: "Pilih stack.",
        tool_calls: [{ kind: "ask_user", status: "pending" }],
      },
      { role: "user", content: "buatkan dashboard", tool_calls: null },
    ];
    const normalCatalog = prepareTurnCatalog({
      mcpBindings: [],
      isLocalMode: true,
      localCwd: "C:\\Projects",
      enabledSkills: [NORMAL_SKILL],
      isPlanMode: false,
      agentPrefs: { autoMemoryEnabled: true, localOnlyPrivacyMode: false } as never,
      historyRows: normalHistory,
      message: "1. Pilih stack?\n→ Next.js",
      isDesktopControlTurn: false,
      controlDeviceAuthorized: false,
      modelChain: ["mock"],
    });
    expect(normalCatalog.lockSecondInterview).toBe(true);
    expect(normalCatalog.allowedAgentToolNames.has("ask_user")).toBe(false);
  });

  it("handles Claude Code AskUserQuestion object options and single-question top-level args", () => {
    const sent: Array<{ event: string; payload: unknown }> = [];
    const collected: unknown[] = [];
    const chatMessages: Array<{ role: string; tool_call_id?: string; content?: string }> = [];
    const toolStep = { emittedInteractiveAskUser: false, emittedInteractivePlan: false, blockedCallsInStep: 0 };

    handleAskUser({
      args: {
        question: "Website jenis apa yang ingin kamu buat?",
        options: [
          { label: "Landing Page (Recommended)", description: "Profil produk atau bisnis" },
          { label: "Web App / SaaS", description: "Aplikasi interaktif dengan login" },
        ],
      },
      collectedToolItems: collected as never,
      call: { id: "call_1", name: "ask_user", arguments: "{}" },
      send: ((event: string, payload: unknown) => sent.push({ event, payload })) as never,
      chatMessages: chatMessages as never,
      toolStep,
    } as never);

    expect(toolStep.emittedInteractiveAskUser).toBe(true);
    const askEvent = sent.find((e) => e.event === "ask_user");
    expect(askEvent).toBeTruthy();
    const q = (askEvent?.payload as { questions: Array<{ question: string; options: string[] }> }).questions[0];
    expect(q.question).toBe("Website jenis apa yang ingin kamu buat?");
    expect(q.options[0]).toContain("Landing Page (Recommended)");
    expect(q.options[0]).not.toContain("[object Object]");
  });
});

describe("extractImplicitUserQuestion multi-question fallbacks", () => {
  it("extracts Q1..Q5 grilling rounds even when longer than 2000 chars", () => {
    const padding = "Context summary line with observed workspace details. ".repeat(35);
    const grillReply = `${padding}

❓ **Q1** - **Target Scope**: Should we focus this grill session exclusively on \`FreeLLM - Software - Bitter\`?

➡️ Yes — target \`FreeLLM - Software - Bitter\`, since it is the active full-stack repo.

---

❓ **Q2** - **Interview Objective**: Should we grill a concrete feature or architecture decision?

➡️ Yes — stress-test the next planned feature/architecture decision.

---

Reply with your choices and I will start Round 2.`;

    expect(grillReply.length).toBeGreaterThan(2000);
    const extracted = extractImplicitUserQuestion(grillReply);
    expect(extracted).not.toBeNull();
    expect(extracted).toHaveLength(2);
    expect(extracted?.[0].question).toContain("Target Scope");
    expect(extracted?.[0].options[0]).toContain("(Recommended)");
    expect(extracted?.[1].question).toContain("Interview Objective");
  });

  it("extracts bulleted Indonesian decision questions when model falls back to text", () => {
    const reply = `Keputusan desain yang perlu dikunci dalam 1 balasan singkat:
- **Jenis dan tujuan**: landing page, portfolio, dashboard SaaS, atau e-commerce?
- **Stack dan data**: statis murni, Next.js dengan Tailwind, atau full-stack dengan database?

Balas satu baris bebas nanti langsung saya kerjakan.`;

    const extracted = extractImplicitUserQuestion(reply);
    expect(extracted).not.toBeNull();
    expect(extracted).toHaveLength(2);
    expect(extracted?.[0].question).toContain("Jenis dan tujuan");
    expect(extracted?.[0].options.length).toBeGreaterThanOrEqual(2);
  });

  it("does not false-trigger on regular prose summaries", () => {
    const normalReply = "Perubahan berhasil diterapkan pada 3 file dan seluruh test lulus tanpa error.";
    expect(extractImplicitUserQuestion(normalReply)).toBeNull();
  });

  it("guards against delegation cycles", () => {
    const a: RuntimeSkillLike = {
      slug: "skill-a",
      name: "skill-a",
      description: "Wrapper A",
      content: 'Call the Skill tool with "skill-b".',
    };
    const b: RuntimeSkillLike = {
      slug: "skill-b",
      name: "skill-b",
      description: "Wrapper B",
      content: 'Call the Skill tool with "skill-a".',
    };
    const res = resolveDelegatedSkills(a, [a, b]);
    expect(res.map((s) => s.slug)).toEqual(["skill-b"]);
    vi.restoreAllMocks();
  });
});
