import "server-only";
import {
  isPureDesktopControlTurn,
  NON_DESKTOP_RESEARCH_OR_INFO_RE,
} from "@/lib/app-automation";
import {
  isControlDeviceAuthorized,
  parseControlDeviceCommand,
} from "@/lib/mouse-control";
import { isDeepCodingTurn } from "@/lib/code-quality";
import { isDeepResearchPrompt } from "@/lib/deep-research";
import { isVaneSearchPrompt } from "@/lib/vane-search";

export type ChatTurnMode = "plan" | "desktop" | "research" | "coding" | "general";

export const AUTO_RESEARCH_CONFIDENCE_THRESHOLD = 0.8;

export function computeDeepResearchConfidence(
  message: string,
  isVaneSearchTurn: boolean,
  hasAnyAttachments: boolean
): number {
  const trimmed = (message ?? "").trim();
  if (!trimmed) return 0;
  if (/https?:\/\/\S+/i.test(trimmed)) return 0.98;
  if (/\b(deep_research|web_search|scrape_url|cari\s+di\s+(?:web|internet|google)|riset|research|citation|sumber|source|referensi|wikipedia)\b/i.test(trimmed)) {
    return 0.95;
  }
  if (isVaneSearchTurn) return 0.88;
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  if (wordCount <= 2 && !hasAnyAttachments) return 0.45;
  if (/\b(berita|news|terbaru|latest|harga|price|cuaca|weather|release|rilis)\b/i.test(trimmed)) {
    return 0.85;
  }
  return 0.72;
}
export type ControlDeviceParseResult = ReturnType<typeof parseControlDeviceCommand>;

export interface HistoryRowLike {
  role?: string | null;
  content?: string | null;
  tool_calls?: unknown;
}

export interface ChatTurnIntentInput {
  message: string;
  historyRows: HistoryRowLike[];
  canUseLocalFs: boolean;
  isPlanMode: boolean;
  hasImageAttachments: boolean;
  hasAnyAttachments: boolean;
}

export interface ChatTurnIntentResult {
  turnMode: ChatTurnMode;
  controlCmd: ControlDeviceParseResult;
  controlDeviceAuthorized: boolean;
  isExplicitControlSession: boolean;
  isDesktopControlTurn: boolean;
  isActiveDesktopContext: boolean;
  isVaneSearchTurn: boolean;
  autoDeepResearch: boolean;
  isDeepCoding: boolean;
  recentContextText: string;
  recentUserContextText: string;
  previousTurnUsedDesktopTools: boolean;
  chronologicalHistory: Array<{ role: string; content: string }>;
}

/**
 * Single-source-of-truth structural intent router for Bitter AI chat turns.
 * Separates desktop-control commands, research/Vane queries, deep coding turns,
 * plan mode, and general Q&A without cross-contaminating assistant research prose
 * into desktop-control thread continuation.
 */
export function classifyChatTurnIntent(input: ChatTurnIntentInput): ChatTurnIntentResult {
  const {
    message,
    historyRows,
    canUseLocalFs,
    isPlanMode,
    hasImageAttachments,
    hasAnyAttachments,
  } = input;

  const recentContextText = (historyRows ?? [])
    .slice(1, 5)
    .map((r) => String(r.content || ""))
    .join("\n")
    .slice(0, 1400);

  // Only inspect prior USER prompts (never assistant research prose) + explicit desktop disambiguation cards
  // so research/Q&A replies mentioning "browser", "WhatsApp", or "kontak" never hijack follow-ups into Desktop mode.
  const recentUserContextText = (historyRows ?? [])
    .slice(1, 7)
    .filter((r) => r.role === "user")
    .slice(0, 2)
    .map((r) => String(r.content || ""))
    .join("\n")
    .slice(0, 800);

  const prevAssistant = (historyRows ?? []).slice(1).find((r) => r.role === "assistant");
  const prevToolItems = Array.isArray(prevAssistant?.tool_calls)
    ? (prevAssistant.tool_calls as Array<{ id?: string; kind?: string; name?: string }>)
    : [];
  const previousTurnUsedDesktopTools = prevToolItems.some((item) => {
    const k = String(item?.kind || item?.name || "");
    const id = String(item?.id || "");
    return (
      k === "control_app" ||
      k === "inspect_app_ui" ||
      k === "get_screen_activity" ||
      id.startsWith("ask_wa_")
    );
  });

  const controlCmd = parseControlDeviceCommand(message);
  const chronologicalHistory = [...(historyRows ?? [])]
    .slice(1)
    .reverse()
    .map((r) => ({
      role: String(r.role || ""),
      content: String(r.content || ""),
    }));

  const resolveDesktopIntent = () => {
    const isExplicitControlSession = isControlDeviceAuthorized({
      message,
      history: chronologicalHistory,
    });

    const controlDeviceAuthorized = canUseLocalFs && !isPlanMode;

    const isDesktopControlTurn =
      controlDeviceAuthorized &&
      !hasImageAttachments &&
      (controlCmd.invoked ||
        isPureDesktopControlTurn(
          controlCmd.instruction,
          recentUserContextText,
          hasAnyAttachments,
          { previousTurnUsedDesktopTools }
        ));

    const isActiveDesktopContext = isDesktopControlTurn || isExplicitControlSession;

    const isVaneSearchTurn =
      !isDesktopControlTurn &&
      !controlCmd.invoked &&
      !isPlanMode &&
      !hasImageAttachments &&
      isVaneSearchPrompt(message, hasAnyAttachments);

    const researchConfidence = computeDeepResearchConfidence(
      message,
      isVaneSearchTurn,
      hasAnyAttachments
    );
    const autoDeepResearch =
      !isDesktopControlTurn &&
      !controlCmd.invoked &&
      !isPlanMode &&
      !hasImageAttachments &&
      researchConfidence >= AUTO_RESEARCH_CONFIDENCE_THRESHOLD &&
      (isVaneSearchTurn || isDeepResearchPrompt(message, hasAnyAttachments));

    const isDeepCoding = isDeepCodingTurn(message, canUseLocalFs, isDesktopControlTurn);

    // Do not let local coding prompts mentioning comparison operators ("perbandingan = != < >")
    // or data tables get hijacked into web deep_research unless web/search/URL intent is explicit.
    return { isExplicitControlSession, isDesktopControlTurn, isActiveDesktopContext, isVaneSearchTurn, autoDeepResearch, controlDeviceAuthorized, isDeepCoding };
  };
  const { isExplicitControlSession, isDesktopControlTurn, isActiveDesktopContext, isVaneSearchTurn, autoDeepResearch, controlDeviceAuthorized, isDeepCoding } = resolveDesktopIntent();
  const classifyIntentMode = () => {
    const hasExplicitWebResearchSignal =
      /\b(web_search|deep_research|scrape_url|riset|research|internet|online|berita|news|terbaru|latest|sumber|source|citation|referensi|wikipedia|github\.com|https?:\/\/)\b/i.test(
        message
      );
    const effectiveDeepResearch =
      autoDeepResearch && (!isDeepCoding || hasExplicitWebResearchSignal);

    const turnMode: ChatTurnMode = isPlanMode
      ? "plan"
      : isDesktopControlTurn
        ? "desktop"
        : effectiveDeepResearch
          ? "research"
          : isDeepCoding
            ? "coding"
            : "general";
    return { hasExplicitWebResearchSignal, effectiveDeepResearch, turnMode };
  };
  const { hasExplicitWebResearchSignal, effectiveDeepResearch, turnMode } = classifyIntentMode();
  return {
    turnMode,
    controlCmd,
    controlDeviceAuthorized,
    isExplicitControlSession,
    isDesktopControlTurn,
    isActiveDesktopContext,
    isVaneSearchTurn: isVaneSearchTurn && (!isDeepCoding || hasExplicitWebResearchSignal),
    autoDeepResearch: effectiveDeepResearch,
    isDeepCoding,
    recentContextText,
    recentUserContextText,
    previousTurnUsedDesktopTools,
    chronologicalHistory,
  };
}

export { NON_DESKTOP_RESEARCH_OR_INFO_RE };
