
import {
  findSkillByRef,
  formatInvokedSkillBlock,
} from "@/lib/skills/runtime-bridge";
import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export function handleReadSkill(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    enabledSkills,
    loadedSkillSlugs,
    send,
    usedSkillsMap,
    syncSkillsUsed,
    chatMessages,
    call,
   } = context;
  const rawRequested = String(args.name ?? args.skill ?? args.slug ?? "").trim();
  const matched = findSkillByRef(rawRequested, enabledSkills);
  const matchedSlugLower = matched?.slug.toLowerCase() || "";
  const alreadyLoaded = Boolean(matchedSlugLower && loadedSkillSlugs.has(matchedSlugLower));
  if (!alreadyLoaded) {
    send("tool_call", {
      name: "read_skill",
      path: matched?.name || rawRequested,
    });
  }
  let formattedContent = "";
  if (matched) {
    loadedSkillSlugs.add(matchedSlugLower);
    usedSkillsMap.set(matched.slug, {
      slug: matched.slug,
      name: matched.name,
      mode: "auto",
      sourceLabel: matched.sourceLabel,
    });
    if (!alreadyLoaded) {
      const { block, delegatedSkills } = formatInvokedSkillBlock(matched, enabledSkills, {
        maxChars: 12_000,
      });
      formattedContent = block;
      for (const delegated of delegatedSkills) {
        loadedSkillSlugs.add(delegated.slug.toLowerCase());
        usedSkillsMap.set(delegated.slug, {
          slug: delegated.slug,
          name: delegated.name,
          mode: "auto",
          sourceLabel: delegated.sourceLabel,
        });
      }
    }
    syncSkillsUsed();
  }
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: matched
      ? alreadyLoaded
        ? JSON.stringify({
            ok: true,
            alreadyLoaded: true,
            slug: matched.slug,
            note: "This skill is already loaded in your active context. Do not call read_skill for it again; follow its instructions directly.",
          })
        : formattedContent
      : JSON.stringify({
          error: `Skill "${rawRequested}" is not installed or is currently disabled.`,
        }),
  });
}
