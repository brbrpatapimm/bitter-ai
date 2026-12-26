import { invokeTauri, isTauriDesktop } from "@/lib/tauri";
import type { CommandRequest, FileProposal, ImagePreviewItem } from "@/lib/types";

import type { ChatStreamEffects, StreamRun, StreamEventHandler } from "./chat-stream-context";

export function createToolEvents(effects: ChatStreamEffects, run: StreamRun): Record<string, StreamEventHandler> {
  const { targetWorkspaceId, isViewingThisStream } = run;
  const { setActiveQuestion, setActiveProposalId, setShowEditor, setRightTab } = effects.presentation;
  const { updateConvStream } = effects.stream;
  const { loadWorkspaceFiles } = effects.workspace;
  const { setLocalCwd } = effects.desktop;
  const { setTerminalEntries } = effects.terminal;
  return {
    image_preview(payload) {
      const imgItem = payload as unknown as ImagePreviewItem;
      if (imgItem && typeof imgItem.dataUrl === "string") {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: [...cur.tools, imgItem],
        }));
      }
    },
    visual_diff(payload) {
      const diffItem = payload as unknown as import("@/lib/types").VisualDiffItem;
      if (diffItem && typeof diffItem.beforeDataUrl === "string" && typeof diffItem.afterDataUrl === "string") {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: [...cur.tools, diffItem],
        }));
      }
    },
    live_update(payload) {
      const liveItem = payload as unknown as import("@/lib/types").LiveUpdateItem;
      if (liveItem && typeof liveItem.text === "string" && liveItem.text.trim()) {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: cur.tools.some((t) => t.id === liveItem.id)
            ? cur.tools
            : [...cur.tools, liveItem],
        }));
      }
    },
    ui_references(payload) {
      const uiItem = payload as unknown as import("@/lib/types").UiReferenceShowcaseItem;
      if (uiItem && Array.isArray(uiItem.options) && uiItem.options.length > 0) {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: [...cur.tools, uiItem],
        }));
      }
    },
    skills_used(payload) {
      const skillsItem = payload as unknown as import("@/lib/types").SkillsUsedItem;
      if (skillsItem && Array.isArray(skillsItem.skills)) {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: [...cur.tools.filter((t) => t.kind !== "skills_used"), skillsItem],
        }));
      }
    },
    ask_user(payload) {
      const qItem = payload as unknown as import("@/lib/types").UserQuestionItem;
      if (qItem && Array.isArray(qItem.questions) && qItem.questions.length > 0) {
        if (isViewingThisStream()) {
          setActiveQuestion(qItem);
        }
        if (run.hadDesktopControlTool && isTauriDesktop()) {
          void invokeTauri("focus_main_window").catch(() => { });
        }
      }
    },
    clear_ask_user() {
      if (isViewingThisStream()) {
        setActiveQuestion(null);
      }
    },
    research_sources(payload) {
      const rItem = payload as unknown as import("@/lib/types").ResearchSourcesItem;
      if (rItem && Array.isArray(rItem.sources)) {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: [...cur.tools, rItem],
        }));
      }
    },
    plan_approval(payload) {
      const pItem = payload as unknown as import("@/lib/types").PlanApprovalItem;
      if (pItem && pItem.kind === "plan_approval") {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: [...cur.tools.filter((t) => t.kind !== "plan_approval"), pItem],
        }));
      }
    },
    follow_up_chips(payload) {
      const cItem = payload as unknown as import("@/lib/types").FollowUpSuggestionsItem;
      if (cItem && Array.isArray(cItem.chips)) {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: [...cur.tools.filter((t) => t.kind !== "follow_up_chips"), cItem],
        }));
      }
    },
    proposal(payload) {
      const prop = payload as unknown as FileProposal;
      updateConvStream(run.streamKey, (cur) => ({
        ...cur,
        tools: [...cur.tools, prop],
      }));
      if (isViewingThisStream() && prop.status === "pending") {
        setActiveProposalId(prop.id);
      }
      if (prop.status === "applied") {
        loadWorkspaceFiles(targetWorkspaceId).catch(() => { });
      } else if (isViewingThisStream() && prop.status === "pending") {
        setShowEditor(true);
        setRightTab("diff");
      }
    },
    command_request(payload) {
      const cmdPayload = payload as unknown as CommandRequest & { cwd?: string };
      updateConvStream(run.streamKey, (cur) => ({
        ...cur,
        tools: [...cur.tools, cmdPayload],
      }));
      if (cmdPayload.cwd && isViewingThisStream()) {
        setLocalCwd(cmdPayload.cwd);
      }
      if (cmdPayload.status === "executed" && isViewingThisStream()) {
        setTerminalEntries((prev) => [
          ...prev,
          {
            id: `${cmdPayload.id}_${Date.now()}`,
            command: cmdPayload.command,
            output: cmdPayload.output ?? "",
            exitCode: cmdPayload.exitCode ?? 0,
          },
        ]);
      }
    },
  };
}
