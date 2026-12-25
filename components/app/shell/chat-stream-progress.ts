import { type LiveIntelligenceEvent } from "@/components/app/overview-panel";
import type { PlanStep, SubagentGroupItem } from "@/lib/types";
import type { PersistedGoalState } from "@/lib/chat/goal-mode";

import type { ChatStreamEffects, StreamRun, StreamEventHandler } from "./chat-stream-context";
import { summarizePreview } from "./chat-stream-preview";

const toolLabels = new Map([
  ["spawn_subagents", "Running parallel sub-agents"],
  ["message_subagent", "Messaging sub-agent"],
  ["solve_with_tournament", "Running cross-family tournament"],
  ["adversarial_critic", "Running adversarial diff critic"],
  ["lsp_query", "Querying persistent LSP"],
  ["semantic_code_search", "Semantic + AST code search"],
  ["repo_map", "Mapping repo architecture"],
  ["find_callers", "Finding symbol callers"],
  ["read_symbol", "Reading symbol source"],
  ["search_code", "Searching codebase"],
  ["find_symbol", "Finding symbol references"],
  ["get_dependency_graph", "Analyzing dependency graph"],
  ["git_inspect", "Inspecting Git repository"],
  ["git_action", "Running Git action"],
  ["edit_file", "Editing file"],
  ["run_verification", "Running verification checks"],
  ["list_checkpoints", "Listing checkpoints"],
  ["rollback_checkpoint", "Rolling back checkpoint"],
  ["web_search", "Searching the web"],
  ["scrape_url", "Scraping webpage"],
  ["inspect_image", "Analyzing image"],
  ["read_skill", "Reading skill"],
  ["save_memory", "Saving to memory"],
  ["mcp_tool", "Calling MCP tool"],
  ["capture_screenshot", "Capturing desktop screen"],
  ["compare_screenshots", "Comparing visual diff"],
  ["inspect_app_ui", "Inspecting desktop app UI"],
  ["control_app", "Controlling desktop app"],
  ["ask_user", "Asking for your input"],
  ["get_screen_activity", "Checking active windows"],
  ["list_files", "Listing directory"],
  ["read_file", "Reading file"],
  ["write_file", "Writing file"],
  ["run_command", "Running command"],
]);

export function createProgressEvents(effects: ChatStreamEffects, run: StreamRun): Record<string, StreamEventHandler> {
  const { fgSessionKey, isViewingThisStream } = run;
  const { updateConvStream, setLiveContextStats, setLiveIntelligenceEvents, setGoalStateForConv } = effects.stream;
  const { setBgSessions } = effects.background;
  return {
    tool_call(payload) {
      const stepName = String(payload.name ?? "tool");
      if (
        stepName === "control_app" ||
        stepName === "capture_screenshot" ||
        stepName === "compare_screenshots" ||
        stepName === "inspect_app_ui"
      ) {
        run.hadDesktopControlTool = true;
      }
      const stepLabel = toolLabels.get(stepName) ?? stepName;
      const detail = payload.path
        ? `${payload.path}${typeof payload.count === "number" ? ` (${payload.count})` : ""}`
        : typeof payload.count === "number"
          ? `${payload.count} files`
          : undefined;

      updateConvStream(run.streamKey, (cur) => ({
        ...cur,
        steps: [
          ...cur.steps,
          {
            id: `step_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: stepName,
            label: stepLabel,
            detail,
          },
        ],
      }));
      setBgSessions((prev) =>
        prev.map((s) =>
          s.key === fgSessionKey
            ? {
              ...s,
              latestStep: detail ? `${stepLabel} · ${detail}` : stepLabel,
              updatedAt: Date.now(),
            }
            : s
        )
      );
    },
    status(payload) {
      const statusMsg =
        typeof payload.message === "string" && payload.message
          ? payload.message
          : null;
      if (statusMsg) {
        updateConvStream(run.streamKey, (cur) => ({ ...cur, status: statusMsg }));
        setBgSessions((prev) =>
          prev.map((s) =>
            s.key === fgSessionKey
              ? { ...s, latestStep: statusMsg, updatedAt: Date.now() }
              : s
          )
        );
      }
    },
    replace_text(payload) {
      if (run.terminalLocked || run.controller.signal.aborted) return;
      run.flushPendingDelta();
      const nextText = typeof payload.text === "string" ? payload.text : "";
      run.streamTextAccum = nextText;
      updateConvStream(run.streamKey, (cur) => ({ ...cur, text: nextText }));
      setBgSessions((prev) =>
        prev.map((s) =>
          s.key === fgSessionKey
            ? { ...s, preview: summarizePreview(nextText), updatedAt: Date.now() }
            : s
        )
      );
    },
    delta(payload) {
      if (run.terminalLocked || run.controller.signal.aborted) return;
      const chunkTxt = typeof payload.text === "string" ? payload.text : "";
      run.streamTextAccum += chunkTxt;
      run.pendingDeltaChunk += chunkTxt;
      if (run.deltaFlushTimer === null) {
        run.deltaFlushTimer = window.setTimeout(run.flushPendingDelta, 32);
      }
      const now = Date.now();
      if (now - run.lastBgPreviewAt >= 500) {
        run.lastBgPreviewAt = now;
        const snapPreview = summarizePreview(run.streamTextAccum);
        setBgSessions((prev) =>
          prev.map((s) =>
            s.key === fgSessionKey
              ? { ...s, preview: snapPreview, updatedAt: now }
              : s
          )
        );
      }
    },
    context_stats(payload) {
      if (isViewingThisStream() && typeof payload.usagePct === "number") {
        setLiveContextStats({
          usedChars: Number(payload.usedChars ?? 0),
          maxChars: Number(payload.maxChars ?? 64_000),
          estTokens: Number(payload.estTokens ?? 0),
          maxTokens: Number(payload.maxTokens ?? 16_000),
          usagePct: Number(payload.usagePct ?? 0),
          level:
            payload.level === "critical" || payload.level === "warm"
              ? payload.level
              : "ok",
        });
      }
    },
    context_compacted(payload) {
      if (isViewingThisStream()) {
        const tier = payload.tier === "micro" ? "Micro-Compact" : "Semantic Compact";
        const pct = typeof payload.savedPct === "number" ? `-${payload.savedPct}%` : "";
        setLiveIntelligenceEvents((prev) => [
          ...prev.slice(-11),
          {
            id: `intel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            kind: "compaction",
            label: `${tier} ${pct}`.trim(),
            detail:
              typeof payload.deadEndsCount === "number" && payload.deadEndsCount > 0
                ? `${payload.deadEndsCount} dead-end(s) preserved`
                : undefined,
            ts: Date.now(),
          },
        ]);
      }
    },
    intelligence_event(payload) {
      if (isViewingThisStream() && typeof payload.label === "string") {
        const k = payload.kind;
        const kind: LiveIntelligenceEvent["kind"] =
          k === "fast_scout" ||
            k === "critic" ||
            k === "compaction" ||
            k === "tournament" ||
            k === "lsp" ||
            k === "memory"
            ? k
            : "lsp";
        setLiveIntelligenceEvents((prev) => [
          ...prev.slice(-11),
          {
            id: `intel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            kind,
            label: String(payload.label),
            detail: typeof payload.detail === "string" ? payload.detail : undefined,
            ts: Date.now(),
          },
        ]);
      }
    },
    subagent_update(payload) {
      const grpId = String(payload.id ?? "subgrp");
      if (Array.isArray(payload.agents)) {
        const dismissed = payload.dismissed === true || payload.agents.length === 0;
        updateConvStream(run.streamKey, (cur) => {
          if (dismissed) {
            return {
              ...cur,
              subagents: cur.subagents.filter((g) => g.id !== grpId),
            };
          }
          const idx = cur.subagents.findIndex((g) => g.id === grpId);
          const nextGrp: SubagentGroupItem = {
            id: grpId,
            kind: "subagent_group",
            agents: payload.agents as SubagentGroupItem["agents"],
            ...(payload.autoSpawned === true ? { autoSpawned: true } : {}),
          };
          const nextSubagents =
            idx >= 0
              ? cur.subagents.map((g, i) => (i === idx ? nextGrp : g))
              : [...cur.subagents, nextGrp];
          return { ...cur, subagents: nextSubagents };
        });
      }
    },
    plan(payload) {
      if (Array.isArray(payload.steps)) {
        const nextSteps = payload.steps as PlanStep[];
        updateConvStream(run.streamKey, (cur) => ({ ...cur, plan: nextSteps }));
      }
    },
    goal_state(payload) {
      const targetConvId =
        run.resolvedConvId ||
        (run.streamKey && !run.streamKey.startsWith("__draft__:") ? run.streamKey : null);
      if (!targetConvId) return;
      if (payload.goal && typeof payload.goal === "object") {
        setGoalStateForConv(targetConvId, payload.goal as PersistedGoalState);
      } else if (payload.goal === null) {
        setGoalStateForConv(targetConvId, null);
      }
    },
  };
}
