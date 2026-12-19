import { randomUUID } from "crypto";
import { runDeepResearch } from "@/lib/deep-research";
import type { ResearchSourcesItem } from "@/lib/types";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface RunAutomaticResearchInput {
  autoDeepResearch: PreparedChatTurn["autoDeepResearch"];
  agentPrefs: PreparedChatTurn["agentPrefs"];
  request: Request;
  isVaneSearchTurn: PreparedChatTurn["isVaneSearchTurn"];
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  syncPlanToClient: (persist?: boolean, allowEmpty?: boolean) => void;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  message: PreparedChatTurn["message"];
  canUseLocalFs: PreparedChatTurn["canUseLocalFs"];
  toolsUsed: string[];
  collectedToolItems: import("@/lib/types").AgentToolItem[];
  chatMessages: PreparedChatTurn["chatMessages"];
}

export async function runAutomaticResearch({
  autoDeepResearch,
  agentPrefs,
  request,
  isVaneSearchTurn,
  toolTurn,
  syncPlanToClient,
  send,
  message,
  canUseLocalFs,
  toolsUsed,
  collectedToolItems,
  chatMessages,
}: RunAutomaticResearchInput) {
  if (autoDeepResearch && !agentPrefs.localOnlyPrivacyMode && !request.signal.aborted) {
    const researchSteps = isVaneSearchTurn
      ? [
        "Plan search queries & sources",
        "Search & rank web sources",
        "Synthesize cited answer",
      ]
      : [
        "Plan research sub-queries",
        "Search & rank primary sources",
        "Run follow-up deep scrape",
        "Synthesize cited report",
      ];
    const setResearchPhase = (activeIdx: number) => {
      toolTurn.currentPlanSteps = researchSteps.map((title, idx) => ({
        title,
        status:
          idx < activeIdx
            ? ("done" as const)
            : idx === activeIdx
              ? ("in_progress" as const)
              : ("pending" as const),
      }));
      syncPlanToClient(true);
    };
    setResearchPhase(0);
    send("tool_call", {
      name: "deep_research",
      path: message.replace(/^\/(?:research|search)\s+/i, "").slice(0, 64),
    });
    const dr = await runDeepResearch(message, {
      mode: isVaneSearchTurn ? undefined : "quality",
      localCwd: canUseLocalFs ? toolTurn.currentLocalCwd : undefined,
      onProgress: (prog) => {
        if (prog.stage === "round1") {
          setResearchPhase(1);
        } else if (prog.stage === "round2" && !isVaneSearchTurn) {
          setResearchPhase(2);
        }
      },
    });
    if (dr.ok && dr.sources.length > 0) {
      toolTurn.hadDeepResearch = true;
      toolsUsed.push("deep_research");
      const researchItem: ResearchSourcesItem = {
        id: `research_${randomUUID().slice(0, 8)}`,
        kind: "research_sources",
        topic: dr.topic,
        queriesRun: dr.queriesRun,
        sources: dr.sources,
        durationMs: dr.durationMs,
        depth: dr.depth,
        localDocsCount: dr.localDocsCount,
        mode: dr.mode,
        focusSources: dr.focusSources,
        followUpQuestions: dr.followUpQuestions,
      };
      collectedToolItems.push(researchItem);
      send("research_sources", researchItem);
      setResearchPhase(researchSteps.length - 1);
      chatMessages.push({
        role: "system",
        content: [
          "<auto_deep_research_evidence>",
          `Bitter Vane Search (${dr.mode.toUpperCase()} · sources: ${dr.focusSources.join(", ")} · Depth ${dr.depth}) ALREADY gathered ${dr.sources.length} ranked sources (${dr.localDocsCount} local) across ${dr.queriesRun.length} queries in ${(dr.durationMs / 1000).toFixed(1)}s.`,
          dr.mode === "speed"
            ? "Give a crisp, well-structured, factual answer in the user's language with clickable single-bracket inline citations like `[domain](URL)` right at the end of claims (never double-bracket `[[1]]`)."
            : "Act as the Publisher and write a comprehensive, deeply structured, publication-grade cited answer in the user's language:",
          ...(dr.mode === "speed"
            ? []
            : [
              "- Start with an **Executive Summary** (3-4 high-signal bullets with concrete takeaways).",
              "- Organize into clear thematic sections with concrete numbers, dates, benchmarks, and a Markdown **Comparison / Summary Table** when comparing options.",
              "- Cite EVERY factual claim inline using clean single-bracket Markdown links like `[domain](URL)` (never double-bracket `[[1]]`) so Bitter AI renders them as compact U9 domain pills.",
              "- End with **Key Risks / Tradeoffs**, a concrete **Recommendation**, and a concise **References** list.",
            ]),
          "- If any provided source is off-topic or misses the exact entity the user asked for, proactively run a targeted `web_search` instead of relying on mismatched sources.",
          "",
          dr.evidenceBlock,
          "</auto_deep_research_evidence>",
        ].join("\n"),
      });
    } else {
      // Clear any in-progress research plan that yielded 0 sources so DB never saves a stuck spinner
      toolTurn.currentPlanSteps = [];
      syncPlanToClient(true, true);
    }
  }
}
