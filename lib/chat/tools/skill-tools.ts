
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
  const requested = String(args.name ?? "").trim().toLowerCase();
  const matched = enabledSkills.find(
    (s) =>
      s.slug.toLowerCase() === requested ||
      s.name.toLowerCase() === requested ||
      s.id.toLowerCase() === requested
  );
  const matchedSlugLower = matched?.slug.toLowerCase() || "";
  const alreadyLoaded = Boolean(matchedSlugLower && loadedSkillSlugs.has(matchedSlugLower));
  if (!alreadyLoaded) {
    send("tool_call", {
      name: "read_skill",
      path: matched?.name || requested,
    });
  }
  if (matched) {
    loadedSkillSlugs.add(matchedSlugLower);
    usedSkillsMap.set(matched.slug, {
      slug: matched.slug,
      name: matched.name,
      mode: "auto",
      sourceLabel: matched.sourceLabel,
    });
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
        : matched.content.slice(0, 12_000)
      : JSON.stringify({
          error: `Skill "${args.name}" is not installed or is currently disabled.`,
        }),
  });
}
