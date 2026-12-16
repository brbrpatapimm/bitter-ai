"use client";

import * as React from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const REMARK_PLUGINS = [remarkGfm];

function encodeSpacesInFileLinks(md: string): string {
  if (!md || !md.includes("file:///")) return md;
  return md.replace(/\]\((file:\/\/\/[^)\r\n]+)\)/g, (_, rawUrl: string) => {
    return `](${rawUrl.replace(/ /g, "%20")})`;
  });
}

const MemoizedMarkdown = React.memo(function MemoizedMarkdown({
  content,
  components,
}: {
  content: string;
  components: Components;
}) {
  const safeContent = React.useMemo(() => encodeSpacesInFileLinks(content), [content]);
  return (
    <div className="bitter-prose">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
        {safeContent}
      </ReactMarkdown>
    </div>
  );
});
import { diffLines } from "diff";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  CornerDownRight,
  Download,
  FileCode2,
  FileText,
  FolderOpen,
  GitBranch,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Paperclip,
  Play,
  Plus,
  RotateCcw,
  Search,
  Share2,
  Square,
  Terminal as TerminalIcon,
  Trash2,
  Upload,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  extractCleanHostname,
  extractShortDomainLabel,
  isExternalHttpUrl,
  splitTextWithBareDomains,
} from "@/lib/url-citation";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Kbd } from "@/components/ui/kbd";
import { ReasoningIndicator } from "@/components/ui/reasoning-indicator";
import {
  ToolCallTimeline,
  type ToolCall as WingoToolCall,
} from "@/components/ui/tool-call-timeline";
import {
  SmoothScrollArea,
  type SmoothScrollHandle,
  type SmoothScrollState,
} from "@/components/ui/smooth-scroll-area";
import { ChatMinimapRail, type MinimapItem } from "@/components/app/chat-minimap";
import { AgentPlanCard } from "@/components/app/agent-plan-card";
import { PlanApprovalCard } from "@/components/app/plan-approval-card";
import {
  ResearchSourcesCard,
  VaneSearchingLiveCard,
} from "@/components/app/research-sources-card";
import { SubagentGroupCard } from "@/components/app/subagent-group-card";
import { VisualDiffCard } from "@/components/app/visual-diff-card";
import { UiReferenceChatCard } from "@/components/app/ui-reference-preview";
import { VisualFlowCanvas } from "@/components/app/visual-flow-canvas";
import { parseVisualFlowBlock } from "@/lib/visual-flow-parser";
import { QuestionDock } from "@/components/app/question-dock";
import {
  BUILTIN_SLASH_COMMANDS,
  ComposerAutocomplete,
  type MentionFileItem,
  type SlashCommandItem,
} from "@/components/app/composer-autocomplete";
import { SmoothStreamingMarkdown } from "@/components/app/smooth-streaming-markdown";
import { TablerSubtaskIcon } from "@/components/ui/tabler-icons";
import { presets, press, springs } from "@/lib/motion";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  MODEL_PRESETS,
  isNonAgentOrLowQualityModel,
  parseModelSelection,
  pickSmartestModel,
  scoreModelForDisplay,
  shouldHideModelInPicker,
  stripProviderNamespace,
  type AvailableModel,
} from "@/lib/models";
import type {
  AgentExecutionMode,
  AgentToolItem,
  ChatAttachment,
  CommandRequest,
  ConversationData,
  EffortLevel,
  FileProposal,
  FollowUpSuggestionsItem,
  ImagePreviewItem,
  LiveUpdateItem,
  MessageData,
  PlanStep,
  QueuedChatMessage,
  ResearchSourcesItem,
  StreamingToolTrace,
  SubagentGroupItem,
  UiReferenceShowcaseItem,
  UserQuestionItem,
  VisualDiffItem,
  WorkspaceData,
} from "@/lib/types";

const BITTER_REASONING_LABELS = {
  thinking: "Thinking",
  thought: (d: string) => `Thought ${d}`,
  thoughtBriefly: "Thought briefly",
  stopped: (d: string) => `Stopped · ${d}`,
  show: "Show",
  hide: "Hide",
};

const BITTER_TOOL_TIMELINE_LABELS = {
  summary: (n: number) => `${n} automated ${n === 1 ? "step" : "steps"}`,
  progress: (d: number, t: number) => `${d} of ${t} completed`,
  running: (title: string) => `${title}...`,
  input: "Input",
  output: "Output",
  error: "Error",
  logs: "Logs",
  approve: "Allow",
  reject: "Deny",
  retry: "Retry",
  showDetails: "Expand all",
  hideDetails: "Collapse all",
  empty: "No activity yet",
};

interface ChatPaneProps {
  viewMode: "inbox" | "chat";
  workspaces: WorkspaceData[];
  activeWorkspace: WorkspaceData;
  conversations: ConversationData[];
  activeConversation: ConversationData | null;
  messages: MessageData[];
  streamingText: string;
  streamingStatus: string | null;
  streamingTools: AgentToolItem[];
  streamingSteps: StreamingToolTrace[];
  streamingPlan: PlanStep[];
  streamingSubagents: SubagentGroupItem[];
  latestStreamedMsgId: string | null;
  queuedMessages: QueuedChatMessage[];
  streamingConvId: string | null;
  streamingConvIds?: string[];
  isStreaming: boolean;
  runningCommand: boolean;
  activeModelUsed: string | null;
  fallbackFrom: string | null;
  chatError: string | null;
  rateLimitCountdown: number | null;
  onCancelAutoRetry: () => void;
  selectedModel: string;
  executionMode: AgentExecutionMode;
  effortLevel: EffortLevel;
  instructionFilesCount: number;
  models: AvailableModel[];
  isDesktop: boolean;
  terminalMode: "local" | "cloud";
  localCwd: string;
  onSelectModel: (model: string) => void;
  onChangeExecutionMode: (mode: AgentExecutionMode) => void;
  onChangeEffortLevel: (effort: EffortLevel) => void;
  onApprovePlan: (messageId: string) => void;
  onForkConversation: (upToMessageId?: string) => Promise<void>;
  onUndoToPoint?: (
    messageId: string,
    rollbackFiles: boolean
  ) => Promise<{ ok: boolean; restoredPrompt?: string }>;
  onCompactConversation: (instructions?: string) => Promise<void>;
  onClearConversation: () => Promise<void>;
  onDoctorDiagnostic: () => Promise<void>;
  onRollbackCheckpoint: (checkpointId?: string) => Promise<void>;
  onOpenMemorySettings: () => void;
  onOpenCustomProviderSettings?: () => void;
  onSelectConversation: (id: string) => void;
  onRenameConversation: (id: string, title: string) => Promise<void>;
  onDeleteConversation: (id: string) => void;
  onBackToInbox: () => void;
  onNewChat: () => void;
  onOpenCommandPalette: () => void;
  onSendMessage: (text: string, attachments?: ChatAttachment[]) => Promise<void>;
  onSendToBackground?: (text: string) => void;
  onSendQueuedNow: (id: string) => void;
  onRemoveQueued: (id: string) => void;
  onStopStreaming: () => void;
  onRetryLast: () => void;
  onSwitchModelAndContinue?: () => void;
  onProposalAction: (
    messageId: string,
    proposalId: string,
    action: "apply" | "reject"
  ) => Promise<void>;
  onInspectProposal: (proposal: FileProposal, messageId: string) => void;
  onCommandAction: (
    messageId: string,
    req: CommandRequest,
    deny?: boolean
  ) => Promise<void>;
  externalDraftInsert?: { id: number; text: string } | null;
  activeQuestion?: UserQuestionItem | null;
  onAnswerQuestion?: (answerText: string) => void;
  onDismissQuestion?: () => void;
  activeUiReferenceId?: string | null;
  onOpenUiReference?: (item: UiReferenceShowcaseItem) => void;
  onOpenFileLink?: (href: string) => void;
}

interface InlineCitationItem {
  href: string;
  label: string;
  hostname: string;
  text?: string;
}

function InlineUrlPill({ href, text }: { href: string; text?: string }) {
  const shortLabel = extractShortDomainLabel(href);
  const hostname = extractCleanHostname(href);
  const tooltip =
    text && text.trim() && text.trim() !== href && !/^\[?\d+\]?$/.test(text.trim())
      ? `${text.trim()} (${hostname})`
      : `${hostname} — ${href}`;

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={tooltip}
      className="bitter-url-pill ml-1 inline-flex items-center rounded-full px-2 py-[3.5px] align-[1px] text-[11px] leading-none font-normal transition-colors duration-150"
    >
      {shortLabel}
    </a>
  );
}

function InlineUrlStack({ items }: { items: InlineCitationItem[] }) {
  const [pinnedOpen, setPinnedOpen] = React.useState(false);
  const primary = items[0];
  const extraCount = items.length - 1;

  return (
    <span
      className="group/stack relative ml-1 inline-flex align-[1px]"
      onMouseLeave={() => setPinnedOpen(false)}
    >
      <a
        href={primary.href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => {
          if (items.length > 1 && !pinnedOpen) {
            e.preventDefault();
            setPinnedOpen(true);
          }
        }}
        title={`${primary.hostname} +${extraCount} more source(s)`}
        className="bitter-url-pill inline-flex items-center gap-1 rounded-full px-2 py-[3.5px] text-[11px] leading-none font-normal transition-colors duration-150"
      >
        <span>{primary.label}</span>
        <span className="font-mono text-[9.5px] opacity-85">+{extraCount}</span>
      </a>

      <span
        className={cn(
          "absolute bottom-[calc(100%+6px)] left-0 z-30 w-[248px] overflow-hidden rounded-[10px] border border-control-border-hover/80 bg-popover text-left shadow-[var(--elevation-floating)] transition-[opacity,transform] duration-150",
          pinnedOpen
            ? "pointer-events-auto translate-y-0 opacity-100"
            : "pointer-events-none translate-y-1 opacity-0 group-hover/stack:pointer-events-auto group-hover/stack:translate-y-0 group-hover/stack:opacity-100"
        )}
      >
        {items.map((item) => (
          <a
            key={item.href}
            href={item.href}
            target="_blank"
            rel="noopener noreferrer"
            title={item.href}
            className="bitter-url-stack-row flex items-center justify-between gap-2 border-b border-border px-2.5 py-[7px] text-[11px] leading-tight transition-colors last:border-b-0 hover:bg-secondary/75"
          >
            <span className="truncate">{item.hostname}</span>
            <ArrowUpRight className="size-3 shrink-0 opacity-70" />
          </a>
        ))}
      </span>
    </span>
  );
}

function extractInlineCitationFromNode(node: React.ReactNode): InlineCitationItem | null {
  if (!React.isValidElement(node)) return null;
  const props = node.props as { href?: unknown; children?: React.ReactNode; text?: unknown };
  if (typeof props.href !== "string" || !isExternalHttpUrl(props.href)) return null;
  const text =
    typeof props.text === "string"
      ? props.text
      : typeof props.children === "string"
        ? props.children
        : "";
  if (getFileExtensionBadge(text || props.href)) return null;
  return {
    href: props.href,
    label: extractShortDomainLabel(props.href),
    hostname: extractCleanHostname(props.href),
    text,
  };
}

function expandBareDomainNodes(nodes: React.ReactNode[]): React.ReactNode[] {
  const expanded: React.ReactNode[] = [];
  for (let idx = 0; idx < nodes.length; idx++) {
    const node = nodes[idx];
    if (typeof node !== "string") {
      expanded.push(node);
      continue;
    }
    const segments = splitTextWithBareDomains(node);
    if (segments.length === 1 && segments[0].type === "text") {
      expanded.push(node);
      continue;
    }
    for (let s = 0; s < segments.length; s++) {
      const seg = segments[s];
      if (seg.type === "text") {
        if (seg.value) expanded.push(seg.value);
      } else {
        expanded.push(
          <InlineUrlPill
            key={`bare-domain-${idx}-${s}-${seg.domain}`}
            href={seg.href}
            text={seg.domain}
          />
        );
      }
    }
  }
  return expanded;
}

function groupInlineCitations(children: React.ReactNode): React.ReactNode {
  const arr = expandBareDomainNodes(React.Children.toArray(children));
  if (arr.length < 2) return arr.length === 1 ? arr[0] : children;

  const out: React.ReactNode[] = [];
  let i = 0;
  while (i < arr.length) {
    // Strip stray opening "[" right before a `[[1]](url)` citation pill
    const curNode = arr[i];
    if (
      typeof curNode === "string" &&
      /\[\s*$/.test(curNode) &&
      i + 1 < arr.length &&
      extractInlineCitationFromNode(arr[i + 1])
    ) {
      const trimmedPrefix = curNode.replace(/\[\s*$/, "");
      if (trimmedPrefix) out.push(trimmedPrefix);
      i++;
      continue;
    }

    const first = extractInlineCitationFromNode(arr[i]);
    if (!first) {
      out.push(arr[i]);
      i++;
      continue;
    }

    const group: InlineCitationItem[] = [first];
    const seen = new Set<string>([first.href]);
    let j = i + 1;

    while (j < arr.length) {
      const cur = arr[j];
      const nextItem = extractInlineCitationFromNode(cur);
      if (nextItem) {
        if (!seen.has(nextItem.href)) {
          seen.add(nextItem.href);
          group.push(nextItem);
        }
        j++;
        continue;
      }
      // Allow whitespace, commas, middots, OR stray `] [` brackets between adjacent citations
      if (
        typeof cur === "string" &&
        /^[\s,;|·•/\[\]()]*$/.test(cur) &&
        j + 1 < arr.length &&
        extractInlineCitationFromNode(arr[j + 1])
      ) {
        j++;
        continue;
      }
      // Consume a trailing stray `]` right after a `[[1]](url)` citation
      if (typeof cur === "string" && /^\s*\]/.test(cur)) {
        const rest = cur.replace(/^\s*\]/, "");
        j++;
        if (rest) {
          out.push(
            group.length >= 2 ? (
              <InlineUrlStack key={`stack-${i}-${first.href}`} items={group} />
            ) : (
              arr[i]
            )
          );
          out.push(rest);
          i = j;
          break;
        }
        continue;
      }
      break;
    }

    if (i === j) continue;

    if (group.length >= 2) {
      out.push(<InlineUrlStack key={`stack-${i}-${first.href}`} items={group} />);
    } else {
      out.push(arr[i]);
    }
    i = j;
  }

  return out;
}

const START_GHOST_ACTIONS = [
  {
    id: "explain",
    label: "Explain",
    icon: BookOpen,
    prompt: "Explain this project structure and how it works",
  },
  {
    id: "debug",
    label: "Debug",
    icon: Wrench,
    prompt: "Find and fix the current bug or error in this project",
  },
  {
    id: "refactor",
    label: "Refactor",
    icon: Code2,
    prompt: "Refactor and clean up ",
  },
  {
    id: "search",
    label: "Search",
    icon: Search,
    prompt: "/search ",
  },
] as const;

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const secs = Math.max(0, Math.floor(diffMs / 1000));
  if (secs < 45) return "just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function countDiffStats(
  original: string,
  proposed: string
): { added: number; removed: number; previewLines: Array<{ type: "add" | "del" | "ctx"; text: string }> } {
  let added = 0;
  let removed = 0;
  const previewLines: Array<{ type: "add" | "del" | "ctx"; text: string }> = [];

  for (const part of diffLines(original, proposed)) {
    const count = part.count ?? 0;
    if (part.added) added += count;
    if (part.removed) removed += count;

    if (previewLines.length < 14) {
      const rawLines = part.value.replace(/\n$/, "").split("\n");
      for (const line of rawLines) {
        if (previewLines.length >= 14) break;
        if (part.added) {
          previewLines.push({ type: "add", text: line });
        } else if (part.removed) {
          previewLines.push({ type: "del", text: line });
        } else if (previewLines.length > 0 && rawLines.length <= 3) {
          previewLines.push({ type: "ctx", text: line });
        }
      }
    }
  }
  return { added, removed, previewLines };
}

interface FileBadgeSpec {
  label: string;
  colorClass: string;
}

function getFileExtensionBadge(raw: string): FileBadgeSpec | null {
  const cleaned = raw.split("#")[0].split("?")[0].trim();
  const match = /\.([a-zA-Z0-9]{1,6})$/.exec(cleaned);
  if (!match) return null;
  const ext = match[1].toLowerCase();
  switch (ext) {
    case "ts":
      return { label: "TS", colorClass: "text-[#3178C6] dark:text-[#60A5FA]" };
    case "tsx":
      return { label: "TSX", colorClass: "text-[#0284C7] dark:text-[#38BDF8]" };
    case "js":
    case "mjs":
    case "cjs":
      return { label: "JS", colorClass: "text-amber-600 dark:text-[#FACC15]" };
    case "jsx":
      return { label: "JSX", colorClass: "text-amber-600 dark:text-[#FDE047]" };
    case "rs":
      return { label: "RS", colorClass: "text-orange-600 dark:text-[#FB923C]" };
    case "py":
      return { label: "PY", colorClass: "text-sky-600 dark:text-[#60A5FA]" };
    case "json":
      return { label: "JSON", colorClass: "text-amber-600 dark:text-[#FBBF24]" };
    case "css":
    case "scss":
      return { label: "CSS", colorClass: "text-purple-600 dark:text-[#C084FC]" };
    case "html":
      return { label: "HTML", colorClass: "text-orange-600 dark:text-[#F87171]" };
    case "md":
      return { label: "MD", colorClass: "text-slate-500 dark:text-[#94A3B8]" };
    case "sql":
      return { label: "SQL", colorClass: "text-emerald-600 dark:text-[#34D399]" };
    case "sh":
    case "ps1":
    case "bat":
      return { label: "SH", colorClass: "text-emerald-600 dark:text-[#4ADE80]" };
    case "toml":
    case "yaml":
    case "yml":
      return { label: "CFG", colorClass: "text-violet-600 dark:text-[#A78BFA]" };
    case "exe":
      return { label: "EXE", colorClass: "text-muted-foreground" };
    default:
      return null;
  }
}

function renderUserMessageWithSlashHighlight(content: string): React.ReactNode {
  const m = /^(\/[a-zA-Z0-9_:-]+)([\s\S]*)$/.exec(content);
  if (!m) return content;
  const cmd = m[1];
  const rest = m[2];
  return (
    <>
      <span className="inline-flex items-center rounded-md border border-border bg-secondary px-1.5 py-0.5 font-mono text-[12.5px] font-medium text-foreground">
        {cmd}
      </span>
      {rest}
    </>
  );
}

function parseAskQuotedUserMessage(
  content: string
): { quote: string; body: string } | null {
  const normalized = content.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (!lines[0]?.trimStart().startsWith(">")) return null;

  const quoteLines: string[] = [];
  let idx = 0;
  while (idx < lines.length && lines[idx].trimStart().startsWith(">")) {
    quoteLines.push(lines[idx].replace(/^\s*>\s?/, ""));
    idx += 1;
  }
  const quote = quoteLines.join("\n").trim();
  if (!quote) return null;

  while (idx < lines.length && lines[idx].trim() === "") {
    idx += 1;
  }
  const body = lines.slice(idx).join("\n").trim();
  return { quote, body };
}

function looksLikeCodeSnippet(text: string): boolean {
  return /(?:[A-Za-z]:\\|\/[a-z0-9._-]+\/|\$[a-z_]|python\s|npm\s|npx\s|git\s|const\s|function\s|import\s|\(\)|=>|--[a-z])/i.test(
    text
  );
}

function UserAskQuoteCapsule({ quote }: { quote: string }) {
  const [expanded, setExpanded] = React.useState(false);
  const nonEmptyLines = React.useMemo(
    () => quote.split("\n").map((l) => l.trim()).filter(Boolean),
    [quote]
  );
  const firstLine = nonEmptyLines[0] || quote.replace(/\s+/g, " ").trim();
  const lineCount = nonEmptyLines.length;
  const isCode = React.useMemo(() => looksLikeCodeSnippet(quote), [quote]);
  const isExpandable = lineCount > 1 || firstLine.length > 56;

  return (
    <div className="space-y-1.5">
      <button
        type="button"
        onClick={() => {
          if (isExpandable) setExpanded((prev) => !prev);
        }}
        title={isExpandable ? (expanded ? "Sembunyikan kutipan" : "Klik untuk lihat kutipan lengkap") : quote}
        className={cn(
          "inline-flex max-w-full items-center gap-1.5 rounded-full border border-foreground/[0.08] bg-foreground/[0.045] px-2.5 py-0.5 text-left text-[11.5px] leading-snug text-muted-foreground transition-colors",
          isExpandable
            ? "cursor-pointer hover:border-foreground/[0.16] hover:text-foreground"
            : "cursor-default"
        )}
      >
        <CornerDownRight className="size-3 shrink-0 opacity-70" />
        <span className={cn("min-w-0 max-w-[340px] truncate", isCode && "font-mono text-[11px]")}>
          {firstLine}
        </span>
        {lineCount > 1 && (
          <span className="shrink-0 font-mono text-[10px] opacity-60">
            · {lineCount} lines
          </span>
        )}
        {isExpandable && (
          <ChevronDown
            className={cn(
              "size-3 shrink-0 opacity-55 transition-transform duration-150",
              expanded && "rotate-180"
            )}
          />
        )}
      </button>
      {expanded && isExpandable && (
        <div
          className={cn(
            "rounded-lg border border-foreground/[0.07] bg-background/55 px-2.5 py-2 text-[11.5px] leading-relaxed text-muted-foreground whitespace-pre-wrap break-words [overflow-wrap:anywhere]",
            isCode && "font-mono text-[11px]"
          )}
        >
          {quote}
        </div>
      )}
    </div>
  );
}

function CodeBlock({
  className,
  children,
  onAskAboutNode,
}: {
  className?: string;
  children?: React.ReactNode;
  onAskAboutNode?: (snippet: string) => void;
}) {
  const code = String(children ?? "").replace(/\n$/, "");
  const isInline = !className && !code.includes("\n");
  const lang = className?.replace("language-", "") || "";
  const visualGraph = React.useMemo(
    () => (isInline ? null : parseVisualFlowBlock(code, lang)),
    [isInline, code, lang]
  );

  if (isInline) {
    const trimmedCode = code.trim();
    const isSingleFileToken =
      trimmedCode.length > 0 &&
      trimmedCode.length <= 160 &&
      !/\s/.test(trimmedCode) &&
      !trimmedCode.startsWith("/") &&
      !trimmedCode.startsWith("http");
    const fileBadge = isSingleFileToken ? getFileExtensionBadge(trimmedCode) : null;

    if (fileBadge) {
      return (
        <code className="inline-flex max-w-full items-baseline gap-1 rounded-[5px] border border-border bg-secondary/70 px-1.5 py-[1px] font-mono text-[12px] font-medium text-foreground break-words [overflow-wrap:anywhere] whitespace-pre-wrap">
          <span className={cn("text-[9.5px] font-bold tracking-tight select-none", fileBadge.colorClass)}>
            {fileBadge.label}
          </span>
          <span>{children}</span>
        </code>
      );
    }

    if (/^\+\d+$/.test(trimmedCode)) {
      return (
        <code className="max-w-full rounded-[5px] border border-emerald-500/25 bg-emerald-500/[0.1] px-1.5 py-[1px] font-mono text-[12px] font-medium text-emerald-700 dark:text-emerald-400">
          {children}
        </code>
      );
    }

    if (/^-\d+$/.test(trimmedCode)) {
      return (
        <code className="max-w-full rounded-[5px] border border-rose-500/25 bg-rose-500/[0.1] px-1.5 py-[1px] font-mono text-[12px] font-medium text-rose-700 dark:text-rose-400">
          {children}
        </code>
      );
    }

    return (
      <code className="max-w-full rounded-[5px] border border-[#856E38]/20 bg-[#856E38]/[0.08] px-1.5 py-[1px] font-mono text-[12.5px] text-[#856E38] break-words whitespace-pre-wrap dark:border-[#D6C79C]/[0.16] dark:bg-[#D6C79C]/[0.075] dark:text-[#D6C79C]">
        {children}
      </code>
    );
  }

  if (visualGraph) {
    return (
      <VisualFlowCanvas
        graph={visualGraph}
        rawCode={code}
        lang={lang || "diagram"}
        onAskAboutNode={onAskAboutNode}
      />
    );
  }

  const displayLang = lang || "code";

  return (
    <div className="my-3 max-w-full overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex h-8 items-center justify-between border-b border-border bg-secondary/40 px-3 text-xs text-muted-foreground">
        <span className="truncate font-mono">{displayLang}</span>
        <CopyButton
          value={code}
          variant="ghost"
          size="sm"
          copyLabel="Copy code"
          copiedLabel="Copied"
          successTone="neutral"
          className="h-6 px-2 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          Copy
        </CopyButton>
      </div>
      <pre className="max-w-full overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-foreground">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function compressImageToDataUrl(file: File): Promise<string> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Failed to read image"));
    reader.readAsDataURL(file);
  });

  if (file.size <= 900_000) return rawUrl;

  return await new Promise<string>((resolve) => {
    const img = new window.Image();
    img.onload = () => {
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(rawUrl);
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL("image/jpeg", 0.85));
    };
    img.onerror = () => resolve(rawUrl);
    img.src = rawUrl;
  });
}

async function fileToChatAttachment(file: File): Promise<ChatAttachment> {
  const id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const isImage = file.type.startsWith("image/");

  if (isImage) {
    const dataUrl = await compressImageToDataUrl(file);
    return {
      id,
      name: file.name || "pasted-image.png",
      mimeType: file.type || "image/png",
      size: file.size,
      kind: "image",
      dataUrl,
    };
  }

  let textContent: string | undefined;
  const isLikelyText =
    file.type.startsWith("text/") ||
    file.type === "application/json" ||
    file.type === "application/xml" ||
    file.type === "application/javascript" ||
    /\.(txt|md|json|csv|ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|c|cpp|h|hpp|cs|rb|php|html|htm|css|scss|less|xml|yaml|yml|toml|ini|env|sql|sh|bash|ps1|bat|log|svg|gitignore)$/i.test(
      file.name
    );

  if (isLikelyText && file.size <= 500_000) {
    try {
      const raw = await file.text();
      textContent = raw.length > 120_000 ? raw.slice(0, 120_000) + "\n... (truncated)" : raw;
    } catch {
      textContent = undefined;
    }
  }

  const isOfficeOrPdf = /\.(pdf|docx|xlsx|pptx)$/i.test(file.name);
  const isVideoFile =
    file.type.startsWith("video/") || /\.(mp4|mov|webm|mkv|avi|m4v)$/i.test(file.name);
  let dataUrl: string | undefined;
  const maxBinaryBytes = isVideoFile ? 24_000_000 : 15_000_000;
  if (!textContent && (isOfficeOrPdf || isVideoFile) && file.size <= maxBinaryBytes) {
    try {
      dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Failed to read binary attachment"));
        reader.readAsDataURL(file);
      });
    } catch {
      dataUrl = undefined;
    }
  }

  return {
    id,
    name: file.name,
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    kind: "file",
    dataUrl,
    textContent,
  };
}

const EFFORT_LABELS: Record<EffortLevel, { short: string; desc: string }> = {
  low: { short: "Low", desc: "Fastest, minimal thinking" },
  medium: { short: "Medium", desc: "Balanced depth & speed" },
  high: { short: "High", desc: "Thorough architecture & verification" },
  max: { short: "Max", desc: "Deepest root-cause reasoning" },
};

function EffortSelector({
  value,
  onChange,
}: {
  value: EffortLevel;
  onChange: (next: EffortLevel) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          title={`Thinking effort: ${EFFORT_LABELS[value].short} — ${EFFORT_LABELS[value].desc}`}
          className="h-7 gap-1 rounded-md px-2 text-xs font-normal text-text-secondary hover:text-foreground"
        >
          <span>{EFFORT_LABELS[value].short}</span>
          <ChevronDown className="size-3 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="w-56">
        <DropdownMenuLabel>Thinking effort</DropdownMenuLabel>
        {(["low", "medium", "high", "max"] as const).map((lvl) => (
          <DropdownMenuItem
            key={lvl}
            onSelect={() => onChange(lvl)}
            className="flex items-center justify-between gap-2 py-1.5"
          >
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-foreground">
                {EFFORT_LABELS[lvl].short}
              </div>
              <div className="truncate text-[11px] text-muted-foreground">
                {EFFORT_LABELS[lvl].desc}
              </div>
            </div>
            {value === lvl && <Check className="size-4 shrink-0 text-espresso" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ModelSelector({
  value,
  models,
  activeModelUsed,
  onChange,
  onOpenGatewaySettings,
  onOpenCustomProviderSettings,
}: {
  value: string;
  models: AvailableModel[];
  activeModelUsed?: string | null;
  onChange: (next: string) => void;
  onOpenGatewaySettings?: () => void;
  onOpenCustomProviderSettings?: () => void;
}) {
  const parsed = parseModelSelection(value);
  const pickerVisibleModels = React.useMemo(
    () => models.filter((m) => !shouldHideModelInPicker(m)),
    [models]
  );
  const cleanestAutoModels = React.useMemo(
    () => models.filter((m) => !isNonAgentOrLowQualityModel(m.id)),
    [models]
  );
  const smartestModel = React.useMemo(
    () => pickSmartestModel(cleanestAutoModels),
    [cleanestAutoModels]
  );

  const sortedSpecificModels = React.useMemo(() => {
    const scoreMap = new Map<string, number>();
    pickerVisibleModels.forEach((m, idx) => {
      scoreMap.set(m.id, scoreModelForDisplay(m, idx));
    });
    return [...pickerVisibleModels].sort((a, b) => {
      const rank = (m: AvailableModel) => {
        if (m.available === false) return 3;
        if (m.executionStatus === "exhausted") return 2;
        if (m.executionStatus === "ready") return 0;
        return 1;
      };
      const tierDiff = rank(a) - rank(b);
      if (tierDiff !== 0) return tierDiff;
      return (scoreMap.get(b.id) ?? 0) - (scoreMap.get(a.id) ?? 0);
    });
  }, [pickerVisibleModels]);

  const gatewayGroups = React.useMemo(() => {
    const groups = new Map<
      string,
      { id: string; name: string; models: AvailableModel[] }
    >();
    for (const m of sortedSpecificModels) {
      const pid = m.providerId || "freellmapi";
      const pname =
        m.providerName || (pid === "freellmapi" ? "FreeLLMAPI" : pid);
      let entry = groups.get(pid);
      if (!entry) {
        entry = { id: pid, name: pname, models: [] };
        groups.set(pid, entry);
      }
      entry.models.push(m);
    }
    return Array.from(groups.values());
  }, [sortedSpecificModels]);

  const activeSmartestLabel = React.useMemo(() => {
    if (parsed.preset !== "smartest") return null;
    if (
      activeModelUsed &&
      activeModelUsed !== "auto" &&
      !activeModelUsed.startsWith("auto:")
    ) {
      const matched = pickerVisibleModels.find((m) => m.id === activeModelUsed);
      return matched?.name || stripProviderNamespace(activeModelUsed);
    }
    return smartestModel?.name || smartestModel?.id || null;
  }, [parsed.preset, activeModelUsed, pickerVisibleModels, smartestModel]);

  const customDisplayName = React.useMemo(() => {
    if (parsed.preset !== "custom" || !parsed.customModel) return null;
    const matched = models.find((m) => m.id === parsed.customModel);
    return matched?.name || stripProviderNamespace(parsed.customModel);
  }, [parsed.preset, parsed.customModel, models]);

  const label =
    parsed.preset === "custom"
      ? customDisplayName || "Custom"
      : MODEL_PRESETS[parsed.preset].label;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          title={
            activeSmartestLabel
              ? `Smartest · Auto-selected: ${activeSmartestLabel}`
              : label
          }
          className="h-7 gap-1.5 rounded-md px-2.5 text-xs font-normal text-text-secondary hover:text-foreground"
        >
          <span className="max-w-[200px] truncate">
            {label}
            {activeSmartestLabel && (
              <span className="ml-1 text-muted-foreground">
                · {activeSmartestLabel}
              </span>
            )}
          </span>
          <ChevronDown className="size-3.5 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="w-68">
        <DropdownMenuLabel>Model presets</DropdownMenuLabel>
        {(["smartest", "balanced"] as const).map((key) => {
          const subtitle =
            key === "smartest" && smartestModel
              ? `Auto → ${smartestModel.name}`
              : MODEL_PRESETS[key].summary;
          return (
            <DropdownMenuItem
              key={key}
              onSelect={() => onChange(key)}
              className="flex items-center justify-between gap-2 py-2"
            >
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-foreground">
                  {MODEL_PRESETS[key].label}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {subtitle}
                </div>
              </div>
              {parsed.preset === key && (
                <Check className="size-4 shrink-0 text-espresso" />
              )}
            </DropdownMenuItem>
          );
        })}

        <DropdownMenuSeparator />

        <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
          By gateway
        </DropdownMenuLabel>
        {gatewayGroups.map((group) => (
          <DropdownMenuSub key={group.id}>
            <DropdownMenuSubTrigger>
              <span className="truncate">{group.name}</span>
              <span className="ml-auto mr-1 font-mono text-[10px] text-muted-foreground">
                {group.models.length}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent
              className="w-68 p-1"
              onWheel={(e) => e.stopPropagation()}
            >
              <div
                data-lenis-prevent="true"
                className="max-h-[260px] overflow-x-hidden overflow-y-auto overscroll-contain pr-0.5"
              >
                {group.models.map((m) => (
                  <DropdownMenuItem
                    key={m.id}
                    onSelect={() => onChange(`custom:${m.id}`)}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          m.available === false
                            ? "bg-muted-foreground/25"
                            : m.executionStatus === "exhausted"
                              ? "bg-muted-foreground/50"
                              : "bg-foreground/80"
                        )}
                      />
                      <span
                        className={cn(
                          "truncate font-mono",
                          m.available === false && "text-muted-foreground"
                        )}
                      >
                        {stripProviderNamespace(m.id)}
                      </span>
                    </div>
                    {parsed.customModel === m.id && (
                      <Check className="size-3.5 shrink-0 text-espresso" />
                    )}
                  </DropdownMenuItem>
                ))}
              </div>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ))}

        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <span>All models</span>
            <span className="ml-auto mr-1 font-mono text-[10px] text-muted-foreground">
              {sortedSpecificModels.length}
            </span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent
            className="w-68 p-1"
            onWheel={(e) => e.stopPropagation()}
          >
            <div
              data-lenis-prevent="true"
              className="max-h-[260px] overflow-x-hidden overflow-y-auto overscroll-contain pr-0.5"
            >
              {sortedSpecificModels.map((m) => (
                <DropdownMenuItem
                  key={m.id}
                  onSelect={() => onChange(`custom:${m.id}`)}
                  className="flex items-center justify-between gap-2 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        m.available === false
                          ? "bg-muted-foreground/25"
                          : m.executionStatus === "exhausted"
                            ? "bg-muted-foreground/50"
                            : "bg-foreground/80"
                      )}
                    />
                    <span
                      className={cn(
                        "truncate font-mono",
                        m.available === false && "text-muted-foreground"
                      )}
                    >
                      {stripProviderNamespace(m.id)}
                    </span>
                    {m.providerName && m.providerId && m.providerId !== "freellmapi" && (
                      <span className="shrink-0 rounded border border-border px-1 py-0 text-[9px] text-muted-foreground">
                        {m.providerName}
                      </span>
                    )}
                  </div>
                  {parsed.customModel === m.id && (
                    <Check className="size-3.5 shrink-0 text-espresso" />
                  )}
                </DropdownMenuItem>
              ))}
            </div>
          </DropdownMenuSubContent>
        </DropdownMenuSub>

        {(onOpenCustomProviderSettings || onOpenGatewaySettings) && (
          <>
            <DropdownMenuSeparator />
            {onOpenCustomProviderSettings && (
              <DropdownMenuItem
                onSelect={() => onOpenCustomProviderSettings()}
                className="gap-2 text-xs font-medium text-foreground"
              >
                <Plus className="size-3.5 text-muted-foreground" />
                <span>Custom Provider</span>
              </DropdownMenuItem>
            )}
            {onOpenGatewaySettings && (
              <DropdownMenuItem
                onSelect={() => onOpenGatewaySettings()}
                className="text-xs text-muted-foreground"
              >
                <span>Manage gateways</span>
              </DropdownMenuItem>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export const ChatPane = React.memo(function ChatPane({
  viewMode,
  workspaces,
  activeWorkspace,
  conversations,
  activeConversation,
  messages,
  streamingText,
  streamingStatus,
  streamingTools,
  streamingSteps,
  streamingPlan,
  streamingSubagents,
  latestStreamedMsgId,
  queuedMessages,
  streamingConvId,
  streamingConvIds,
  isStreaming,
  runningCommand,
  activeModelUsed,
  chatError,
  onCancelAutoRetry,
  selectedModel,
  executionMode,
  effortLevel,
  instructionFilesCount,
  models,
  isDesktop,
  terminalMode,
  localCwd,
  onSelectModel,
  onChangeExecutionMode,
  onChangeEffortLevel,
  onApprovePlan,
  onForkConversation,
  onUndoToPoint,
  onCompactConversation,
  onClearConversation,
  onDoctorDiagnostic,
  onRollbackCheckpoint,
  onOpenMemorySettings,
  onOpenCustomProviderSettings,
  onSelectConversation,
  onRenameConversation,
  onDeleteConversation,
  onBackToInbox,
  onNewChat,
  onOpenCommandPalette,
  onSendMessage,
  onSendToBackground,
  onSendQueuedNow,
  onRemoveQueued,
  onStopStreaming,
  onRetryLast,
  onSwitchModelAndContinue,
  onProposalAction,
  onInspectProposal,
  onCommandAction,
  externalDraftInsert,
  activeQuestion,
  onAnswerQuestion,
  onDismissQuestion,
  activeUiReferenceId,
  onOpenUiReference,
  onOpenFileLink,
}: ChatPaneProps) {
  const [input, setInput] = React.useState("");
  const [quotedSelection, setQuotedSelection] = React.useState<string | null>(null);
  const [selectionPopup, setSelectionPopup] = React.useState<{
    text: string;
    top: number;
    left: number;
  } | null>(null);
  const [undoTarget, setUndoTarget] = React.useState<{
    messageId: string;
    content: string;
    removedCount: number;
    editedFilesAfter: number;
  } | null>(null);
  const [undoRollbackFiles, setUndoRollbackFiles] = React.useState(true);
  const [undoBusy, setUndoBusy] = React.useState(false);
  const [attachments, setAttachments] = React.useState<ChatAttachment[]>([]);
  const [isDraggingOver, setIsDraggingOver] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [inboxQuery, setInboxQuery] = React.useState("");
  const [inboxFilter, setInboxFilter] = React.useState<"all" | "active" | "running">("all");
  const newChatLockRef = React.useRef<number>(0);
  const triggerSafeNewChat = React.useCallback(
    (prefillPrompt?: string) => {
      const now = Date.now();
      if (now - newChatLockRef.current < 350) return;
      newChatLockRef.current = now;
      onNewChat();
      if (prefillPrompt) {
        setInput(prefillPrompt);
        setCursorPos(prefillPrompt.length);
        window.requestAnimationFrame(() => {
          const el = composerRef.current;
          if (el) {
            el.focus();
            el.setSelectionRange(prefillPrompt.length, prefillPrompt.length);
          }
        });
      }
    },
    [onNewChat]
  );
  const [selectedIndex, setSelectedIndex] = React.useState(0);
  const [editingTitle, setEditingTitle] = React.useState(false);
  const [titleDraft, setTitleDraft] = React.useState("");
  const [activeMsgId, setActiveMsgId] = React.useState<string | null>(null);
  const [streamStartedAt, setStreamStartedAt] = React.useState<number | null>(null);
  const streamRevealedLenRef = React.useRef(0);
  const [finishedRevealIds, setFinishedRevealIds] = React.useState<Record<string, boolean>>({});
  const chatScrollRef = React.useRef<SmoothScrollHandle | null>(null);
  const msgRefs = React.useRef<Map<string, HTMLElement>>(new Map());
  const isNearBottomRef = React.useRef(true);
  const composerRef = React.useRef<HTMLTextAreaElement | null>(null);
  const composerMirrorRef = React.useRef<HTMLDivElement | null>(null);
  const teamImportInputRef = React.useRef<HTMLInputElement | null>(null);
  const lastExternalDraftIdRef = React.useRef<number | null>(null);

  const buildChatMarkdownTranscript = React.useCallback(() => {
    const title = activeConversation?.title || "Bitter AI Session";
    const wsName = activeWorkspace?.name || "Workspace";
    const header = [
      `# ${title}`,
      ``,
      `- **Workspace**: ${wsName}`,
      `- **Exported**: ${new Date().toISOString()}`,
      activeModelUsed ? `- **Model**: \`${activeModelUsed}\`` : "",
      ``,
      `---`,
      ``,
    ]
      .filter(Boolean)
      .join("\n");

    const body = messages
      .map((m) => {
        const speaker = m.role === "user" ? "## User" : "## Bitter AI";
        const meta = m.model_used ? ` *(${m.model_used})*` : "";
        return `${speaker}${meta}\n\n${m.content || "(tool activity)"}`;
      })
      .join("\n\n---\n\n");

    return `${header}${body}\n`;
  }, [activeConversation?.title, activeWorkspace?.name, activeModelUsed, messages]);

  const handleExportChatMarkdown = React.useCallback(() => {
    const md = buildChatMarkdownTranscript();
    const slug = (activeConversation?.title || "bitter-chat")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug || "bitter-chat"}.md`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Exported chat as Markdown");
  }, [buildChatMarkdownTranscript, activeConversation?.title]);

  const handleCopyShareableTranscript = React.useCallback(async () => {
    try {
      await navigator.clipboard.writeText(buildChatMarkdownTranscript());
      toast.success("Copied shareable Markdown transcript");
    } catch {
      toast.error("Failed to copy transcript");
    }
  }, [buildChatMarkdownTranscript]);

  const handleExportTeamBundle = React.useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (localCwd) params.set("cwd", localCwd);
      if (activeWorkspace?.name) params.set("workspaceName", activeWorkspace.name);
      const res = await fetch(`/api/team-bundle?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        toast.error("Failed to export team config bundle");
        return;
      }
      const bundle = await res.json();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], {
        type: "application/json;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "bitter-team.json";
      a.click();
      URL.revokeObjectURL(url);
      toast.success(
        `Exported team bundle (${bundle.rules?.length ?? 0} rules · ${bundle.mcpServers?.length ?? 0} MCP · ${bundle.skills?.length ?? 0} skills)`
      );
    } catch {
      toast.error("Failed to export team bundle");
    }
  }, [localCwd, activeWorkspace?.name]);

  const handleImportTeamBundleFile = React.useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      try {
        const raw = await file.text();
        const bundle = JSON.parse(raw);
        const res = await fetch("/api/team-bundle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            cwd: localCwd || undefined,
            bundle,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          toast.error(data.error || "Invalid team bundle file");
          return;
        }
        toast.success(
          `Imported team config (${data.importedRules?.length ?? 0} rules, ${data.importedMcp?.length ?? 0} new MCP servers)`
        );
      } catch {
        toast.error("Could not parse team bundle JSON");
      }
    },
    [localCwd]
  );

  React.useEffect(() => {
    if (!externalDraftInsert) return;
    if (lastExternalDraftIdRef.current === externalDraftInsert.id) return;
    lastExternalDraftIdRef.current = externalDraftInsert.id;
    setInput((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${externalDraftInsert.text}` : externalDraftInsert.text));
    window.requestAnimationFrame(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        el.selectionStart = el.value.length;
        el.selectionEnd = el.value.length;
      }
    });
  }, [externalDraftInsert]);

  const attachQuotedSnippet = React.useCallback((rawText: string) => {
    const normalized = rawText.replace(/\r\n/g, "\n").trim().slice(0, 1600);
    if (!normalized) return;
    setQuotedSelection(normalized);
    setSelectionPopup(null);
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // ignore
    }
    window.requestAnimationFrame(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    });
  }, []);

  React.useEffect(() => {
    if (viewMode !== "chat") {
      setSelectionPopup(null);
      return;
    }

    const resolveAssistantSelection = (): { text: string; top: number; left: number } | null => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
      const text = sel.toString().trim();
      if (text.length < 2) return null;

      const anchorEl =
        sel.anchorNode instanceof Element
          ? sel.anchorNode
          : sel.anchorNode?.parentElement ?? null;
      const focusEl =
        sel.focusNode instanceof Element
          ? sel.focusNode
          : sel.focusNode?.parentElement ?? null;
      if (!anchorEl || !focusEl) return null;

      const anchorReply = anchorEl.closest("[data-assistant-reply='true']");
      const focusReply = focusEl.closest("[data-assistant-reply='true']");
      if (!anchorReply || !focusReply) return null;

      if (anchorEl.closest("button, input, textarea, [data-composer='true']")) {
        return null;
      }

      const range = sel.getRangeAt(0);
      let rect = range.getBoundingClientRect();
      if ((!rect || (rect.width === 0 && rect.height === 0)) && range.getClientRects().length > 0) {
        rect = range.getClientRects()[0];
      }
      if (!rect || (rect.width === 0 && rect.height === 0)) return null;

      const pillWidth = 108;
      const centerX = rect.left + rect.width / 2;
      const left = Math.max(
        12 + pillWidth / 2,
        Math.min(window.innerWidth - 12 - pillWidth / 2, centerX)
      );
      const preferAbove = rect.top > 68;
      const top = preferAbove ? rect.top - 42 : Math.min(window.innerHeight - 48, rect.bottom + 8);
      return { text, top, left };
    };

    const syncSelection = () => {
      const next = resolveAssistantSelection();
      setSelectionPopup((prev) => {
        if (!prev && !next) return prev;
        if (
          prev &&
          next &&
          prev.text === next.text &&
          Math.abs(prev.top - next.top) < 2 &&
          Math.abs(prev.left - next.left) < 2
        ) {
          return prev;
        }
        return next;
      });
    };

    // On selectionchange, only clear an open popup when selection collapses (avoid 60Hz reflow/re-render while dragging or typing)
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        setSelectionPopup((prev) => (prev ? null : prev));
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectionPopup((prev) => (prev ? null : prev));
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "l") {
        const active = resolveAssistantSelection();
        if (active) {
          e.preventDefault();
          attachQuotedSnippet(active.text);
        }
      }
    };

    let selRafId: number | null = null;
    const onMouseUp = () => {
      if (selRafId !== null) window.cancelAnimationFrame(selRafId);
      selRafId = window.requestAnimationFrame(() => {
        selRafId = null;
        syncSelection();
      });
    };

    document.addEventListener("mouseup", onMouseUp, { passive: true });
    document.addEventListener("keyup", onMouseUp, { passive: true });
    document.addEventListener("selectionchange", onSelectionChange, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      if (selRafId !== null) window.cancelAnimationFrame(selRafId);
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("keyup", onMouseUp);
      document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [viewMode, attachQuotedSnippet]);

  React.useEffect(() => {
    setSelectionPopup(null);
  }, [activeConversation?.id]);

  const markdownComponents = React.useMemo(
    () => ({
      code: ({
        className,
        children,
      }: {
        className?: string;
        children?: React.ReactNode;
      }) => (
        <CodeBlock className={className} onAskAboutNode={attachQuotedSnippet}>
          {children}
        </CodeBlock>
      ),
      a: ({
        href,
        children,
      }: {
        href?: string;
        children?: React.ReactNode;
      }) => {
        const hrefStr = typeof href === "string" ? href : "";
        const labelStr = typeof children === "string" ? children : "";
        const isFileLink = hrefStr.startsWith("file://");
        const badge = getFileExtensionBadge(labelStr || hrefStr);

        if (isFileLink || badge) {
          return (
            <a
              href={hrefStr || undefined}
              target={isFileLink ? undefined : "_blank"}
              rel={isFileLink ? undefined : "noopener noreferrer"}
              onClick={
                isFileLink && onOpenFileLink
                  ? (e) => {
                      e.preventDefault();
                      onOpenFileLink(hrefStr);
                    }
                  : undefined
              }
              className="bitter-file-link inline-flex items-baseline gap-1 font-medium text-[#4366A8] dark:text-[#96B4E3]"
            >
              {badge && (
                <span
                  className={cn(
                    "font-mono text-[9.5px] font-bold tracking-tight select-none",
                    badge.colorClass
                  )}
                >
                  {badge.label}
                </span>
              )}
              <span>{children}</span>
            </a>
          );
        }

        if (isExternalHttpUrl(hrefStr)) {
          return <InlineUrlPill href={hrefStr} text={labelStr} />;
        }

        return (
          <a
            href={hrefStr || undefined}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#4366A8] underline decoration-[#4366A8]/30 underline-offset-3 hover:decoration-[#4366A8] dark:text-[#96B4E3] dark:decoration-[#96B4E3]/35 dark:hover:decoration-[#96B4E3]"
          >
            {children}
          </a>
        );
      },
      img: ({
        src,
        alt,
      }: {
        src?: string | Blob;
        alt?: string;
      }) => {
        const srcStr = typeof src === "string" ? src.trim() : "";
        // Block automatic external HTTP(S) image loads in Markdown to prevent zero-click data exfiltration
        if (!srcStr || isExternalHttpUrl(srcStr) || /^\/\//.test(srcStr)) {
          return srcStr && isExternalHttpUrl(srcStr) ? (
            <InlineUrlPill href={srcStr} text={alt || "External image"} />
          ) : (
            <span className="text-xs text-muted-foreground">[{alt || "Image"}]</span>
          );
        }
        return (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={srcStr}
            alt={alt || ""}
            className="my-2 max-h-80 max-w-full rounded-lg border border-border object-contain"
          />
        );
      },
      table: ({ children }: { children?: React.ReactNode }) => (
        <div className="bitter-table-wrap my-3">
          <table>{children}</table>
        </div>
      ),
      p: ({ children }: { children?: React.ReactNode }) => (
        <p>{groupInlineCitations(children)}</p>
      ),
      li: ({ children }: { children?: React.ReactNode }) => (
        <li>{groupInlineCitations(children)}</li>
      ),
    }),
    [attachQuotedSnippet, onOpenFileLink]
  );

  const handleStreamRevealProgress = React.useCallback(() => {
    if (!isNearBottomRef.current) return;
    chatScrollRef.current?.scrollToBottom(false);
  }, []);

  const handleLiveRevealedLength = React.useCallback((len: number) => {
    streamRevealedLenRef.current = len;
  }, []);

  React.useEffect(() => {
    streamRevealedLenRef.current = 0;
  }, [activeConversation?.id]);

  React.useEffect(() => {
    if (isStreaming) {
      if (!streamingText) {
        streamRevealedLenRef.current = 0;
      }
      setStreamStartedAt((prev) => prev ?? Date.now());
    } else {
      setStreamStartedAt(null);
    }
  }, [isStreaming, streamingText]);

  const liveWingoToolCalls = React.useMemo<WingoToolCall[]>(() => {
    const out: WingoToolCall[] = streamingSteps.map((st) => ({
      id: st.id,
      name: st.name,
      title: st.detail ? `${st.label} · ${st.detail}` : st.label,
      status: "complete",
    }));

    for (const item of streamingTools) {
      if (
        item.kind === "plan" ||
        item.kind === "plan_approval" ||
        item.kind === "subagent_group" ||
        item.kind === "image_preview" ||
        item.kind === "visual_diff" ||
        item.kind === "skills_used" ||
        item.kind === "ask_user" ||
        item.kind === "research_sources" ||
        item.kind === "follow_up_chips" ||
        item.kind === "ui_references" ||
        item.kind === "live_update"
      )
        continue;
      if (item.kind === "write_file") {
        out.push({
          id: `tool_${item.id}`,
          name: "write_file",
          title: `Writing ${item.path}`,
          status: item.status === "applied" ? "complete" : "running",
          input: { path: item.path },
        });
      } else {
        out.push({
          id: `tool_${item.id}`,
          name: "run_command",
          title: item.command,
          status:
            item.status === "executed"
              ? item.exitCode === 0 || item.exitCode === undefined
                ? "complete"
                : "error"
              : item.status === "denied"
                ? "canceled"
                : "running",
          input: { command: item.command },
          output: item.output,
          error:
            item.status === "denied"
              ? item.reason || "Command blocked"
              : item.exitCode && item.exitCode !== 0
                ? `Exit code ${item.exitCode}`
                : undefined,
        });
      }
    }
    return out;
  }, [streamingSteps, streamingTools]);

  const isStreamingThisConv =
    isStreaming &&
    (!streamingConvId ||
      streamingConvId === activeConversation?.id ||
      (!activeConversation && streamingConvId.startsWith("__draft__:")));

  const streamingConvSet = React.useMemo(
    () => new Set(streamingConvIds ?? (streamingConvId ? [streamingConvId] : [])),
    [streamingConvIds, streamingConvId]
  );

  // Split static message minimap from live streaming preview so every text delta
  // never re-runs markdown regex across all 50+ historical messages!
  const staticMinimapState = React.useMemo(() => {
    let turnNum = 0;
    const list: MinimapItem[] = messages.map((msg) => {
      if (msg.role === "user") turnNum += 1;
      const tools = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      const rawSnippet = (msg.content || "").slice(0, 320);
      const clean = rawSnippet
        .replace(/```[\s\S]*?```/g, "[code]")
        .replace(/[`#>*_~\-|]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      const fallbackTool =
        tools[0]?.kind === "write_file"
          ? `Diff: ${tools[0].path}`
          : tools[0]?.kind === "run_command"
            ? `$ ${tools[0].command}`
            : "";
      return {
        id: msg.id,
        role: msg.role === "user" ? "user" : "assistant",
        turnLabel: `#${Math.max(1, turnNum)}`,
        preview: (clean || fallbackTool || "(message)").slice(0, 96),
        hasTools: tools.length > 0,
      };
    });
    return { list, turnNum };
  }, [messages]);

  const streamPreviewHead = isStreamingThisConv ? streamingText.slice(0, 140) : "";
  const minimapItems = React.useMemo<MinimapItem[]>(() => {
    if (!isStreamingThisConv) return staticMinimapState.list;
    const streamPreview = streamPreviewHead
      .replace(/```[\s\S]*?```/g, "[code]")
      .replace(/[`#>*_~\-|]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return [
      ...staticMinimapState.list,
      {
        id: "__streaming__",
        role: "assistant",
        turnLabel: `#${Math.max(1, staticMinimapState.turnNum)}`,
        preview: (streamPreview || "Responding...").slice(0, 96),
        hasTools: streamingTools.length > 0 || streamingSteps.length > 0,
      },
    ];
  }, [
    staticMinimapState,
    isStreamingThisConv,
    streamPreviewHead,
    streamingTools.length,
    streamingSteps.length,
  ]);

  const lastMinimapScanAtRef = React.useRef(0);

  const handleChatScrollChange = React.useCallback(
    (state: SmoothScrollState) => {
      isNearBottomRef.current = state.isNearBottom;
      setSelectionPopup((prev) => (prev ? null : prev));
      if (minimapItems.length === 0) return;

      const wrap = chatScrollRef.current?.getElement();
      if (!wrap) return;

      const maxScroll = Math.max(0, state.scrollHeight - state.clientHeight);
      if (maxScroll > 20 && maxScroll - state.scrollTop < 28) {
        const lastId = minimapItems[minimapItems.length - 1]?.id ?? null;
        setActiveMsgId((prev) => (prev === lastId ? prev : lastId));
        return;
      }

      // Throttle DOM layout measurement to max ~8Hz so 60/120/144fps scroll never forces reflow every frame
      const now = performance.now();
      if (now - lastMinimapScanAtRef.current < 120) return;
      lastMinimapScanAtRef.current = now;

      const wrapRect = wrap.getBoundingClientRect();
      let candidate = minimapItems[0]?.id ?? null;
      for (const item of minimapItems) {
        const el = msgRefs.current.get(item.id);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.top - wrapRect.top <= 140) {
          candidate = item.id;
        } else {
          break;
        }
      }
      setActiveMsgId((prev) => (prev === candidate ? prev : candidate));
    },
    [minimapItems]
  );

  const handleMinimapJump = React.useCallback((id: string, immediate = false) => {
    const el = msgRefs.current.get(id);
    if (el) {
      chatScrollRef.current?.scrollToElement(el, -24, immediate);
    }
    setActiveMsgId(id);
  }, []);

  React.useEffect(() => {
    if (viewMode !== "chat") return;
    isNearBottomRef.current = true;
    const raf = window.requestAnimationFrame(() => {
      chatScrollRef.current?.scrollToBottom(true);
      const lastId = minimapItems[minimapItems.length - 1]?.id ?? null;
      if (lastId) setActiveMsgId(lastId);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeConversation?.id, viewMode]); // eslint-disable-line react-hooks/exhaustive-deps

  React.useEffect(() => {
    if (viewMode !== "chat") return;
    if (!isNearBottomRef.current) return;
    const raf = window.requestAnimationFrame(() => {
      chatScrollRef.current?.scrollToBottom(false);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [viewMode, messages.length, streamingText, streamingTools.length, streamingSteps.length]);

  React.useEffect(() => {
    setSelectedIndex(0);
  }, [inboxQuery, inboxFilter]);

  const composerExpandedRef = React.useRef(false);
  const adjustComposerHeight = React.useCallback((textVal: string) => {
    const el = composerRef.current;
    if (!el) return;
    // Fast-path single-line short input without forcing synchronous scrollHeight layout reflow on every keystroke
    if (!textVal.includes("\n") && textVal.length < 44) {
      if (composerExpandedRef.current) {
        el.style.height = "auto";
        composerExpandedRef.current = false;
      }
      return;
    }
    composerExpandedRef.current = true;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, []);

  React.useEffect(() => {
    const raf = window.requestAnimationFrame(() => adjustComposerHeight(input));
    return () => window.cancelAnimationFrame(raf);
  }, [input, adjustComposerHeight]);

  const handleAddFiles = React.useCallback(async (fileList: File[]) => {
    if (fileList.length === 0) return;
    const maxTotal = 6;
    const availableSlots = Math.max(0, maxTotal - attachments.length);
    if (availableSlots === 0) {
      toast.error("Maximum 6 attachments per message");
      return;
    }

    const picked = fileList.slice(0, availableSlots);
    const nextItems: ChatAttachment[] = [];
    for (const file of picked) {
      if (file.size > 15 * 1024 * 1024) {
        toast.error(`${file.name} is too large (max 15 MB)`);
        continue;
      }
      try {
        nextItems.push(await fileToChatAttachment(file));
      } catch {
        toast.error(`Failed to read ${file.name}`);
      }
    }

    if (nextItems.length > 0) {
      setAttachments((prev) => [...prev, ...nextItems].slice(0, maxTotal));
    }
  }, [attachments.length]);

  const handleRemoveAttachment = React.useCallback((id: string) => {
    setAttachments((prev) => prev.filter((item) => item.id !== id));
  }, []);

  // Slash commands (`/`) + `@mention` file/folder autocomplete state
  const [cursorPos, setCursorPos] = React.useState<number | null>(null);
  const [acIndex, setAcIndex] = React.useState(0);
  const [acDismissedFor, setAcDismissedFor] = React.useState<string | null>(null);
  const [skillSlashItems, setSkillSlashItems] = React.useState<SlashCommandItem[]>([]);
  const [mentionItems, setMentionItems] = React.useState<MentionFileItem[]>([]);

  React.useEffect(() => {
    if (viewMode !== "chat") return;
    const qs = localCwd ? `?cwd=${encodeURIComponent(localCwd)}` : "";
    fetch(`/api/customizations/skills${qs}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!Array.isArray(d?.skills)) return;
        const mapped: SlashCommandItem[] = d.skills
          .filter((s: { enabled?: boolean }) => s.enabled)
          .map((s: { id: string; slug: string; name: string; description: string; sourceLabel: string }) => ({
            id: `skill-${s.id}`,
            command: s.slug,
            title: `/${s.slug}`,
            description: s.description || s.name,
            category: "skill" as const,
            badge: s.sourceLabel,
            immediate: false,
          }));
        setSkillSlashItems(mapped);
      })
      .catch(() => {});
  }, [viewMode, localCwd]);

  const activeAcTrigger = React.useMemo<{
    mode: "slash" | "mention";
    query: string;
    tokenStart: number;
    tokenEnd: number;
  } | null>(() => {
    const uptoCursor = cursorPos === null ? input : input.slice(0, cursorPos);
    if (!uptoCursor) return null;

    // 1. Leading `/command` before first space
    const slashMatch = /^\/([a-zA-Z0-9_:-]*)$/.exec(uptoCursor);
    if (slashMatch) {
      const key = `slash:${slashMatch[1]}`;
      if (acDismissedFor === key) return null;
      return {
        mode: "slash",
        query: slashMatch[1].toLowerCase(),
        tokenStart: 0,
        tokenEnd: uptoCursor.length,
      };
    }

    // 2. `@path` token preceded by start-of-string or whitespace
    const mentionMatch = /(?:^|\s)@([a-zA-Z0-9_./\\-]*)$/.exec(uptoCursor);
    if (mentionMatch) {
      const q = mentionMatch[1];
      const key = `mention:${q}`;
      if (acDismissedFor === key) return null;
      const atPos = uptoCursor.lastIndexOf("@");
      return {
        mode: "mention",
        query: q,
        tokenStart: atPos,
        tokenEnd: uptoCursor.length,
      };
    }

    return null;
  }, [input, cursorPos, acDismissedFor]);

  const filteredSlashItems = React.useMemo(() => {
    if (activeAcTrigger?.mode !== "slash") return [];
    const q = activeAcTrigger.query;
    const all = [...BUILTIN_SLASH_COMMANDS, ...skillSlashItems];
    if (!q) return all.slice(0, 24);
    return all
      .filter(
        (item) =>
          item.command.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q)
      )
      .slice(0, 24);
  }, [activeAcTrigger, skillSlashItems]);

  React.useEffect(() => {
    if (activeAcTrigger?.mode !== "mention") {
      setMentionItems([]);
      return;
    }
    const q = activeAcTrigger.query;
    const t = window.setTimeout(() => {
      const params = new URLSearchParams();
      if (localCwd) params.set("cwd", localCwd);
      if (q) params.set("q", q);
      fetch(`/api/local/search?${params.toString()}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (Array.isArray(d?.items)) setMentionItems(d.items);
        })
        .catch(() => {});
    }, 90);
    return () => window.clearTimeout(t);
  }, [activeAcTrigger, localCwd]);

  React.useEffect(() => {
    setAcIndex(0);
  }, [activeAcTrigger?.mode, activeAcTrigger?.query]);

  const executeImmediateSlash = async (cmd: string, restArgs = "") => {
    setInput("");
    if (composerRef.current) composerRef.current.style.height = "auto";

    if (cmd === "compact") {
      await onCompactConversation(restArgs);
      return true;
    }
    if (cmd === "clear") {
      await onClearConversation();
      return true;
    }
    if (cmd === "fork") {
      await onForkConversation();
      return true;
    }
    if (cmd === "doctor") {
      await onDoctorDiagnostic();
      return true;
    }
    if (cmd === "memory") {
      onOpenMemorySettings();
      return true;
    }
    if (cmd === "rollback") {
      await onRollbackCheckpoint(restArgs.trim() || undefined);
      return true;
    }
    return false;
  };

  const handleSelectSlashItem = (item: SlashCommandItem) => {
    setAcDismissedFor(null);
    if (item.immediate) {
      void executeImmediateSlash(item.command);
      return;
    }
    const nextVal = `/${item.command} `;
    setInput(nextVal);
    setCursorPos(nextVal.length);
    window.requestAnimationFrame(() => {
      composerRef.current?.focus();
      composerRef.current?.setSelectionRange(nextVal.length, nextVal.length);
    });
  };

  const handleSelectMentionItem = (item: MentionFileItem) => {
    if (!activeAcTrigger) return;
    const before = input.slice(0, activeAcTrigger.tokenStart);
    const after = input.slice(activeAcTrigger.tokenEnd);
    const inserted = `@${item.path} `;
    const nextVal = `${before}${inserted}${after.replace(/^\s+/, "")}`;
    const nextPos = before.length + inserted.length;
    setAcDismissedFor(null);
    setInput(nextVal);
    setCursorPos(nextPos);
    window.requestAnimationFrame(() => {
      composerRef.current?.focus();
      composerRef.current?.setSelectionRange(nextPos, nextPos);
    });
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed && attachments.length === 0 && !quotedSelection) return;

    // Handle immediate built-in slash commands locally (`/compact`, `/clear`, `/fork`, `/doctor`, `/memory`)
    const slashMatch = /^\/([a-zA-Z0-9_:-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
    if (slashMatch && attachments.length === 0 && !quotedSelection) {
      const cmd = slashMatch[1].toLowerCase();
      const rest = (slashMatch[2] || "").trim();
      if (
        cmd === "compact" ||
        cmd === "clear" ||
        cmd === "fork" ||
        cmd === "doctor" ||
        cmd === "memory" ||
        cmd === "rollback"
      ) {
        await executeImmediateSlash(cmd, rest);
        return;
      }
    }
    isNearBottomRef.current = true;
    const outgoingAttachments = attachments;
    let outgoingText = trimmed;
    if (quotedSelection) {
      const quotedBlock = quotedSelection
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
      outgoingText = trimmed
        ? `${quotedBlock}\n\n${trimmed}`
        : `${quotedBlock}\n\nJelaskan bagian ini lebih detail.`;
    }
    setInput("");
    setQuotedSelection(null);
    setAttachments([]);
    if (composerRef.current) {
      composerRef.current.style.height = "auto";
    }
    await onSendMessage(outgoingText, outgoingAttachments);
  };

  const wsNameMap = React.useMemo(
    () => new Map(workspaces.map((w) => [w.id, w.name])),
    [workspaces]
  );

  const isEmptyStartState =
    messages.length === 0 && !isStreamingThisConv && !chatError;

  const handleSelectGhostAction = React.useCallback((promptText: string) => {
    setAcDismissedFor(null);
    setInput(promptText);
    setCursorPos(promptText.length);
    requestAnimationFrame(() => {
      const el = composerRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(promptText.length, promptText.length);
    });
  }, []);

  const commitHeaderRename = async () => {
    setEditingTitle(false);
    if (!activeConversation || !titleDraft.trim()) return;
    await onRenameConversation(activeConversation.id, titleDraft.trim());
  };

  const nowMs = Date.now();
  const filteredInbox = conversations.filter((c) => {
    const matchesQuery =
      c.title.toLowerCase().includes(inboxQuery.toLowerCase()) ||
      (c.last_message_preview ?? "")
        .toLowerCase()
        .includes(inboxQuery.toLowerCase());
    if (!matchesQuery) return false;
    if (inboxFilter === "active") {
      const isLive = streamingConvSet.has(c.id);
      const isRecent = nowMs - new Date(c.updated_at).getTime() < 60 * 60 * 1000;
      return isLive || isRecent;
    }
    if (inboxFilter === "running") {
      return streamingConvSet.has(c.id);
    }
    return true;
  });

  const todayCutoff = nowMs - 24 * 60 * 60 * 1000;
  const todayInbox = filteredInbox.filter(
    (c) => new Date(c.updated_at).getTime() >= todayCutoff || streamingConvSet.has(c.id)
  );
  const earlierInbox = filteredInbox.filter(
    (c) => new Date(c.updated_at).getTime() < todayCutoff && !streamingConvSet.has(c.id)
  );
  const flatInboxOrder = [...todayInbox, ...earlierInbox];
  const clampedIndex = Math.min(selectedIndex, Math.max(0, flatInboxOrder.length - 1));

  React.useEffect(() => {
    if (!undoTarget || undoBusy) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setUndoTarget(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undoTarget, undoBusy]);

  // Keep latest message-action handlers in a ref so memoized message list NEVER re-renders on typing or streaming deltas
  const msgHandlersRef = React.useRef({
    onUndoToPoint,
    onProposalAction,
    onInspectProposal,
    onCommandAction,
    onApprovePlan,
    onChangeExecutionMode,
    onSendMessage,
    onForkConversation,
    onRetryLast,
    onOpenUiReference,
  });
  msgHandlersRef.current = {
    onUndoToPoint,
    onProposalAction,
    onInspectProposal,
    onCommandAction,
    onApprovePlan,
    onChangeExecutionMode,
    onSendMessage,
    onForkConversation,
    onRetryLast,
    onOpenUiReference,
  };

  const hasUndoHandler = Boolean(onUndoToPoint);
  const activeConvIdForMsgs = activeConversation?.id ?? null;

  const renderedMessages = React.useMemo(() => {
    return messages.map((msg, idx) => {
      const isOffscreenCandidate = idx < messages.length - 2;
      if (msg.role === "user") {
        const canUndoThisMessage =
          hasUndoHandler &&
          Boolean(activeConvIdForMsgs) &&
          Boolean(msg.id) &&
          !msg.id.startsWith("temp_");
        const openUndoConfirm = () => {
          const afterSlice = messages.slice(idx);
          let editedFilesAfter = 0;
          for (const m of afterSlice) {
            if (m.role !== "assistant" || !Array.isArray(m.tool_calls)) continue;
            for (const tc of m.tool_calls) {
              if (tc.kind === "write_file" && tc.status === "applied") {
                editedFilesAfter += 1;
              }
            }
          }
          setUndoRollbackFiles(isDesktop && Boolean(localCwd) && editedFilesAfter > 0);
          setUndoTarget({
            messageId: msg.id,
            content: msg.content || "",
            removedCount: afterSlice.length,
            editedFilesAfter,
          });
        };
        const userInner = (
          <>
            <div className="surface-active min-w-0 max-w-[85%] space-y-2 rounded-xl border border-border px-4 py-2.5 text-sm leading-relaxed text-foreground break-words [overflow-wrap:anywhere]">
              {msg.attachments && msg.attachments.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {msg.attachments.map((att) =>
                    att.kind === "image" && att.dataUrl ? (
                      <div
                        key={att.id}
                        className="overflow-hidden rounded-lg border border-border bg-background/60"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={att.dataUrl}
                          alt={att.name}
                          className="max-h-36 max-w-[200px] object-cover"
                        />
                      </div>
                    ) : (
                      <div
                        key={att.id}
                        className="inline-flex max-w-[220px] items-center gap-1.5 rounded-lg border border-border bg-background/60 px-2.5 py-1 text-xs text-text-secondary"
                      >
                        {att.kind === "image" ? (
                          <ImageIcon className="size-3.5 shrink-0 stroke-[1.5]" />
                        ) : (
                          <FileText className="size-3.5 shrink-0 stroke-[1.5]" />
                        )}
                        <span className="truncate font-mono text-[11px] text-foreground">
                          {att.name}
                        </span>
                      </div>
                    )
                  )}
                </div>
              )}
              {msg.content &&
                (() => {
                  const parsedQuote = parseAskQuotedUserMessage(msg.content);
                  if (!parsedQuote) {
                    return (
                      <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                        {renderUserMessageWithSlashHighlight(msg.content)}
                      </p>
                    );
                  }
                  return (
                    <div className="space-y-2">
                      <UserAskQuoteCapsule quote={parsedQuote.quote} />
                      {parsedQuote.body && (
                        <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                          {renderUserMessageWithSlashHighlight(parsedQuote.body)}
                        </p>
                      )}
                    </div>
                  );
                })()}
            </div>
            {canUndoThisMessage && (
              <div className="flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
                <button
                  type="button"
                  onClick={openUndoConfirm}
                  title="Undo percakapan ke titik ini (reset konteks AI & kembalikan pertanyaan ke input)"
                  className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                >
                  <RotateCcw className="size-3 stroke-[1.75]" />
                  <span>Undo to this point</span>
                </button>
              </div>
            )}
          </>
        );
        if (isOffscreenCandidate) {
          return (
            <div
              key={msg.id}
              ref={(el) => {
                if (el) msgRefs.current.set(msg.id, el);
                else msgRefs.current.delete(msg.id);
              }}
              className="bitter-msg-item group flex flex-col items-end gap-1"
            >
              {userInner}
            </div>
          );
        }
        return (
          <motion.div
            key={msg.id}
            ref={(el) => {
              if (el) msgRefs.current.set(msg.id, el);
              else msgRefs.current.delete(msg.id);
            }}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="group flex flex-col items-end gap-1"
          >
            {userInner}
          </motion.div>
        );
      }

      const tools = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      const isLastAssistant = idx === messages.length - 1;

      const assistantInner = (
        <>
          {/* 01 · Pure Seamless Live Update Lead (above untouched step-by-step & automated steps) */}
          {tools
            .filter(
              (item): item is LiveUpdateItem =>
                item.kind === "live_update" &&
                item.phase !== "progress" &&
                item.text.trim() !== (msg.content || "").trim()
            )
            .map((item) => (
              <div
                key={item.id}
                data-live-update="lead"
                className="min-w-0 max-w-full"
              >
                <MemoizedMarkdown content={item.text} components={markdownComponents} />
              </div>
            ))}

          {tools
            .filter((item) => item.kind === "plan")
            .map((item) => (
              <AgentPlanCard key={item.id} steps={item.steps} />
            ))}

          {tools
            .filter((item) => item.kind === "subagent_group")
            .map((item) => (
              <SubagentGroupCard
                key={item.id}
                agents={item.agents}
                autoSpawned={item.autoSpawned}
              />
            ))}

          {tools
            .filter((item): item is ImagePreviewItem => item.kind === "image_preview")
            .map((item) => (
              <ImagePreviewCard key={item.id} item={item} />
            ))}

          {tools
            .filter((item): item is VisualDiffItem => item.kind === "visual_diff")
            .map((item) => (
              <VisualDiffCard key={item.id} item={item} />
            ))}

          {tools
            .filter(
              (item): item is UiReferenceShowcaseItem => item.kind === "ui_references"
            )
            .map((item) => (
              <UiReferenceChatCard
                key={item.id}
                item={item}
                isActiveInPanel={activeUiReferenceId === item.id}
                onOpenPreview={(target) => msgHandlersRef.current.onOpenUiReference?.(target)}
              />
            ))}

          {tools
            .filter(
              (item): item is ResearchSourcesItem => item.kind === "research_sources"
            )
            .map((item) => (
              <ResearchSourcesCard
                key={item.id}
                item={item}
                reportMarkdown={msg.content || undefined}
                onSelectFollowUp={
                  !isStreaming ? (q) => void msgHandlersRef.current.onSendMessage(q) : undefined
                }
              />
            ))}

          {/* 01 · Pure Seamless Interleaved Live Update Progress (below steps, above final reply) */}
          {tools
            .filter(
              (item): item is LiveUpdateItem =>
                item.kind === "live_update" &&
                item.phase === "progress" &&
                item.text.trim() !== (msg.content || "").trim()
            )
            .map((item) => (
              <div
                key={item.id}
                data-live-update="progress"
                className="min-w-0 max-w-full text-foreground/85"
              >
                <MemoizedMarkdown content={item.text} components={markdownComponents} />
              </div>
            ))}

          {msg.content &&
            !tools.some(
              (item) =>
                item.kind === "plan_approval" &&
                Boolean(item.title) &&
                (Boolean(item.summary) || (item.steps?.length ?? 0) > 0)
            ) && (
            <div data-assistant-reply="true" className="min-w-0 max-w-full">
              {msg.id === latestStreamedMsgId &&
              !finishedRevealIds[msg.id] &&
              streamRevealedLenRef.current < Math.max(0, msg.content.length - 80) ? (
                <SmoothStreamingMarkdown
                  text={msg.content}
                  streaming={false}
                  initialRevealedLengthRef={streamRevealedLenRef}
                  onProgress={handleStreamRevealProgress}
                  onComplete={() =>
                    setFinishedRevealIds((prev) => ({ ...prev, [msg.id]: true }))
                  }
                  components={markdownComponents}
                />
              ) : (
                <MemoizedMarkdown content={msg.content} components={markdownComponents} />
              )}
            </div>
          )}

          {tools
            .filter(
              (item): item is FileProposal | CommandRequest =>
                (item.kind === "write_file" || item.kind === "run_command") &&
                item.status === "pending"
            )
            .map((item) =>
              item.kind === "write_file" ? (
                <ProposalCard
                  key={item.id}
                  proposal={item}
                  onApply={() => msgHandlersRef.current.onProposalAction(msg.id, item.id, "apply")}
                  onReject={() => msgHandlersRef.current.onProposalAction(msg.id, item.id, "reject")}
                  onInspect={() => msgHandlersRef.current.onInspectProposal(item, msg.id)}
                />
              ) : (
                <CommandCard
                  key={item.id}
                  req={item}
                  running={runningCommand}
                  onRun={() => msgHandlersRef.current.onCommandAction(msg.id, item, false)}
                  onDeny={() => msgHandlersRef.current.onCommandAction(msg.id, item, true)}
                />
              )
            )}

          {tools
            .filter((item) => item.kind === "plan_approval")
            .map((item) => (
              <PlanApprovalCard
                key={item.id}
                item={item}
                isStreaming={isStreaming}
                onApprove={() => msgHandlersRef.current.onApprovePlan(msg.id)}
                onEdit={() => {
                  msgHandlersRef.current.onChangeExecutionMode("plan");
                  composerRef.current?.focus();
                }}
              />
            ))}

          {!isStreaming &&
            tools
              .filter(
                (item): item is FollowUpSuggestionsItem =>
                  item.kind === "follow_up_chips"
              )
              .map((item) => (
                <div key={item.id} className="flex flex-wrap gap-1.5 pt-1">
                  {item.chips.map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      onClick={() => void msgHandlersRef.current.onSendMessage(chip.prompt)}
                      className="rounded-full border border-border bg-card px-3 py-1 text-[11px] text-muted-foreground transition-colors hover:border-control-border-hover hover:bg-secondary/70 hover:text-foreground"
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              ))}

          <div className="flex items-center justify-between pt-0.5">
            <span className="font-mono text-xs text-muted-foreground">
              {msg.model_used || ""}
            </span>

            <div className="flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
              {msg.content && (
                <CopyButton
                  value={msg.content}
                  variant="ghost"
                  size="sm"
                  copyLabel="Copy response"
                  copiedLabel="Copied"
                  successTone="neutral"
                  className="h-6 px-2 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  Copy
                </CopyButton>
              )}
              {activeConvIdForMsgs &&
                !isStreaming &&
                /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
                  msg.id
                ) && (
                <motion.button
                  type="button"
                  {...press}
                  onClick={() => void msgHandlersRef.current.onForkConversation(msg.id)}
                  title="Fork conversation from this message"
                  className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                >
                  <GitBranch className="size-3" />
                  <span>Fork</span>
                </motion.button>
              )}
              {isLastAssistant && !isStreaming && (
                <motion.button
                  type="button"
                  {...press}
                  onClick={() => msgHandlersRef.current.onRetryLast()}
                  className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                >
                  <RotateCcw className="size-3 stroke-[1.5]" />
                  <span>Retry</span>
                </motion.button>
              )}
            </div>
          </div>
        </>
      );

      if (isOffscreenCandidate) {
        return (
          <div
            key={msg.id}
            ref={(el) => {
              if (el) msgRefs.current.set(msg.id, el);
              else msgRefs.current.delete(msg.id);
            }}
            className="bitter-msg-item group min-w-0 max-w-full space-y-3"
          >
            {assistantInner}
          </div>
        );
      }
      return (
        <motion.div
          key={msg.id}
          ref={(el) => {
            if (el) msgRefs.current.set(msg.id, el);
            else msgRefs.current.delete(msg.id);
          }}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
          className="group min-w-0 max-w-full space-y-3"
        >
          {assistantInner}
        </motion.div>
      );
    });
  }, [
    messages,
    hasUndoHandler,
    activeConvIdForMsgs,
    isDesktop,
    localCwd,
    markdownComponents,
    activeUiReferenceId,
    isStreaming,
    latestStreamedMsgId,
    finishedRevealIds,
    handleStreamRevealProgress,
    runningCommand,
  ]);

  const renderInboxRow = (conv: ConversationData, idx: number) => {
    const isRunning = streamingConvSet.has(conv.id);
    const isRecent = nowMs - new Date(conv.updated_at).getTime() < 60 * 60 * 1000;
    const isKeyboardActive = idx === clampedIndex && Boolean(inboxQuery);

    return (
      <div
        key={conv.id}
        onClick={() => onSelectConversation(conv.id)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelectConversation(conv.id);
          }
        }}
        className={cn(
          "group flex cursor-pointer items-center justify-between gap-4 px-3.5 py-2.5 transition-colors duration-120 hover:bg-secondary/50",
          isKeyboardActive && "bg-secondary/60"
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          {isRunning ? (
            <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-foreground shadow-[0_0_8px_rgba(255,255,255,0.55)]" />
          ) : isRecent ? (
            <span className="size-1.5 shrink-0 rounded-full bg-foreground/80" />
          ) : (
            <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40" />
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13.5px] font-medium text-foreground">
              {conv.title}
            </div>
            {conv.last_message_preview && (
              <div className="mt-0.5 truncate text-[12px] text-muted-foreground">
                {conv.last_message_preview}
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          <span className="hidden rounded-md border border-border/80 bg-secondary/50 px-1.5 py-0.5 text-[11px] text-text-secondary sm:inline-block">
            {wsNameMap.get(conv.workspace_id) || "Workspace"}
          </span>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {formatRelativeTime(conv.updated_at)}
          </span>
          <button
            type="button"
            aria-label={`Delete ${conv.title}`}
            onClick={(e) => {
              e.stopPropagation();
              onDeleteConversation(conv.id);
            }}
            className="rounded-md p-1 text-muted-foreground opacity-0 transition-opacity duration-120 hover:bg-secondary hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100"
          >
            <Trash2 className="size-3.5 stroke-[1.5]" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <>
      {viewMode === "inbox" ? (
        <div
          key="view-inbox"
          className="flex h-full min-h-0 flex-col overflow-hidden bg-background"
        >
          <SmoothScrollArea>
            <div className="mx-auto w-full max-w-[720px] px-6 py-10">
              {/* Quiet Command Inbox Header (#1 Linear × Cupertino) */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3.5">
                  <h1 className="text-[19px] font-semibold tracking-[-0.02em] text-foreground">
                    Inbox
                  </h1>

                  <div className="inline-flex h-7 items-center rounded-lg border border-border bg-card p-0.5 text-xs">
                    {(
                      [
                        { id: "all", label: "All" },
                        { id: "active", label: "Recent" },
                        { id: "running", label: "Running" },
                      ] as const
                    ).map((tab) => {
                      const active = inboxFilter === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setInboxFilter(tab.id)}
                          className={cn(
                            "relative h-6 rounded-md px-2.5 text-xs transition-colors duration-120",
                            active
                              ? "bg-secondary font-medium text-foreground"
                              : "text-muted-foreground hover:text-foreground"
                          )}
                        >
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <Button
                  type="button"
                  size="sm"
                  onClick={() => triggerSafeNewChat()}
                  className="h-8 gap-2 rounded-lg px-3 text-[12.5px] font-medium"
                >
                  <Plus className="size-3.5" />
                  <span>Start conversation</span>
                  <span className="hidden rounded border border-background/20 bg-background/10 px-1 py-0.5 font-mono text-[10px] leading-none opacity-75 sm:inline">
                    ⌘N
                  </span>
                </Button>
              </div>

              {/* Search Input with Keycaps */}
              <div className="mt-4 flex h-[38px] items-center gap-2.5 rounded-[10px] border border-border bg-card px-3 transition-colors duration-150 focus-within:border-foreground/28">
                <Search className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
                <input
                  data-bare-focus="true"
                  value={inboxQuery}
                  onChange={(e) => setInboxQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
                      e.preventDefault();
                      onOpenCommandPalette();
                    } else if (e.key === "ArrowDown" && flatInboxOrder.length > 0) {
                      e.preventDefault();
                      setSelectedIndex((i) => Math.min(flatInboxOrder.length - 1, i + 1));
                    } else if (e.key === "ArrowUp" && flatInboxOrder.length > 0) {
                      e.preventDefault();
                      setSelectedIndex((i) => Math.max(0, i - 1));
                    } else if (e.key === "Enter" && flatInboxOrder[clampedIndex]) {
                      e.preventDefault();
                      onSelectConversation(flatInboxOrder[clampedIndex].id);
                    }
                  }}
                  placeholder="Search conversations, workspaces, or snippets..."
                  className="h-full w-full bg-transparent text-[13px] text-foreground placeholder:text-muted-foreground"
                />
                {inboxQuery ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setInboxQuery("")}
                    className="rounded-sm p-1 text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3.5 stroke-[1.5]" />
                  </button>
                ) : (
                  <span className="hidden items-center gap-1 sm:inline-flex">
                    <Kbd>⌘</Kbd>
                    <Kbd>K</Kbd>
                  </span>
                )}
              </div>

              {/* Quiet Grouped Conversation Timeline */}
              {flatInboxOrder.length === 0 ? (
                <div className="mt-5 rounded-[14px] border border-dashed border-border/90 bg-card/40 px-6 py-11 text-center">
                  <p className="text-[14px] font-medium text-foreground">
                    {inboxQuery
                      ? "No matching conversations"
                      : inboxFilter === "running"
                        ? "No running conversations right now"
                        : "No conversations in this workspace yet"}
                  </p>
                  <p className="mt-1 text-[12.5px] text-muted-foreground">
                    {inboxQuery
                      ? "Try another keyword or clear your filter."
                      : "Start a new thread or pick a quick workflow below."}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    className="mt-4 h-8 gap-1.5 rounded-lg px-3.5 text-[12.5px]"
                    onClick={() => triggerSafeNewChat()}
                  >
                    <Plus className="size-3.5" />
                    <span>Start conversation</span>
                  </Button>
                  {!inboxQuery && (
                    <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                      {[
                        { label: "Inspect codebase", prompt: "Inspect this codebase architecture and summarize key files." },
                        { label: "Fix failing tests", prompt: "Run tests, diagnose any failures, and fix them." },
                        { label: "Review git diff", prompt: "Review the latest git diff for bugs or regressions." },
                      ].map((chip) => (
                        <button
                          key={chip.label}
                          type="button"
                          onClick={() => triggerSafeNewChat(chip.prompt)}
                          className="rounded-lg border border-border bg-card px-2.5 py-1 text-[12px] text-text-secondary transition-colors duration-120 hover:border-foreground/25 hover:bg-secondary/60 hover:text-foreground"
                        >
                          {chip.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="mt-5 space-y-5">
                  {todayInbox.length > 0 && (
                    <div>
                      <div className="mb-2 pl-1 text-[11px] font-medium tracking-[0.06em] uppercase text-muted-foreground">
                        Today
                      </div>
                      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                        {todayInbox.map((conv, idx) => renderInboxRow(conv, idx))}
                      </div>
                    </div>
                  )}
                  {earlierInbox.length > 0 && (
                    <div>
                      <div className="mb-2 pl-1 text-[11px] font-medium tracking-[0.06em] uppercase text-muted-foreground">
                        Earlier
                      </div>
                      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                        {earlierInbox.map((conv, idx) =>
                          renderInboxRow(conv, todayInbox.length + idx)
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </SmoothScrollArea>
        </div>
      ) : (
        <div
          key="view-chat"
          className="flex h-full min-h-0 flex-col overflow-hidden bg-background"
        >
          {/* Chat Subbar */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Back to Inbox"
            onClick={onBackToInbox}
          >
            <ArrowLeft className="size-4" />
          </Button>

          {editingTitle && activeConversation ? (
            <Input
              autoFocus
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={commitHeaderRename}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitHeaderRename();
                } else if (e.key === "Escape") {
                  setEditingTitle(false);
                }
              }}
              className="h-7 w-56 text-xs"
            />
          ) : (
            <button
              type="button"
              disabled={!activeConversation}
              onClick={() => {
                if (!activeConversation) return;
                setTitleDraft(activeConversation.title);
                setEditingTitle(true);
              }}
              className="truncate rounded-md px-1.5 py-0.5 text-[13px] font-medium text-foreground transition-colors hover:bg-secondary/60 disabled:pointer-events-none"
            >
              {activeConversation?.title || "New conversation"}
            </button>
          )}

          <Badge variant="secondary" className="hidden sm:inline-flex">
            <FolderOpen className="size-3" />
            <span>
              {isDesktop && terminalMode === "local"
                ? localCwd.split(/[\\/]/).filter(Boolean).pop() || activeWorkspace.name
                : activeWorkspace.name}
            </span>
          </Badge>
        </div>

        <div className="flex items-center gap-2">
          {activeConversation && messages.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Fork conversation"
              title="Fork conversation into a new branch (/fork)"
              onClick={() => void onForkConversation()}
            >
              <GitBranch className="size-4" />
            </Button>
          )}
          <input
            ref={teamImportInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleImportTeamBundleFile(e)}
            className="hidden"
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Share and Team Export"
                title="Share / Export chat & Team rules bundle"
              >
                <Share2 className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuLabel>Share &amp; Team Collab</DropdownMenuLabel>
              <DropdownMenuItem
                disabled={messages.length === 0}
                onSelect={() => handleExportChatMarkdown()}
              >
                <Download className="size-3.5" />
                <span>Export chat as Markdown</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={messages.length === 0}
                onSelect={() => void handleCopyShareableTranscript()}
              >
                <FileText className="size-3.5" />
                <span>Copy shareable transcript</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void handleExportTeamBundle()}>
                <Download className="size-3.5" />
                <span>Export Team Config (.json)</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => teamImportInputRef.current?.click()}
              >
                <Upload className="size-3.5" />
                <span>Import Team Config (.json)</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="New conversation"
            title="New conversation"
            onClick={onNewChat}
          >
            <Plus className="size-4" />
          </Button>
        </div>
      </div>

      {/* Messages Stream: #4 Lenis Inertia Momentum + #6 Message Minimap Scrubber */}
      {!isEmptyStartState && (
        <SmoothScrollArea
          ref={chatScrollRef}
          hideScrollbar
          onScrollChange={handleChatScrollChange}
          overlay={
            <ChatMinimapRail
              items={minimapItems}
              activeId={activeMsgId}
              onJumpTo={handleMinimapJump}
            />
          }
        >
          <div className="mx-auto flex w-full max-w-[680px] min-w-0 flex-col gap-6 py-8 pr-10 pl-6">

          {renderedMessages}

          {/* Live Streaming Block with Wingo UI MatrixOrb, ReasoningIndicator & ToolCallTimeline */}
          {isStreamingThisConv && (
            <motion.div
              ref={(el) => {
                if (el) msgRefs.current.set("__streaming__", el);
                else msgRefs.current.delete("__streaming__");
              }}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={springs.smooth}
              className="min-w-0 max-w-full space-y-3"
            >
              {/* 01 · Pure Seamless Live Update Lead (appears immediately above untouched Zenitsu Thinking + steps) */}
              {streamingTools
                .filter(
                  (item): item is LiveUpdateItem =>
                    item.kind === "live_update" && item.phase !== "progress"
                )
                .map((item) => (
                  <div
                    key={item.id}
                    data-live-update="lead"
                    className="min-w-0 max-w-full"
                  >
                    <MemoizedMarkdown content={item.text} components={markdownComponents} />
                  </div>
                ))}

              {/* Minimalist Zenitsu Avatar + Quiet "Thinking · 1s" Indicator (zero duplicate steps/timer) */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border/80 bg-[#0F0F11]">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src="/splash/ronin-start.jpg"
                    alt=""
                    width={28}
                    height={28}
                    className="size-7 object-contain mix-blend-lighten"
                  />
                </span>
                <ReasoningIndicator
                  streaming={!streamingText}
                  startedAt={streamStartedAt ?? undefined}
                  showIcon={false}
                  tone="neutral"
                  shimmer
                  size="sm"
                  className="shrink-0"
                  classNames={{
                    label: "overflow-visible text-clip whitespace-nowrap pr-2",
                  }}
                  labels={BITTER_REASONING_LABELS}
                />
                {streamingStatus &&
                  !/\b(vane|deep research|searching web|researching)\b/i.test(streamingStatus) && (
                    <span className="inline-flex min-w-0 max-w-[360px] items-center gap-1.5 rounded-full border border-border bg-secondary/70 px-2.5 py-0.5 text-[11px] text-text-secondary">
                      <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />
                      <span className="truncate">{streamingStatus}</span>
                    </span>
                  )}
              </div>

              {/* 01 · Quiet Signal Card (Live Vane Searching State) */}
              {streamingStatus &&
                /\b(vane|deep research|searching web|researching)\b/i.test(streamingStatus) && (
                  <VaneSearchingLiveCard status={streamingStatus} />
                )}

              {/* Live Agent Task Checklist (appears right after thinking for multi-step fixes & builds) */}
              {streamingPlan.length > 0 && (
                <AgentPlanCard steps={streamingPlan} />
              )}

              {/* Live Parallel Sub-Agents Card */}
              {streamingSubagents.map((grp) => (
                <SubagentGroupCard
                  key={grp.id}
                  agents={grp.agents}
                  autoSpawned={grp.autoSpawned}
                />
              ))}

              {/* Wingo UI ToolCallTimeline for live auto-executed steps & commands */}
              {liveWingoToolCalls.length > 0 && (
                <ToolCallTimeline
                  variant="inline"
                  size="sm"
                  tone="neutral"
                  calls={liveWingoToolCalls}
                  labels={BITTER_TOOL_TIMELINE_LABELS}
                />
              )}

              {/* Live Captured Screenshots / Inspected Images */}
              {streamingTools
                .filter((item): item is ImagePreviewItem => item.kind === "image_preview")
                .map((item) => (
                  <ImagePreviewCard key={item.id} item={item} />
                ))}

              {/* Live Visual Diff Comparisons */}
              {streamingTools
                .filter((item): item is VisualDiffItem => item.kind === "visual_diff")
                .map((item) => (
                  <VisualDiffCard key={item.id} item={item} />
                ))}

              {/* Live Interactive UI/UX Reference Showcases */}
              {streamingTools
                .filter(
                  (item): item is UiReferenceShowcaseItem => item.kind === "ui_references"
                )
                .map((item) => (
                  <UiReferenceChatCard
                    key={item.id}
                    item={item}
                    isActiveInPanel={activeUiReferenceId === item.id}
                    onOpenPreview={(target) => onOpenUiReference?.(target)}
                  />
                ))}

              {/* Live Bitter Deep Research Sources */}
              {streamingTools
                .filter(
                  (item): item is ResearchSourcesItem => item.kind === "research_sources"
                )
                .map((item) => (
                  <ResearchSourcesCard
                    key={item.id}
                    item={item}
                    reportMarkdown={streamingText || undefined}
                  />
                ))}

              {/* 01 · Pure Seamless Interleaved Live Update Progress (below untouched automated steps) */}
              {streamingTools
                .filter(
                  (item): item is LiveUpdateItem =>
                    item.kind === "live_update" && item.phase === "progress"
                )
                .map((item) => (
                  <div
                    key={item.id}
                    data-live-update="progress"
                    className="min-w-0 max-w-full text-foreground/85"
                  >
                    <MemoizedMarkdown content={item.text} components={markdownComponents} />
                  </div>
                ))}

              {streamingText &&
                !streamingTools.some(
                  (item) =>
                    item.kind === "plan_approval" &&
                    Boolean(item.title) &&
                    (Boolean(item.summary) || (item.steps?.length ?? 0) > 0)
                ) && (
                <div data-assistant-reply="true" className="min-w-0 max-w-full">
                  <SmoothStreamingMarkdown
                    text={streamingText}
                    streaming={true}
                    onRevealedLengthChange={handleLiveRevealedLength}
                    onProgress={handleStreamRevealProgress}
                    components={markdownComponents}
                  />
                </div>
              )}

              {/* Live 03 · Summary + Steps Ghost Plan Card (zero blank gap before DB commit) */}
              {streamingTools
                .filter((item) => item.kind === "plan_approval")
                .map((item) => (
                  <PlanApprovalCard
                    key={item.id}
                    item={item}
                    isStreaming={true}
                    onApprove={() => {}}
                  />
                ))}
            </motion.div>
          )}

          <AnimatePresence>
            {chatError && (
              <motion.div
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 4 }}
                transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs text-foreground"
              >
                <span className="min-w-0 text-text-secondary">{chatError}</span>
                <div className="flex shrink-0 items-center gap-1.5">
                  {onSwitchModelAndContinue && (
                    <Button
                      type="button"
                      variant="default"
                      size="xs"
                      className="shrink-0"
                      onClick={() => {
                        onCancelAutoRetry();
                        onSwitchModelAndContinue();
                      }}
                    >
                      <Zap className="size-3.5" />
                      <span>Switch to Auto &amp; Continue</span>
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    className="shrink-0"
                    onClick={() => {
                      onCancelAutoRetry();
                      onRetryLast();
                    }}
                  >
                    <RotateCcw className="size-3.5" />
                    <span>Retry</span>
                  </Button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="h-2 shrink-0" />
        </div>
      </SmoothScrollArea>
      )}

      {/* A10 Glass-Edge Composer + Ghost Icons (centered on empty start, docked at bottom once active) */}
      <div
        className={cn(
          "bg-background",
          isEmptyStartState
            ? "flex flex-1 flex-col items-center justify-center px-6 pb-10"
            : "shrink-0 px-4 pt-1 pb-4"
        )}
      >
        <div className={cn("w-full", isEmptyStartState && "mx-auto max-w-[660px]")}>
          {isEmptyStartState && (
            <motion.h2
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={springs.smooth}
              className="mb-5 text-center text-[26px] font-normal tracking-[-0.03em] text-foreground select-none"
            >
              What can I help with?
            </motion.h2>
          )}

          <div className={cn(isEmptyStartState && "relative")}>
            <div className={cn(isEmptyStartState && "absolute right-0 bottom-full left-0 z-30")}>
              <ComposerAutocomplete
                mode={activeAcTrigger?.mode ?? null}
                slashItems={filteredSlashItems}
                mentionItems={mentionItems}
                activeIndex={acIndex}
                onHoverIndex={setAcIndex}
                onSelectSlash={handleSelectSlashItem}
                onSelectMention={handleSelectMentionItem}
              />
            </div>

        {/* Queued Follow-Up Messages Tray with "Send now" Immediate Dispatch */}
        <AnimatePresence initial={false}>
          {queuedMessages.length > 0 && (
            <motion.div
              initial={{ opacity: 0, y: 6, height: 0 }}
              animate={{ opacity: 1, y: 0, height: "auto" }}
              exit={{ opacity: 0, y: 4, height: 0 }}
              transition={springs.smooth}
              className="mx-auto mb-2 max-w-[680px] overflow-hidden"
            >
              <div className="rounded-xl border border-border bg-card/85 px-3 py-2 shadow-[var(--surface-highlight)]">
                <div className="mb-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5 font-medium text-text-secondary">
                    <span className="size-1.5 rounded-full bg-foreground/70" />
                    <span>Queued · {queuedMessages.length}</span>
                  </span>
                  <span>Runs next automatically, or click Send now</span>
                </div>
                <div className="space-y-1">
                  <AnimatePresence initial={false}>
                    {queuedMessages.map((q) => (
                      <motion.div
                        key={q.id}
                        layout
                        initial={{ opacity: 0, y: 4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, x: -6 }}
                        transition={springs.snappy}
                        className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background/70 px-2.5 py-1.5 text-xs"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <span className="truncate text-foreground">
                            {q.text || `${q.attachments?.length ?? 0} attachment(s)`}
                          </span>
                          {q.attachments && q.attachments.length > 0 && (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-card px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                              <Paperclip className="size-2.5" />
                              {q.attachments.length}
                            </span>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            type="button"
                            size="xs"
                            variant="secondary"
                            onClick={() => onSendQueuedNow(q.id)}
                            title="Interrupt current response and send immediately"
                            className="h-6 rounded-md px-2 text-[11px]"
                          >
                            <ArrowUp className="size-3" />
                            <span>Send now</span>
                          </Button>
                          <button
                            type="button"
                            aria-label="Remove queued message"
                            title="Remove from queue"
                            onClick={() => onRemoveQueued(q.id)}
                            className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                          >
                            <X className="size-3" />
                          </button>
                        </div>
                      </motion.div>
                    ))}
                  </AnimatePresence>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Antigravity-Style Interactive Question Dock right above the chat composer */}
        <QuestionDock
          item={activeQuestion ?? null}
          disabled={isStreaming}
          onSubmitAnswer={(ans) => onAnswerQuestion?.(ans)}
          onDismiss={() => onDismissQuestion?.()}
        />

        <form
          onSubmit={handleSubmit}
          data-composer="true"
          onDragOver={(e) => {
            e.preventDefault();
            if (!isDraggingOver) setIsDraggingOver(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setIsDraggingOver(false);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            setIsDraggingOver(false);
            const dropped = Array.from(e.dataTransfer.files ?? []);
            if (dropped.length > 0) {
              handleAddFiles(dropped).catch(() => {});
            }
          }}
          className={cn(
            "mx-auto border bg-card transition-[border-color,box-shadow,background-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
            isEmptyStartState
              ? "max-w-[660px] rounded-[15px] px-3 pt-2.5 pb-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_10px_28px_rgba(0,0,0,0.06)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_12px_32px_rgba(0,0,0,0.38)]"
              : "max-w-[680px] rounded-xl p-2 shadow-[var(--surface-highlight)]",
            isDraggingOver
              ? "border-dashed border-foreground/45 bg-secondary/40"
              : /^\/[a-zA-Z0-9_:-]+(?:\s|$)/.test(input)
                ? "border-foreground/30 focus-within:border-foreground/45"
                : "border-border focus-within:border-foreground/28"
          )}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*,video/*,.mp4,.mov,.webm,.mkv,.avi,.m4v,.pdf,.docx,.xlsx,.pptx,.txt,.md,.json,.csv,.js,.jsx,.ts,.tsx,.py,.rs,.go,.java,.c,.cpp,.h,.html,.css,.scss,.xml,.yaml,.yml,.toml,.sql,.sh,.ps1,.env,.log"
            className="hidden"
            onChange={(e) => {
              const selected = Array.from(e.target.files ?? []);
              e.target.value = "";
              if (selected.length > 0) {
                handleAddFiles(selected).catch(() => {});
              }
            }}
          />

          {/* Selected AI Snippet Whisper Capsule Pill (Select-to-Ask) */}
          <AnimatePresence initial={false}>
            {quotedSelection &&
              (() => {
                const quoteLines = quotedSelection
                  .split("\n")
                  .map((l) => l.trim())
                  .filter(Boolean);
                const firstLine = quoteLines[0] || quotedSelection.replace(/\s+/g, " ").trim();
                const isCode = looksLikeCodeSnippet(quotedSelection);
                return (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={springs.smooth}
                    className="overflow-hidden"
                  >
                    <div className="mb-1.5 flex items-center">
                      <div className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-foreground/[0.09] bg-foreground/[0.045] py-1 pr-1.5 pl-2.5 text-xs text-muted-foreground">
                        <CornerDownRight className="size-3 shrink-0 opacity-70" />
                        <span
                          title={quotedSelection}
                          className={cn(
                            "min-w-0 max-w-[440px] truncate text-[11.5px] text-foreground/85",
                            isCode && "font-mono text-[11px]"
                          )}
                        >
                          {firstLine}
                        </span>
                        {quoteLines.length > 1 && (
                          <span className="shrink-0 font-mono text-[10px] opacity-60">
                            · {quoteLines.length} lines
                          </span>
                        )}
                        <button
                          type="button"
                          aria-label="Remove quoted selection"
                          onClick={() => setQuotedSelection(null)}
                          className="ml-0.5 shrink-0 rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
                        >
                          <X className="size-3" />
                        </button>
                      </div>
                    </div>
                  </motion.div>
                );
              })()}
          </AnimatePresence>

          {/* Attached Files & Images Preview Strip */}
          <AnimatePresence initial={false}>
            {attachments.length > 0 && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={springs.smooth}
                className="overflow-hidden"
              >
                <div className="mb-1.5 flex flex-wrap gap-2 px-1.5 pt-1">
                  {attachments.map((att) =>
                    att.kind === "image" && att.dataUrl ? (
                      <motion.div
                        key={att.id}
                        layout
                        initial={{ opacity: 0, scale: 0.92 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.9 }}
                        transition={springs.snappy}
                        className="group relative size-13 overflow-hidden rounded-lg border border-border bg-background"
                        title={`${att.name} (${formatBytes(att.size)})`}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={att.dataUrl}
                          alt={att.name}
                          className="size-full object-cover"
                        />
                        <button
                          type="button"
                          aria-label={`Remove ${att.name}`}
                          onClick={() => handleRemoveAttachment(att.id)}
                          className="absolute top-0.5 right-0.5 flex size-4 items-center justify-center rounded-full bg-background/90 text-foreground opacity-85 shadow-sm transition-opacity hover:opacity-100"
                        >
                          <X className="size-2.5" />
                        </button>
                      </motion.div>
                    ) : (
                      <motion.div
                        key={att.id}
                        layout
                        initial={{ opacity: 0, scale: 0.94 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.9 }}
                        transition={springs.snappy}
                        className="inline-flex max-w-[210px] items-center gap-1.5 rounded-lg border border-border bg-background/70 py-1 pr-1.5 pl-2 text-xs"
                        title={`${att.name} (${formatBytes(att.size)})`}
                      >
                        <FileText className="size-3.5 shrink-0 stroke-[1.5] text-muted-foreground" />
                        <span className="truncate font-mono text-[11px] text-foreground">
                          {att.name}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                          {formatBytes(att.size)}
                        </span>
                        <button
                          type="button"
                          aria-label={`Remove ${att.name}`}
                          onClick={() => handleRemoveAttachment(att.id)}
                          className="rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                        >
                          <X className="size-3" />
                        </button>
                      </motion.div>
                    )
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="relative w-full">
            {(() => {
              const slashMatch = /^(\/[a-zA-Z0-9_:-]+)([\s\S]*)$/.exec(input);
              if (!slashMatch) return null;
              return (
                <div
                  ref={composerMirrorRef}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 max-h-[180px] overflow-hidden px-2.5 py-1.5 text-sm leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-foreground"
                >
                  <span className="rounded-[4px] bg-foreground/10 text-foreground ring-1 ring-foreground/20 [box-decoration-break:clone]">
                    {slashMatch[1]}
                  </span>
                  <span>{slashMatch[2]}</span>
                  {input.endsWith("\n") ? "\u200b" : ""}
                </div>
              );
            })()}
            <textarea
              ref={composerRef}
              data-bare-focus="true"
              value={input}
              onScroll={(e) => {
                if (composerMirrorRef.current) {
                  composerMirrorRef.current.scrollTop = e.currentTarget.scrollTop;
                }
              }}
              onChange={(e) => {
                setAcDismissedFor(null);
                setInput(e.target.value);
                setCursorPos(e.target.selectionStart ?? e.target.value.length);
              }}
              onClick={(e) => {
                setCursorPos(e.currentTarget.selectionStart ?? input.length);
              }}
              onKeyUp={(e) => {
                if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
                  setCursorPos(e.currentTarget.selectionStart ?? input.length);
                }
              }}
              onPaste={(e) => {
                const items = Array.from(e.clipboardData?.items ?? []);
                const pastedFiles: File[] = [];
                for (const item of items) {
                  if (item.kind === "file") {
                    const f = item.getAsFile();
                    if (f) pastedFiles.push(f);
                  }
                }
                if (pastedFiles.length > 0) {
                  e.preventDefault();
                  handleAddFiles(pastedFiles).catch(() => {});
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Tab" && e.shiftKey) {
                  e.preventDefault();
                  onChangeExecutionMode(executionMode === "plan" ? "auto" : "plan");
                  return;
                }
                const acListLen =
                  activeAcTrigger?.mode === "slash"
                    ? filteredSlashItems.length
                    : activeAcTrigger?.mode === "mention"
                      ? mentionItems.length
                      : 0;

                if (activeAcTrigger && acListLen > 0) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setAcIndex((prev) => (prev + 1) % acListLen);
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setAcIndex((prev) => (prev - 1 + acListLen) % acListLen);
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setAcDismissedFor(`${activeAcTrigger.mode}:${activeAcTrigger.query}`);
                    return;
                  }
                  if (e.key === "Tab" && !e.shiftKey) {
                    e.preventDefault();
                    if (activeAcTrigger.mode === "slash" && filteredSlashItems[acIndex]) {
                      handleSelectSlashItem(filteredSlashItems[acIndex]);
                    } else if (activeAcTrigger.mode === "mention" && mentionItems[acIndex]) {
                      handleSelectMentionItem(mentionItems[acIndex]);
                    }
                    return;
                  }
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    if (activeAcTrigger.mode === "slash" && filteredSlashItems[acIndex]) {
                      handleSelectSlashItem(filteredSlashItems[acIndex]);
                    } else if (activeAcTrigger.mode === "mention" && mentionItems[acIndex]) {
                      handleSelectMentionItem(mentionItems[acIndex]);
                    }
                    return;
                  }
                }

                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              placeholder={
                isDraggingOver
                  ? "Drop files here"
                  : isStreaming
                    ? "Queue message..."
                    : executionMode === "plan"
                      ? "Describe what you want to plan..."
                      : "Ask anything..."
              }
              rows={1}
              className={cn(
                "relative z-10 block max-h-[180px] w-full resize-none bg-transparent px-2.5 py-1.5 text-sm leading-relaxed placeholder:text-muted-foreground",
                isEmptyStartState ? "min-h-[44px]" : "min-h-[40px]",
                /^\/[a-zA-Z0-9_:-]+/.test(input)
                  ? "text-transparent caret-foreground selection:bg-foreground/20"
                  : "text-foreground"
              )}
            />
          </div>

          <div
            className={cn(
              "flex items-center justify-between gap-2 px-1",
              isEmptyStartState ? "mt-2.5" : "mt-1"
            )}
          >
            {/* Bottom-left: Attach + active BITTER.md indicator */}
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-label="Attach files or images"
                title="Attach files or images (or paste / drag & drop)"
                onClick={() => fileInputRef.current?.click()}
                className="h-7 gap-1.5 rounded-lg px-2 text-xs font-normal text-text-secondary hover:text-foreground"
              >
                <Paperclip className="size-3.5 stroke-[1.5]" />
                <span className="hidden sm:inline">Attach</span>
                {attachments.length > 0 && (
                  <span className="font-mono text-[10px] tabular-nums text-foreground">
                    {attachments.length}
                  </span>
                )}
              </Button>

              {/* Whisper Ghost Auto | Plan Mode Toggle (non-locking default Auto + manual Plan) */}
              <div
                data-execution-mode-toggle="ghost"
                role="group"
                aria-label="Execution mode"
                title="Auto executes directly (with smart auto-plan on big tasks). Switch to Plan (or Shift+Tab) to review a plan first."
                className="inline-flex h-7 items-center gap-0.5 rounded-lg border border-foreground/[0.08] bg-foreground/[0.015] p-0.5"
              >
                <button
                  type="button"
                  onClick={() => onChangeExecutionMode("auto")}
                  className={cn(
                    "h-full rounded-[6px] px-2 text-[11px] font-medium transition-colors",
                    executionMode === "auto"
                      ? "bg-foreground/[0.08] text-foreground"
                      : "text-muted-foreground hover:text-foreground/80"
                  )}
                >
                  Auto
                </button>
                <button
                  type="button"
                  onClick={() => onChangeExecutionMode("plan")}
                  className={cn(
                    "h-full rounded-[6px] px-2 text-[11px] font-medium transition-colors",
                    executionMode === "plan"
                      ? "bg-[#4366A8]/12 text-[#4366A8] dark:bg-[#96B4E3]/12 dark:text-[#96B4E3]"
                      : "text-muted-foreground hover:text-foreground/80"
                  )}
                >
                  Plan
                </button>
              </div>

              {instructionFilesCount > 0 && (
                <span
                  title={`${instructionFilesCount} project instruction file(s) loaded (BITTER.md / AGENTS.md / CLAUDE.md)`}
                  className="hidden items-center gap-1 rounded-md border border-border bg-secondary/40 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground md:inline-flex"
                >
                  AGENTS.md
                </span>
              )}
            </div>

            {/* Bottom-right: Effort + Model preset selector + submit / queue / stop */}
            <div className="flex items-center gap-1">
              <EffortSelector
                value={effortLevel}
                onChange={onChangeEffortLevel}
              />

              <ModelSelector
                value={selectedModel}
                models={models}
                activeModelUsed={activeModelUsed}
                onChange={onSelectModel}
                onOpenGatewaySettings={onOpenMemorySettings}
                onOpenCustomProviderSettings={onOpenCustomProviderSettings}
              />

              {isStreaming && (
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  onClick={onStopStreaming}
                  className="h-7 rounded-lg px-2.5"
                >
                  <Square className="size-3 fill-current" />
                  <span>Stop</span>
                </Button>
              )}

              {onSendToBackground && input.trim().length > 0 && (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => {
                    const trimmed = input.trim();
                    if (!trimmed) return;
                    setInput("");
                    setAttachments([]);
                    if (composerRef.current) {
                      composerRef.current.style.height = "auto";
                    }
                    onSendToBackground(trimmed);
                  }}
                  aria-label="Run in background agent"
                  title="Run in background agent (isolated worktree, keep chatting)"
                  className="rounded-lg text-muted-foreground hover:text-foreground"
                >
                  <TablerSubtaskIcon className="size-3.5" />
                </Button>
              )}

              {(!isStreaming || input.trim().length > 0 || attachments.length > 0 || Boolean(quotedSelection)) && (
                <Button
                  type="submit"
                  size="icon-sm"
                  disabled={!input.trim() && attachments.length === 0 && !quotedSelection}
                  aria-label={isStreaming ? "Queue message" : "Send message"}
                  title={isStreaming ? "Add to queue (Enter)" : "Send message (Enter)"}
                  className="rounded-lg"
                >
                  <ArrowUp className="size-4" />
                </Button>
              )}
            </div>
          </div>
        </form>
          </div>

          {isEmptyStartState && (
            <motion.div
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ ...springs.smooth, delay: 0.04 }}
              className="mt-3.5 flex flex-wrap items-center justify-center gap-1.5"
            >
              {START_GHOST_ACTIONS.map((action) => {
                const Icon = action.icon;
                return (
                  <button
                    key={action.id}
                    type="button"
                    onClick={() => handleSelectGhostAction(action.prompt)}
                    className="inline-flex items-center gap-1.5 rounded-[9px] border border-transparent bg-transparent px-2.5 py-1.5 text-[12.5px] font-normal text-text-secondary transition-[background-color,border-color,color,transform] duration-150 ease-[var(--motion-ease-out)] hover:border-border hover:bg-card hover:text-foreground active:scale-[0.97]"
                  >
                    <Icon className="size-3.5 shrink-0 stroke-[1.7]" />
                    <span>{action.label}</span>
                  </button>
                );
              })}
            </motion.div>
          )}
        </div>
      </div>
        </div>
      )}
    {/* Select-to-Ask Monochrome Floating Pill */}
    <AnimatePresence>
      {selectionPopup && viewMode === "chat" && (
        <motion.div
          initial={{ opacity: 0, y: 4, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 2, scale: 0.96 }}
          transition={{ duration: 0.13, ease: [0.22, 1, 0.36, 1] }}
          style={{
            position: "fixed",
            top: selectionPopup.top,
            left: selectionPopup.left,
            transform: "translateX(-50%)",
          }}
          className="z-50"
        >
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onClick={() => attachQuotedSnippet(selectionPopup.text)}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-black/10 bg-white/95 px-2.5 text-[12px] font-medium text-zinc-900 shadow-[0_8px_24px_rgba(0,0,0,0.14),inset_0_1px_0_rgba(255,255,255,0.9)] backdrop-blur-md transition-colors hover:bg-zinc-50 dark:border-white/[0.12] dark:bg-[#17171b]/95 dark:text-zinc-100 dark:shadow-[0_12px_28px_rgba(0,0,0,0.58),inset_0_1px_0_rgba(255,255,255,0.11)] dark:hover:bg-[#222228]"
          >
            <span className="size-1.5 rounded-full bg-current opacity-75" />
            <span>Ask</span>
            <span className="ml-0.5 font-mono text-[10px] opacity-50">Ctrl+L</span>
          </button>
        </motion.div>
      )}
    </AnimatePresence>
    {undoTarget && (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
        onClick={() => {
          if (!undoBusy) setUndoTarget(null);
        }}
      >
        <div
          className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <RotateCcw className="size-4 text-foreground" />
              <h3 className="text-sm font-semibold text-foreground">
                Undo to this point?
              </h3>
            </div>
            <button
              type="button"
              disabled={undoBusy}
              onClick={() => setUndoTarget(null)}
              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <X className="size-4" />
            </button>
          </div>

          <p className="mt-2.5 text-xs leading-relaxed text-text-secondary">
            {undoTarget.removedCount} pesan mulai dari titik ini ke bawah akan dihapus dan sesi
            konteks AI akan di-reset bersih — AI tidak akan mengingat jawaban setelah titik ini.
            Teks pertanyaanmu akan dikembalikan ke kotak input.
          </p>

          {undoTarget.content && (
            <div className="mt-3 rounded-lg border border-border bg-background/70 px-3 py-2 text-xs text-foreground">
              <p className="line-clamp-3 whitespace-pre-wrap break-words">
                {undoTarget.content}
              </p>
            </div>
          )}

          {isDesktop && localCwd && undoTarget.editedFilesAfter > 0 && (
            <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-lg border border-border bg-secondary/40 px-3 py-2.5 text-xs text-foreground">
              <input
                type="checkbox"
                checked={undoRollbackFiles}
                disabled={undoBusy}
                onChange={(e) => setUndoRollbackFiles(e.target.checked)}
                className="mt-0.5 accent-foreground"
              />
              <span className="leading-relaxed">
                <span className="font-medium">Kembalikan perubahan file workspace</span>
                <span className="block text-[11px] text-text-secondary">
                  Rollback checkpoint otomatis untuk {undoTarget.editedFilesAfter} editan file
                  setelah titik ini.
                </span>
              </span>
            </label>
          )}

          <div className="mt-4 flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={undoBusy}
              onClick={() => setUndoTarget(null)}
            >
              Batal
            </Button>
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={undoBusy}
              onClick={async () => {
                if (!onUndoToPoint || !undoTarget) return;
                setUndoBusy(true);
                try {
                  const res = await onUndoToPoint(
                    undoTarget.messageId,
                    undoRollbackFiles
                  );
                  if (res.ok) {
                    const restored = res.restoredPrompt ?? undoTarget.content;
                    setUndoTarget(null);
                    if (restored) {
                      setInput(restored);
                      setCursorPos(restored.length);
                      window.requestAnimationFrame(() => {
                        const el = composerRef.current;
                        if (el) {
                          el.focus();
                          el.setSelectionRange(restored.length, restored.length);
                        }
                      });
                    }
                  }
                } finally {
                  setUndoBusy(false);
                }
              }}
            >
              {undoBusy ? (
                <>
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  Memproses...
                </>
              ) : (
                <>
                  <RotateCcw className="mr-1.5 size-3.5" />
                  Undo to this point
                </>
              )}
            </Button>
          </div>
        </div>
      </div>
    )}
    </>
  );
});

function ImagePreviewCard({ item }: { item: ImagePreviewItem }) {
  const [zoomed, setZoomed] = React.useState(false);

  const handleDownload = () => {
    const ext = item.dataUrl.startsWith("data:image/png") ? "png" : "jpg";
    const safeName = item.title
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "screenshot";
    const a = document.createElement("a");
    a.href = item.dataUrl;
    a.download = `${safeName}.${ext}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  return (
    <>
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex items-center justify-between gap-2 border-b border-border bg-secondary/25 px-3.5 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <ImageIcon className="size-3.5 shrink-0 stroke-[1.5] text-muted-foreground" />
            <span className="truncate font-medium text-foreground">{item.title}</span>
            {item.subtitle && (
              <span className="hidden truncate text-[11px] text-muted-foreground sm:inline">
                · {item.subtitle}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {item.width && item.height && (
              <span className="mr-1 font-mono text-[10.5px] tabular-nums text-muted-foreground">
                {item.width}×{item.height}
              </span>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title="Download image"
              aria-label="Download image"
              onClick={handleDownload}
              className="size-6 text-muted-foreground hover:text-foreground"
            >
              <Download className="size-3" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title="Expand full view"
              aria-label="Expand full view"
              onClick={() => setZoomed(true)}
              className="size-6 text-muted-foreground hover:text-foreground"
            >
              <Maximize2 className="size-3" />
            </Button>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setZoomed(true)}
          title="Click to zoom"
          className="group relative block w-full overflow-hidden bg-background/60 text-left"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={item.dataUrl}
            alt={item.title}
            className="max-h-[420px] w-full object-contain transition-transform duration-200 group-hover:scale-[1.005]"
          />
        </button>
      </div>

      <AnimatePresence>
        {zoomed && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setZoomed(false)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-6 backdrop-blur-xs"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={springs.snappy}
              onClick={(e) => e.stopPropagation()}
              className="relative flex max-h-[92vh] max-w-[92vw] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
            >
              <div className="flex items-center justify-between gap-4 border-b border-border px-4 py-2.5 text-xs">
                <div className="min-w-0 truncate">
                  <span className="font-medium text-foreground">{item.title}</span>
                  {item.subtitle && (
                    <span className="ml-2 text-muted-foreground">{item.subtitle}</span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={handleDownload}
                    className="h-7 gap-1 px-2 text-xs"
                  >
                    <Download className="size-3" />
                    <span>Download</span>
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label="Close preview"
                    onClick={() => setZoomed(false)}
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>
              </div>
              <div className="overflow-auto bg-background p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={item.dataUrl}
                  alt={item.title}
                  className="max-h-[82vh] max-w-[88vw] object-contain"
                />
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

function ProposalCard({
  proposal,
  onApply,
  onReject,
  onInspect,
}: {
  proposal: FileProposal;
  onApply: () => void;
  onReject: () => void;
  onInspect: () => void;
}) {
  const [expanded, setExpanded] = React.useState(proposal.status === "pending");
  const stats = React.useMemo(
    () => countDiffStats(proposal.originalContent, proposal.proposedContent),
    [proposal.originalContent, proposal.proposedContent]
  );

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 items-center gap-2 text-left"
        >
          <ChevronRight
            className={cn(
              "size-3.5 shrink-0 stroke-[1.5] text-muted-foreground transition-transform duration-180 ease-[cubic-bezier(0.22,1,0.36,1)]",
              expanded && "rotate-90"
            )}
          />
          <FileCode2 className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
          <span className="truncate font-mono text-foreground">{proposal.path}</span>
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
            <span className="text-positive">+{stats.added}</span>
            <span className="text-destructive">-{stats.removed}</span>
          </span>
        </button>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onInspect}
          >
            Open Diff
          </Button>

          {proposal.status === "pending" ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={onReject}
              >
                Reject
              </Button>
              <Button
                type="button"
                size="xs"
                onClick={onApply}
              >
                Apply
              </Button>
            </>
          ) : (
            <Badge
              variant={proposal.status === "applied" ? "secondary" : "outline"}
              className="capitalize"
            >
              {proposal.status === "applied" ? "Applied" : "Rejected"}
            </Badge>
          )}
        </div>
      </div>

      <AnimatePresence initial={false}>
        {expanded && stats.previewLines.length > 0 && (
          <motion.div
            {...presets.collapse}
            className="overflow-hidden border-t border-border bg-background/60"
          >
            <div className="overflow-x-auto py-2 font-mono text-[11px] leading-relaxed">
              {stats.previewLines.map((ln, idx) => (
                <div
                  key={idx}
                  className={cn(
                    "px-3.5 py-0.5 whitespace-pre",
                    ln.type === "add" && "bg-positive/10 text-positive",
                    ln.type === "del" && "bg-destructive/10 text-destructive",
                    ln.type === "ctx" && "text-muted-foreground"
                  )}
                >
                  <span className="mr-2 inline-block w-3 select-none opacity-70">
                    {ln.type === "add" ? "+" : ln.type === "del" ? "-" : " "}
                  </span>
                  {ln.text}
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function CommandCard({
  req,
  running,
  onRun,
  onDeny,
}: {
  req: CommandRequest;
  running: boolean;
  onRun: () => void;
  onDeny: () => void;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <TerminalIcon className="mt-0.5 size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
          <code className="break-all whitespace-pre-wrap font-mono text-foreground">{req.command}</code>
        </div>

        <div className="flex items-center gap-1.5">
          {req.status === "pending" ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={running}
                onClick={onDeny}
              >
                <X className="size-3.5" />
                <span>Deny</span>
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={!req.allowed || running}
                onClick={onRun}
              >
                {running ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Play className="size-3.5" />
                )}
                <span>Run</span>
              </Button>
            </>
          ) : (
            <Badge
              variant="outline"
              className={cn(
                req.status === "executed" && req.exitCode === 0 && "text-positive",
                req.status === "executed" &&
                  req.exitCode !== undefined &&
                  req.exitCode !== 0 &&
                  "text-destructive"
              )}
            >
              {req.status === "denied"
                ? "Denied"
                : req.exitCode !== undefined
                  ? `Done · exit ${req.exitCode}`
                  : "Done"}
            </Badge>
          )}
        </div>
      </div>

      {!req.allowed && req.reason && (
        <p className="border-t border-border px-3.5 py-2 text-xs text-destructive">
          {req.reason}
        </p>
      )}
      {req.output && (
        <pre className="max-h-36 overflow-auto border-t border-border bg-background/70 px-3.5 py-2.5 font-mono text-[11px] leading-relaxed text-text-secondary">
          {req.output}
        </pre>
      )}
    </div>
  );
}
