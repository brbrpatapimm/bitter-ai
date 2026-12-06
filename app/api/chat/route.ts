import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { randomUUID } from "crypto";
import type OpenAI from "openai";
import { resolveAuth } from "@/lib/auth";
import {
  isNonAgentOrLowQualityModel,
  parseModelSelection,
  resolveDesktopFastModelChain,
  resolveModelChain,
  resolveVisionModelChain,
} from "@/lib/models";
import {
  clearModelCooldown,
  fetchLiveModels,
  getClientForModel,
  isModelOnCooldown,
  isRateLimitOrRetryableError,
  markModelTemporarilyUnavailable,
} from "@/lib/llm";
import {
  HEDGE_DELAY_DESKTOP_MS,
  HEDGE_DELAY_MS,
  buildPartialAssistantContent,
  compactToolItemsForDb,
  getFirstTokenTimeoutMs,
  hasSubstantiveProgress,
  prioritizeFailoverCandidates,
  shouldLaunchHedgedBackup,
} from "@/lib/model-failover";
import {
  evaluateCommandPolicy,
  evaluateLocalCommandPolicy,
} from "@/lib/command-policy";
import { normalizeWorkspacePath, persistWorkspaceFile } from "@/lib/workspace-files";
import { executeWorkspaceCommand } from "@/lib/workspace-command";
import { extractDocumentFromBuffer, saveAttachmentToLocalCache } from "@/lib/doc-extract";
import {
  convertPdfToVisualEditablePptx,
  extractVideoKeyframes,
  isVideoFileName,
} from "@/lib/visual-doc";
import { recordLocalSessionMessage } from "@/lib/local-sessions";
import {
  resolveRedirectUrlsInMarkdown,
  reverseImageSearch,
  runWebSearch,
  scrapeWebUrl,
  type VaneSearchSource,
} from "@/lib/web-tools";
import { isDeepResearchPrompt, runDeepResearch } from "@/lib/deep-research";
import {
  isVaneSearchPrompt,
  type VaneFocusSource,
  type VaneOptimizationMode,
} from "@/lib/vane-search";
import { getCompactLiveBrowserContext } from "@/lib/browser-cdp";
import {
  AdaptiveStrategyTracker,
  extractAutoLearnedHabits,
  generateSmartFollowUpChips,
} from "@/lib/agent-brain";
import {
  buildDeepCodingContextBlock,
  isDeepCodingTurn,
  scanProposedCodeQuality,
} from "@/lib/code-quality";
import { createAutomation } from "@/lib/automations-store";
import {
  isReadmeInstallStubSkill,
  listAllSkills,
  matchAutoTriggeredSkills,
} from "@/lib/skills-store";
import {
  buildDependencyGraph,
  editLocalFileBatch,
  editLocalFileSurgical,
  FileTimeTracker,
  findSymbolInWorkspace,
  searchCodeInWorkspace,
} from "@/lib/code-intel";
import { generateVisualAsset, previewWebPage } from "@/lib/web-preview";
import {
  getDevServerLogs,
  listDevServers,
  startDevServer,
  stopDevServer,
} from "@/lib/dev-server";
import {
  buildBitterMemoryPromptBlock,
  distillProceduralSkill,
  manageMemoryEntry,
  rankSessionSnippets,
} from "@/lib/bitter-memory";
import { getKnownProviderSecrets } from "@/lib/cloud-providers";
import {
  acquireProviderSlot,
  clearProviderRateLimit,
  getProviderRateLimitState,
  recordProviderRateLimit,
} from "@/lib/provider-queue";
import { redactSecrets } from "@/lib/secret-mask";
import { getFileDiagnostics } from "@/lib/lsp-diagnostics";
import {
  inspectWorkspaceStack,
  runGitAction,
  runGitInspect,
  runProjectVerification,
} from "@/lib/project-intel";
import {
  buildLiveScreenContextPrompt,
  captureDesktopSnapshot,
  getMonitorSnapshotState,
  readMonitorSettings,
} from "@/lib/screen-monitor";
import {
  captureWindowViaWorker,
  controlDesktopApp,
  evaluateAppControlSafety,
  inspectAppUi,
  isPureDesktopControlTurn,
  NON_DESKTOP_RESEARCH_OR_INFO_RE,
  tryDirectDesktopFastPath,
  warmAppAutomationWorker,
  type ControlAppParams,
} from "@/lib/app-automation";
import {
  ComputerUseActionGuard,
  isControlDeviceAuthorized,
  looksLikePrematureManualTutorial,
  parseControlDeviceCommand,
  type MouseSequenceStep,
} from "@/lib/mouse-control";
import {
  callMcpServerTool,
  loadActiveMcpToolBindings,
  type ActiveMcpToolBinding,
} from "@/lib/mcp-client";
import {
  planAutoSubagents,
  resolveSubagentModelChain,
  runParallelSubagents,
  type SubagentPreset,
} from "@/lib/subagents";
import {
  buildPromptMasterBrief,
  filterRelevantMcpBindings,
  isDirectSimpleCommand,
} from "@/lib/prompt-master";
import {
  buildHighIqLocalSystemPrompt,
  withToolRecovery,
} from "@/lib/harness-iq";
import {
  capToolsForProviderApi,
  classifyToolProfile,
  compactToolSchemas,
  pruneToolsForProfile,
} from "@/lib/token-optimizer";
import {
  executeLocalShellCommand,
  formatFileWithLineNumbers,
  getDefaultLocalCwd,
  isLocalDesktopRuntime,
  listLocalEntries,
  readLocalFile,
  readLocalImageAsDataUrl,
  resolveLocalPath,
  writeLocalFile,
} from "@/lib/local-fs";
import {
  appendMemoryNote,
  buildAutoMemoryPromptBlock,
  buildEffortAndStylePromptBlock,
  loadProjectInstructions,
  mapEffortToReasoningParam,
  readAgentPreferences,
} from "@/lib/agent-context";
import {
  ACP_NATIVE_TOOL_REJECTED_MARKER,
  detectMonologueLoop,
  extractFallbackToolCalls,
  extractImplicitUserQuestion,
  formatAutoStepForTool,
  isSubstantiveTaskPrompt,
  looksLikePassiveDeferral,
  looksLikeUnfulfilledActionAnnouncement,
  normalizeToolCalls,
  sanitizeHistoryAssistantText,
  shouldInjectResumeCheckpoint,
  StreamSanitizer,
  stripMetaSelfTalk,
} from "@/lib/stream-guard";
import {
  buildSemanticContinuationNudge,
  compressConversationHistory,
  computeDraftSignature,
  isSubstantiveReplyWithPlanOnly,
  ToolLoopBreaker,
  validateDestructiveOverwrite,
  verifyResponseFilePaths,
  type ChatCompressionMessage,
} from "@/lib/bitter-guards";
import {
  listWorkspaceCheckpoints,
  recordFileCheckpointSnapshot,
  rollbackToCheckpoint,
} from "@/lib/checkpoints";
import type {
  AgentExecutionMode,
  AgentToolItem,
  CommandRequest,
  EffortLevel,
  FileProposal,
  FollowUpSuggestionsItem,
  ImagePreviewItem,
  PlanApprovalItem,
  PlanChecklistItem,
  PlanStep,
  ResearchSourcesItem,
  SkillsUsedItem,
  SkillUsedEntry,
  SubagentGroupItem,
  UserQuestionItem,
  UserQuestionSpec,
  VisualDiffItem,
} from "@/lib/types";

const attachmentSchema = z.object({
  name: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().max(120).default("application/octet-stream"),
  size: z.number().nonnegative().max(30_000_000).default(0),
  kind: z.enum(["image", "file"]),
  dataUrl: z.string().max(35_000_000).optional(),
  textContent: z.string().max(150_000).optional(),
});

const chatSchema = z
  .object({
    conversationId: z.string().uuid().optional(),
    workspaceId: z.string().uuid().optional(),
    message: z.string().trim().max(32000).default(""),
    attachments: z.array(attachmentSchema).max(6).optional(),
    modelPreset: z.string().trim().min(1).max(120).optional(),
    executionMode: z.enum(["auto", "plan"]).optional().default("auto"),
    effort: z.enum(["low", "medium", "high", "max"]).optional(),
    localContext: z
      .object({
        enabled: z.boolean(),
        cwd: z.string().max(400).optional(),
      })
      .optional(),
  })
  .refine(
    (data) => data.message.length > 0 || (data.attachments?.length ?? 0) > 0,
    { message: "Message or attachment is required" }
  );

const UPDATE_PLAN_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "update_plan",
    description:
      "Show and update a live step-by-step progress checklist for the user whenever fixing bugs, refactoring, or building a project/feature. Call this right after thinking with 3-7 concise steps (first step 'in_progress', rest 'pending'), update each step to 'done' as you progress, and mark all steps 'done' before finishing.",
    parameters: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          description: "Ordered list of task steps",
          items: {
            type: "object",
            properties: {
              title: {
                type: "string",
                description: "Short imperative step title (2-8 words)",
              },
              status: {
                type: "string",
                enum: ["pending", "in_progress", "done", "failed"],
              },
            },
            required: ["title", "status"],
          },
        },
      },
      required: ["steps"],
    },
  },
};

const WEB_SEARCH_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "web_search",
    description:
      "Search the live internet using Bitter's Vane multi-source metasearch (Web, Social/Reddit/Bluesky/YouTube/TikTok/Instagram/X/Facebook/LinkedIn, Academic/arXiv/OpenAlex, Discussions/HN/StackOverflow/Reddit, Code/GitHub, News, optional SearXNG) and return ranked titles, URLs, and snippets.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Search query (e.g. 'Next.js 15 app router docs', 'latest gold price IDR')",
        },
        source: {
          type: "string",
          enum: ["all", "web", "social", "academic", "discussions", "code", "news"],
          description:
            "Optional Vane focus source (default 'all'; use 'social' for Reddit, Bluesky, YouTube, TikTok, Instagram, X, Facebook, LinkedIn)",
        },
        max_results: {
          type: "number",
          description: "Number of search results to return (1-12, default 8)",
        },
      },
      required: ["query"],
    },
  },
};

const SCRAPE_URL_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "scrape_url",
    description:
      "Fetch and scrape any public webpage or API endpoint (http/https) on the internet into clean Markdown, structured JSON (Schema.org JSON-LD, OpenGraph, Markdown tables, headings), extracted links, or raw text/JSON. Automatically handles JavaScript-rendered websites and already-open Brave/Chrome browser tabs.",
    parameters: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Full URL to scrape (e.g. 'https://example.com' or 'https://docs.github.com/...')",
        },
        mode: {
          type: "string",
          enum: ["markdown", "structured", "links", "raw"],
          description:
            "Output format: 'markdown' (clean readable content + metadata header, default), 'structured' (JSON-LD, product prices/ratings, Markdown tables, headings, metadata), 'links' (list page hyperlinks), or 'raw' (raw text/JSON)",
        },
      },
      required: ["url"],
    },
  },
};

const REVERSE_IMAGE_SEARCH_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "reverse_image_search",
    description:
      "Search the public web for the origin, related news articles, products, locations, or exact/cropped copies of an image using official Google Lens (SerpAPI) and/or TinEye APIs. Automatically uses an attached image from the user's message if neither image_url nor local_path is passed.",
    parameters: {
      type: "object",
      properties: {
        image_url: {
          type: "string",
          description: "Public http(s):// URL of the image to look up (supported by both Google Lens and TinEye).",
        },
        local_path: {
          type: "string",
          description: "Optional local image file path in the active workspace (supported directly by TinEye API).",
        },
        max_results: {
          type: "number",
          description: "Maximum matches to return (1-20, default 10).",
        },
      },
    },
  },
};

const CONVERT_PDF_TO_PPTX_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "convert_pdf_to_editable_pptx",
    description:
      "Convert any local PDF (including scanned / NotebookLM / Canva visual slide decks) into a visually-faithful, 100% text-editable PowerPoint (.pptx). Preserves all original photos, illustrations, diagrams, and colors via OpenCV inpainting while placing native editable TextBoxes at exact coordinates.",
    parameters: {
      type: "object",
      properties: {
        input_pdf: {
          type: "string",
          description: "Path to the input PDF (e.g. the `saved_path` from `<attached_file>` or a local PDF path).",
        },
        output_pptx: {
          type: "string",
          description: "Output `.pptx` path inside the active workspace (e.g. 'Paparan_Editable.pptx').",
        },
        max_pages: {
          type: "number",
          description: "Optional max pages to convert (1-60, default 30).",
        },
        clean_watermark: {
          type: "boolean",
          description: "Erase tiny bottom-right slide generator watermarks (default true).",
        },
      },
      required: ["input_pdf", "output_pptx"],
    },
  },
};

const INSPECT_VIDEO_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "inspect_video",
    description:
      "Watch and analyze any local video file (.mp4, .mov, .webm, .mkv, .avi) by sampling evenly spaced timestamped keyframes via OpenCV and inspecting them with multimodal Vision (great for UI bug screen recordings, animations, and demos).",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Path to the local video file (relative to workspace or absolute).",
        },
        question: {
          type: "string",
          description: "What to look for or analyze across the video frames.",
        },
        max_frames: {
          type: "number",
          description: "Number of evenly spaced keyframes to sample (2-10, default 6).",
        },
      },
      required: ["path"],
    },
  },
};

const PREVIEW_WEB_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "preview_web",
    description:
      "Render any local HTML file or live localhost/URL in a warm headless browser across desktop (1440x900) and mobile (390x844), capture compressed screenshots, detect horizontal overflow/broken images/fonts/JS errors, AND optionally execute interactive steps (click/press/type/wait) to verify DOM/canvas state changes. ALWAYS pass `interactions` when testing games, forms, filters, or interactive apps so dead controls are caught immediately.",
    parameters: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Local HTML file path (e.g. 'index.html') or URL (e.g. 'http://127.0.0.1:3456').",
        },
        full_page: {
          type: "boolean",
          description: "Capture full scrollable page height (default false for above-the-fold hero).",
        },
        desktop_only: {
          type: "boolean",
          description: "Render desktop 1440x900 only instead of both desktop and mobile (default false).",
        },
        wait_ms: {
          type: "number",
          description: "Wait time in ms after navigation for fonts/animations to settle (200-4000, default 650).",
        },
        interactions: {
          type: "array",
          description:
            "Optional interactive verification steps run after initial render (max 12) to prove buttons, keyboard controls, forms, or canvas game loops actually respond and change DOM/canvas state.",
          items: {
            type: "object",
            properties: {
              action: {
                type: "string",
                enum: ["click", "press", "type", "wait"],
                description: "Interaction type.",
              },
              selector: {
                type: "string",
                description: "CSS selector for 'click' or 'type' (e.g. '#startBtn', 'button.filter').",
              },
              key: {
                type: "string",
                description: "Keyboard key for 'press' (e.g. 'ArrowRight', 'ArrowDown', 'Space', 'Enter').",
              },
              text: {
                type: "string",
                description: "Text to type for 'type'.",
              },
              wait_ms: {
                type: "number",
                description: "Delay in ms after this step (50-3000).",
              },
            },
            required: ["action"],
          },
        },
      },
      required: ["target"],
    },
  },
};

const GENERATE_IMAGE_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "generate_image",
    description:
      "Generate or source a real high-resolution visual image (hero scene, product photography, architectural/editorial visual) and save it into the workspace so landing pages and UI have real imagery instead of empty SVG wireframes. You can batch multiple `generate_image` calls with distinct `save_path` values in a single turn — they run in parallel! ALWAYS prefer batched `generate_image` over writing manual PowerShell image-download scripts.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "Concise English visual description of the subject, lighting, and composition (no text overlays).",
        },
        save_path: {
          type: "string",
          description: "Optional destination path relative to workspace (e.g. 'assets/hero.jpg').",
        },
        aspect_ratio: {
          type: "string",
          enum: ["16:9", "4:3", "1:1", "3:4", "9:16"],
          description: "Target framing aspect ratio (default '16:9').",
        },
        style: {
          type: "string",
          enum: ["editorial", "monochrome", "minimal", "photorealistic", "illustration"],
          description: "Optional visual art-direction style.",
        },
        embed_data_url: {
          type: "boolean",
          description: "When true, also return a compact base64 dataUrl (if <=450KB) for single-file HTML embedding.",
        },
      },
      required: ["prompt"],
    },
  },
};

const MANAGE_DEV_SERVER_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "manage_dev_server",
    description:
      "Start, inspect logs, list, or cleanly stop a non-blocking background dev server (e.g. `npm run dev -- -p 3456`, `npx vite --port 5173`, `python -m http.server 4173`) so you can verify live localhost web apps via `preview_web(target='http://127.0.0.1:...')` without hanging `run_command`. NEVER use port 3000 (reserved by Bitter AI's desktop server).",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["start", "status", "logs", "list", "stop"],
          description: "Lifecycle action on a managed background dev server.",
        },
        command: {
          type: "string",
          description: "Command to launch (required for action='start', e.g. 'npm run dev -- -p 3456').",
        },
        port: {
          type: "number",
          description: "Expected free localhost port to probe until ready (NEVER 3000; use e.g. 3456, 4173, 5173, or 8080).",
        },
        ready_url: {
          type: "string",
          description: "Optional localhost URL to probe until HTTP response arrives.",
        },
        wait_ms: {
          type: "number",
          description: "Max ms to wait for server startup before returning (1500-30000, default 14000).",
        },
        server_id: {
          type: "string",
          description: "Server ID returned by action='start' (required for logs/status/stop).",
        },
        tail_lines: {
          type: "number",
          description: "Number of recent log lines to return for action='logs' (default 50).",
        },
      },
      required: ["action"],
    },
  },
};

const ASK_USER_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "ask_user",
    description:
      "Display an interactive multiple-choice question card ONLY when a complex request is genuinely ambiguous and cannot proceed without a user design/architecture choice. NEVER call ask_user for simple direct commands (git clone, npm install, build, run, read/edit a specific file) or optional add-ons ('mau sekalian npm install?') — execute the exact command immediately instead. Put the recommended choice first with '(Recommended)'. Do NOT add an 'Other' option.",
    parameters: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          description: "1 to 4 concise questions to present to the user",
          items: {
            type: "object",
            properties: {
              question: { type: "string", description: "Clear question text in the user's language" },
              options: {
                type: "array",
                description: "2 to 5 clickable answer options (unnumbered, no 'Other' option)",
                items: { type: "string" },
              },
              is_multi_select: {
                type: "boolean",
                description: "Set true if the user can select multiple options",
              },
            },
            required: ["question", "options"],
          },
        },
      },
      required: ["questions"],
    },
  },
};

const READ_SKILL_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "read_skill",
    description:
      "Read the full SKILL.md instructions for an installed skill listed in <available_skills> when that skill is relevant to the user's request.",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Exact skill slug or name from <available_skills>",
        },
      },
      required: ["name"],
    },
  },
};

const SPAWN_SUBAGENTS_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "spawn_subagents",
    description:
      "Delegate 1 to 4 independent subtasks to isolated parallel specialist sub-agents (planner, verifier, reviewer, coder, researcher). Each sub-agent runs in its own clean context window and returns a concise factual report; verifier and reviewer can safely run run_verification without write permissions.",
    parameters: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          description: "List of 1 to 4 independent subtasks to execute in parallel",
          items: {
            type: "object",
            properties: {
              role: {
                type: "string",
                description: "Short role title (e.g. 'Plan Architect', 'Build Verifier', 'Security Reviewer', 'Frontend Coder', 'API Researcher')",
              },
              preset: {
                type: "string",
                enum: ["planner", "verifier", "reviewer", "coder", "researcher"],
                description: "Optional specialist preset defining read/verify/write tool scope",
              },
              prompt: {
                type: "string",
                description: "Clear, self-contained instruction for this sub-agent",
              },
              allow_write: {
                type: "boolean",
                description: "Set true only if a coder sub-agent needs to edit files (ignored in Plan Mode and read-only presets)",
              },
            },
            required: ["role", "prompt"],
          },
        },
      },
      required: ["tasks"],
    },
  },
};

const SAVE_MEMORY_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "save_memory",
    description:
      "Save a concise, durable lesson, user preference, coding convention, or project fact to persistent Auto-Memory so Bitter AI remembers it across future sessions.",
    parameters: {
      type: "object",
      properties: {
        note: {
          type: "string",
          description: "Concise factual note to remember (1-2 sentences)",
        },
        scope: {
          type: "string",
          enum: ["workspace", "global"],
          description: "'workspace' for project-specific conventions (default), 'global' for user-wide preferences",
        },
      },
      required: ["note"],
    },
  },
};

const MANAGE_MEMORY_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "manage_memory",
    description:
      "Curate Bitter Memory bounded persistent store (MEMORY.md up to 3000 chars for verified facts/conventions; USER.md up to 2000 chars for user preferences). Supports add, replace (by old_text), or remove.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["add", "replace", "remove"] },
        target: { type: "string", enum: ["memory", "user"] },
        content: { type: "string", description: "New memory entry text (for add/replace)" },
        old_text: { type: "string", description: "Existing substring to match (for replace/remove)" },
      },
      required: ["action", "target"],
    },
  },
};

const LEARN_SKILL_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "learn_skill",
    description:
      "Distill a verified multi-step workflow or debugging fix into a reusable SKILL.md procedure under ~/.bitter-ai/skills so future turns can apply it automatically.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Short kebab-case or readable skill title" },
        description: { type: "string", description: "When to trigger this skill (1-2 sentences)" },
        triggers: { type: "array", items: { type: "string" }, description: "Trigger keywords" },
        procedure: { type: "array", items: { type: "string" }, description: "Ordered procedural steps" },
        pitfalls: { type: "array", items: { type: "string" }, description: "Known pitfalls to avoid" },
        verification: { type: "string", description: "How to verify success" },
      },
      required: ["name", "description", "procedure"],
    },
  },
};

const SESSION_SEARCH_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "session_search",
    description:
      "Search past conversations and decisions for keyword matches or earlier debugging context across sessions.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords or phrase to recall from previous chats" },
        limit: { type: "number", description: "Maximum matching snippets (1-12)" },
      },
      required: ["query"],
    },
  },
};

const LSP_DIAGNOSTICS_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "lsp_diagnostics",
    description:
      "Inspect compiler, syntax, and type errors (TypeScript, JSON, Python, Rust, Go) for a specific file or workspace.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path to diagnose" },
      },
      required: ["path"],
    },
  },
};

const DEEP_RESEARCH_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "deep_research",
    description:
      "Run Bitter Vane + Deep Research: classifies focus sources (Web, Social, Academic, Discussions, Code, News), runs multi-angle parallel metasearch with optional recursive Round-2 follow-up queries, authority-ranks diverse domains, extracts relevance-filtered excerpts & public social metadata (Reddit/Bluesky/oEmbed + optional local workspace docs), renders citation cards (.md/PDF + follow-ups), and returns a numbered [1..N] evidence pack.",
    parameters: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          description: "The research topic or question to investigate deeply",
        },
        mode: {
          type: "string",
          enum: ["speed", "balanced", "quality"],
          description: "Vane optimization mode: speed (fast 2 queries), balanced (default 3 queries), quality (deep recursive 2-round)",
        },
        sources: {
          type: "array",
          items: {
            type: "string",
            enum: ["web", "social", "academic", "discussions", "code", "news"],
          },
          description: "Optional Vane focus sources (e.g. ['web', 'social', 'news'])",
        },
        angles: {
          type: "array",
          items: { type: "string" },
          description: "Optional 2-5 specific search sub-queries / research angles",
        },
        max_sources: {
          type: "number",
          description: "Maximum unique sources to gather (4-12, default 10)",
        },
        depth: {
          type: "number",
          enum: [1, 2],
          description: "1 = fast single parallel pass, 2 = recursive Round-2 deep follow-up",
        },
        include_local: {
          type: "boolean",
          description: "Set true to combine local workspace docs with live web sources (hybrid research)",
        },
      },
      required: ["topic"],
    },
  },
};

const SCHEDULE_AUTOMATION_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "schedule_automation",
    description:
      "Create a recurring scheduled background automation routine in Bitter AI (visible in the Automations sidebar) whenever the user asks to schedule or run a recurring task (e.g. daily AI news brief, periodic git/workspace check).",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Short routine title (e.g. 'Daily AI News Brief')",
        },
        prompt: {
          type: "string",
          description: "The instruction Bitter AI will execute on each scheduled run",
        },
        interval_minutes: {
          type: "number",
          description: "Recurrence interval in minutes (5 to 10080, e.g. 60 for hourly, 1440 for daily)",
        },
      },
      required: ["name", "prompt", "interval_minutes"],
    },
  },
};

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function sanitizeToolParameters(raw: unknown): OpenAI.FunctionParameters {
  const cleanNode = (node: unknown, depth = 0): unknown => {
    if (depth > 6 || !node || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map((v) => cleanNode(v, depth + 1));
    const rec = node as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      // Strip JSON Schema meta-keywords that strict OpenAI-compat providers (OVH, Mistral, etc.) reject with 400
      if (
        k === "$schema" ||
        k === "$id" ||
        k === "$defs" ||
        k === "definitions" ||
        k === "additionalProperties" ||
        k === "examples" ||
        k === "title"
      ) {
        continue;
      }
      out[k] = cleanNode(v, depth + 1);
    }
    return out;
  };

  if (!raw || typeof raw !== "object") {
    return { type: "object", properties: {} };
  }
  const cleaned = cleanNode(raw, 0) as Record<string, unknown>;
  if (cleaned.type !== "object") cleaned.type = "object";
  if (!cleaned.properties || typeof cleaned.properties !== "object") {
    cleaned.properties = {};
  }
  return cleaned as OpenAI.FunctionParameters;
}

function buildAgentTools(
  isLocalMode: boolean,
  localCwd: string,
  hasSkills: boolean,
  mcpBindings: ActiveMcpToolBinding[],
  executionMode: AgentExecutionMode,
  autoMemoryEnabled: boolean
): OpenAI.Chat.Completions.ChatCompletionTool[] {
  const isPlanMode = executionMode === "plan";
  const mcpToolDefs: OpenAI.Chat.Completions.ChatCompletionTool[] = mcpBindings.map(
    (b) => ({
      type: "function",
      function: {
        name: b.functionName,
        description: `[MCP: ${b.server.name}] ${b.tool.description}`.slice(0, 500),
        parameters: sanitizeToolParameters(b.tool.inputSchema),
      },
    })
  );

  const filterForMode = (tools: OpenAI.Chat.Completions.ChatCompletionTool[]) =>
    isPlanMode
      ? tools.filter(
          (t) =>
            t.type === "function" &&
            t.function.name !== "write_file" &&
            t.function.name !== "edit_file" &&
            t.function.name !== "run_command" &&
            t.function.name !== "git_action" &&
            t.function.name !== "run_verification" &&
            t.function.name !== "rollback_checkpoint" &&
            t.function.name !== "control_app"
        )
      : tools;

  if (isLocalMode) {
    return filterForMode([
      UPDATE_PLAN_TOOL,
      ASK_USER_TOOL,
      SPAWN_SUBAGENTS_TOOL,
      DEEP_RESEARCH_TOOL,
      SCHEDULE_AUTOMATION_TOOL,
      WEB_SEARCH_TOOL,
      SCRAPE_URL_TOOL,
      REVERSE_IMAGE_SEARCH_TOOL,
      CONVERT_PDF_TO_PPTX_TOOL,
      INSPECT_VIDEO_TOOL,
      PREVIEW_WEB_TOOL,
      GENERATE_IMAGE_TOOL,
      MANAGE_DEV_SERVER_TOOL,
      SESSION_SEARCH_TOOL,
      LSP_DIAGNOSTICS_TOOL,
      ...(autoMemoryEnabled
        ? [SAVE_MEMORY_TOOL, MANAGE_MEMORY_TOOL, LEARN_SKILL_TOOL]
        : []),
      {
        type: "function",
        function: {
          name: "capture_screenshot",
          description:
            "Capture a live screenshot of either a specific application window (e.g. 'brave', 'chrome', 'discord', 'code', 'spotify') OR the full Windows desktop screen, display the captured photo directly inside the chat UI, and visually analyze what is visible.",
          parameters: {
            type: "object",
            properties: {
              app: {
                type: "string",
                description:
                  "Optional application or window name to capture specifically (e.g. 'brave', 'chrome', 'discord', 'code', 'youtube'). Omit to capture the full desktop.",
              },
              question: {
                type: "string",
                description:
                  "What to inspect or extract from the captured screenshot (optional)",
              },
            },
          },
        },
      },
      {
        type: "function",
        function: {
          name: "get_screen_activity",
          description:
            "Inspect the user's current foreground app, window title, open desktop windows, and recent background monitor activity timeline.",
          parameters: {
            type: "object",
            properties: {},
          },
        },
      },
      ...(hasSkills ? [READ_SKILL_TOOL] : []),
      {
        type: "function",
        function: {
          name: "inspect_image",
          description: `Visually inspect, read text (OCR), and analyze an image file on the user's local computer (png, jpg, jpeg, webp, gif, bmp) relative to ${localCwd} or via absolute Windows path.`,
          parameters: {
            type: "object",
            properties: {
              path: {
                type: "string",
                description: "Local image file path (e.g. 'Bitter Logo.png' or 'C:\\Users\\Administrator\\Desktop\\screenshot.png')",
              },
              question: {
                type: "string",
                description: "Specific question or analysis instruction about the image",
              },
            },
            required: ["path"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "list_files",
          description: `List files and folders on the user's local Windows computer. Defaults to current directory (${localCwd}). Pass a path like 'C:\\Users\\Administrator\\Downloads', 'Desktop', or 'Documents' to browse any local folder.`,
          parameters: {
            type: "object",
            properties: {
              path: {
                type: "string",
                description:
                  "Optional local folder path (e.g. 'Downloads', 'Desktop', 'C:\\Users\\Administrator\\Downloads', or '.')",
              },
            },
          },
        },
      },
      {
        type: "function",
        function: {
          name: "read_file",
          description: `Read the contents of a file on the user's local Windows computer with 1-based line numbers (relative to ${localCwd} or absolute Windows path).`,
          parameters: {
            type: "object",
            properties: {
              path: {
                type: "string",
                description: "Local file path (relative or absolute Windows path)",
              },
              start_line: {
                type: "number",
                description: "Optional 1-based start line",
              },
              end_line: {
                type: "number",
                description: "Optional 1-based end line",
              },
            },
            required: ["path"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "search_code",
          description: `Fast ripgrep-style search across all code files in ${localCwd} (skips node_modules/.git/.next/target). Returns exact file:line matches across TypeScript, JS, Python, Rust, Go, Luau, HTML, CSS, SQL, etc.`,
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: "Text or regex pattern to search for" },
              path: { type: "string", description: "Optional subfolder or file path to narrow search" },
              extension: { type: "string", description: "Optional file extension filter (e.g. 'ts', 'tsx', 'py', 'rs', 'luau')" },
              regex: { type: "boolean", description: "Set true to treat query as a regular expression" },
            },
            required: ["query"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "find_symbol",
          description:
            "Find where a function, class, interface, type, struct, or variable is defined AND list all callers/references across the workspace (TS/JS, Python, Rust, Go, Java, C#, Luau).",
          parameters: {
            type: "object",
            properties: {
              symbol: { type: "string", description: "Exact symbol name (e.g. 'resolveModelChain', 'PurchaseItem')" },
              path: { type: "string", description: "Optional subfolder path" },
            },
            required: ["symbol"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "get_dependency_graph",
          description:
            "Generate an import/export dependency graph across workspace files showing top hub modules, what a file imports, who imports it, and circular dependencies.",
          parameters: {
            type: "object",
            properties: {
              focus_file: { type: "string", description: "Optional relative file path to inspect its direct imports & reverse importers" },
            },
          },
        },
      },
      {
        type: "function",
        function: {
          name: "git_inspect",
          description:
            "Inspect native Git repository state: status, unstaged diff, staged diff, recent commit log, or line-level git blame.",
          parameters: {
            type: "object",
            properties: {
              mode: { type: "string", enum: ["status", "diff", "staged", "log", "blame"] },
              target: { type: "string", description: "Optional file path (required for blame)" },
            },
            required: ["mode"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "git_action",
          description:
            "Perform native Git workflow actions: stage files, unstage files, create a commit, or create a new branch.",
          parameters: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["stage", "unstage", "commit", "branch"] },
              files: { type: "array", items: { type: "string" }, description: "Optional list of file paths for stage/unstage" },
              message: { type: "string", description: "Commit message (required for commit)" },
              branch_name: { type: "string", description: "New branch name (required for branch)" },
            },
            required: ["action"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "edit_file",
          description:
            "Perform surgical exact search-and-replace edits inside an existing local file (single target+replacement OR atomic multi-hunk `edits` array in ONE call). Much faster & safer than write_file. Read the relevant lines first with read_file(path, start_line, end_line).",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string", description: "Local file path" },
              target: { type: "string", description: "Exact existing text block to replace (for single edit)" },
              replacement: { type: "string", description: "Exact replacement text block (for single edit)" },
              replace_all: { type: "boolean", description: "Replace all occurrences if true (default false)" },
              edits: {
                type: "array",
                description: "Atomic batch of multiple { target, replacement, replace_all? } edits applied in one call.",
                items: {
                  type: "object",
                  properties: {
                    target: { type: "string" },
                    replacement: { type: "string" },
                    replace_all: { type: "boolean" },
                  },
                  required: ["target", "replacement"],
                },
              },
            },
            required: ["path"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "run_verification",
          description:
            "Auto-detect this project's package manager/language (npm/pnpm/yarn/bun, cargo, pytest, go) and run typecheck, lint, tests, or build in one call for autonomous self-correction.",
          parameters: {
            type: "object",
            properties: {
              kind: {
                type: "string",
                enum: ["auto", "typecheck", "lint", "test", "build"],
                description: "Verification kind (default 'auto')",
              },
            },
          },
        },
      },
      {
        type: "function",
        function: {
          name: "list_checkpoints",
          description:
            "List local file checkpoints saved automatically by Bitter AI before edits in this workspace (works even without Git).",
          parameters: {
            type: "object",
            properties: {},
          },
        },
      },
      {
        type: "function",
        function: {
          name: "rollback_checkpoint",
          description:
            "Rollback workspace files edited during this session using Bitter AI's local checkpoints (works even when the folder is not a Git repository).",
          parameters: {
            type: "object",
            properties: {
              checkpoint_id: {
                type: "string",
                description: "Optional checkpoint ID from list_checkpoints; defaults to the latest checkpoint.",
              },
            },
          },
        },
      },
      {
        type: "function",
        function: {
          name: "inspect_app_ui",
          description:
            "Inspect interactive UI elements (buttons, links, inputs, textareas, tabs, options, tooltips) of ANY open Windows application (e.g. 'brave', 'chrome', 'youtube', 'spotify', 'discord', 'code', 'notepad') purely in the background without stealing focus. When Brave/Chrome CDP is active, reads the live browser DOM in <50ms!",
          parameters: {
            type: "object",
            properties: {
              app: {
                type: "string",
                description: "Target application process name or window title substring (e.g. 'brave', 'youtube', 'spotify', 'discord')",
              },
              search: {
                type: "string",
                description: "Optional case-insensitive filter (e.g. 'play', 'pause', 'search', 'tambahkan', 'pertanyaan', 'send')",
              },
              tab_match: {
                type: "string",
                description: "Optional browser tab URL/title filter when CDP is active (e.g. 'forms', 'youtube', 'docs.google')",
              },
            },
            required: ["app"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "control_app",
          description:
            "Control ANY open Windows desktop application or browser tab in the background (Brave, Chrome, Google Forms, YouTube, Spotify, Discord, VS Code, Notepad, etc.). When browser CDP is active, executes navigate_url, search_youtube, media, click_element, type_text, press_key, scroll, batch (up to 30 DOM steps in 1 call!), and eval_js 100% silently in the background in ~20-150ms. NEVER install playwright or write scripts to Downloads — use 'batch' or 'eval_js' directly!",
          parameters: {
            type: "object",
            properties: {
              app: {
                type: "string",
                description: "Target app name or window title substring (e.g. 'brave', 'chrome', 'youtube', 'spotify', 'discord', 'notepad')",
              },
              action: {
                type: "string",
                enum: [
                  "list_apps",
                  "list_tabs",
                  "enable_browser_cdp",
                  "search_youtube",
                  "navigate_url",
                  "media",
                  "click_element",
                  "click_xy",
                  "mouse_position",
                  "mouse_move",
                  "mouse_click",
                  "mouse_drag",
                  "mouse_sequence",
                  "type_text",
                  "press_key",
                  "scroll",
                  "window",
                  "launch",
                  "batch",
                  "eval_js",
                  "whatsapp_send",
                  "google_forms_build",
                  "check_page_health",
                  "extract_page",
                ],
                description:
                  "Full Computer Use & App Control (active automatically on local Windows desktop): 'mouse_position' (inspect cursor & virtual/primary screen bounds + active window), 'mouse_move' (smooth cubic-eased move/hover), 'mouse_click' (smooth move + left/right/double/triple/middle click), 'mouse_drag' (smooth drag-and-drop), 'mouse_sequence' (Bitter Device atomic sequence of up to 12 mouse steps), 'scroll' (4-way up/down/left/right); plus 'extract_page', 'whatsapp_send', 'google_forms_build', 'batch', 'eval_js', 'search_youtube', 'navigate_url', 'list_tabs', 'enable_browser_cdp', 'list_apps', 'launch', 'media', 'click_element', 'click_xy', 'type_text', 'press_key', 'window'.",
              },
              screen: {
                type: "boolean",
                description:
                  "Set true to target the full Windows virtual screen coordinates instead of a specific app window (for mouse_move, mouse_click, mouse_drag, mouse_sequence, scroll).",
              },
              contact: {
                type: "string",
                description: "Contact name to search and message on WhatsApp Web (for action='whatsapp_send')",
              },
              messages: {
                type: "array",
                items: { type: "string" },
                description:
                  "Optional list of up to 15 messages to send sequentially in a SINGLE verified whatsapp_send call (e.g. ['Test_1', 'Test_2', 'Test_3']).",
              },
              extract_mode: {
                type: "string",
                enum: ["auto", "article", "tables", "items", "forms", "links"],
                description:
                  "Extraction mode for action='extract_page' (default 'auto' extracts metadata, tables, repeating cards/prices, forms, and clean main text).",
              },
              form_title: {
                type: "string",
                description: "Google Form title (for action='google_forms_build')",
              },
              form_description: {
                type: "string",
                description: "Google Form description (for action='google_forms_build')",
              },
              questions: {
                type: "array",
                description: "List of up to 15 Google Form questions (for action='google_forms_build')",
                items: {
                  type: "object",
                  properties: {
                    question: { type: "string" },
                    options: { type: "array", items: { type: "string" } },
                  },
                  required: ["question"],
                },
              },
              search: {
                type: "string",
                description: "Optional app filter when action='list_apps'",
              },
              url: {
                type: "string",
                description: "Full URL to navigate to (for action='navigate_url', e.g. 'https://youtube.com/results?search_query=Tarot+Feast')",
              },
              open_new_tab: {
                type: "boolean",
                description: "For action='navigate_url': set true when the user asks to open a NEW tab (keeps existing tabs intact)",
              },
              query: {
                type: "string",
                description: "Search query for action='search_youtube' (e.g. 'Tarot Feast')",
              },
              autoplay: {
                type: "boolean",
                description: "For action='search_youtube': set true to automatically open and play the #1 search result video",
              },
              tab_match: {
                type: "string",
                description: "Optional tab URL/title filter when controlling Brave/Chrome via CDP (e.g. 'youtube', 'forms')",
              },
              media_action: {
                type: "string",
                enum: ["play", "pause", "play_pause", "next", "previous", "mute", "volume_up", "volume_down"],
                description: "Required when action='media'",
              },
              element_name: {
                type: "string",
                description: "UI element label/text/aria-label/tooltip to click or type into (e.g. 'Tambahkan pertanyaan', 'Judul formulir', 'Play (k)')",
              },
              selector: {
                type: "string",
                description: "Optional CSS selector for precise CDP browser targeting (used by click_element / type_text)",
              },
              clear_first: {
                type: "boolean",
                description: "For action='type_text': select-all and clear existing text before typing (default true when element_name/selector is given)",
              },
              x: { type: "number", description: "Pixel X inside target window or virtual screen (for mouse_move, mouse_click, click_xy, scroll)" },
              y: { type: "number", description: "Pixel Y inside target window or virtual screen (for mouse_move, mouse_click, click_xy, scroll)" },
              x_pct: { type: "number", description: "Percentage X 0-100 inside target window or screen (for mouse_move, mouse_click, click_xy, scroll)" },
              y_pct: { type: "number", description: "Percentage Y 0-100 inside target window or screen (for mouse_move, mouse_click, click_xy, scroll)" },
              from_x: { type: "number", description: "Drag start pixel X (for mouse_drag)" },
              from_y: { type: "number", description: "Drag start pixel Y (for mouse_drag)" },
              from_x_pct: { type: "number", description: "Drag start percentage X 0-100 (for mouse_drag)" },
              from_y_pct: { type: "number", description: "Drag start percentage Y 0-100 (for mouse_drag)" },
              to_x: { type: "number", description: "Drag destination pixel X (for mouse_drag)" },
              to_y: { type: "number", description: "Drag destination pixel Y (for mouse_drag)" },
              to_x_pct: { type: "number", description: "Drag destination percentage X 0-100 (for mouse_drag)" },
              to_y_pct: { type: "number", description: "Drag destination percentage Y 0-100 (for mouse_drag)" },
              duration_ms: { type: "number", description: "Smooth cubic ease duration in ms (80-1500) for mouse_move/mouse_click/mouse_drag" },
              button: { type: "string", enum: ["left", "right", "double", "triple", "middle"] },
              text: { type: "string", description: "Text to type (for action='type_text')" },
              press_enter: { type: "boolean", description: "Press Enter after typing text" },
              keys: { type: "string", description: "Key or hotkey combo (e.g. 'Enter', 'Tab', 'k', 'space', 'ctrl+a', 'ctrl+t')" },
              direction: { type: "string", enum: ["up", "down", "left", "right"] },
              amount: { type: "number", description: "Scroll ticks 1-12" },
              mouse_steps: {
                type: "array",
                description: "For action='mouse_sequence': ordered list of 1-12 atomic smooth Win32 mouse/keyboard steps ('move', 'click', 'drag', 'scroll', 'wait', 'type', 'press_key') for Bitter Device multi-step workflows.",
                items: {
                  type: "object",
                  properties: {
                    action: { type: "string", enum: ["move", "click", "drag", "scroll", "wait", "type", "press_key"] },
                    x: { type: "number" },
                    y: { type: "number" },
                    x_pct: { type: "number" },
                    y_pct: { type: "number" },
                    from_x: { type: "number" },
                    from_y: { type: "number" },
                    from_x_pct: { type: "number" },
                    from_y_pct: { type: "number" },
                    to_x: { type: "number" },
                    to_y: { type: "number" },
                    to_x_pct: { type: "number" },
                    to_y_pct: { type: "number" },
                    button: { type: "string", enum: ["left", "right", "double", "triple", "middle"] },
                    direction: { type: "string", enum: ["up", "down", "left", "right"] },
                    scroll_amount: { type: "number" },
                    duration_ms: { type: "number" },
                    wait_ms: { type: "number" },
                    screen: { type: "boolean" },
                    label: { type: "string" },
                    text: { type: "string" },
                    clear_first: { type: "boolean" },
                    press_enter: { type: "boolean" },
                    keys: { type: "string" },
                  },
                  required: ["action"],
                },
              },
              window_action: { type: "string", enum: ["focus", "minimize", "maximize", "restore", "close"] },
              target: { type: "string", description: "App name, executable, or https:// URL (for action='launch')" },
              script: {
                type: "string",
                description: "For action='eval_js': JavaScript body to run inside the browser tab via CDP (wrapped in async IIFE, use 'return ...' to get JSON results back).",
              },
              steps: {
                type: "array",
                description: "For action='batch': ordered list of 1-30 browser DOM steps to execute over a single CDP connection.",
                items: {
                  type: "object",
                  properties: {
                    action: { type: "string", enum: ["click", "type", "press_key", "scroll", "wait", "eval_js", "navigate"] },
                    element_name: { type: "string" },
                    selector: { type: "string" },
                    text: { type: "string" },
                    clear_first: { type: "boolean" },
                    press_enter: { type: "boolean" },
                    keys: { type: "string" },
                    direction: { type: "string", enum: ["up", "down"] },
                    amount: { type: "number" },
                    wait_ms: { type: "number" },
                    script: { type: "string" },
                    url: { type: "string" },
                  },
                  required: ["action"],
                },
              },
              confirmed: {
                type: "boolean",
                description: "Set true ONLY after the user explicitly confirmed a previously flagged sensitive action.",
              },
            },
            required: ["action"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "compare_screenshots",
          description:
            "Compare two UI screenshots visually (Before vs After) and render an interactive Before/After split slider & pixel-diff card directly inside chat. Can compare two local image paths OR compare the previous screenshot against a fresh live capture of target_app/desktop.",
          parameters: {
            type: "object",
            properties: {
              target_app: {
                type: "string",
                description: "Optional app window name to capture as the fresh 'After' screenshot (e.g. 'brave', 'chrome', 'code')",
              },
              before_path: {
                type: "string",
                description: "Optional local path to the 'Before' image (if omitted, uses the most recent screenshot captured in this session)",
              },
              after_path: {
                type: "string",
                description: "Optional local path to the 'After' image (if omitted, captures a fresh live screenshot)",
              },
              question: {
                type: "string",
                description: "Optional question guiding the visual comparison analysis",
              },
            },
          },
        },
      },
      {
        type: "function",
        function: {
          name: "write_file",
          description:
            "Create or edit a local file on the user's Windows computer immediately and automatically (no user confirmation needed).",
          parameters: {
            type: "object",
            properties: {
              path: {
                type: "string",
                description: "Local file path (relative or absolute Windows path)",
              },
              content: { type: "string", description: "Full new file content" },
            },
            required: ["path", "content"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "run_command",
          description: `Execute a Windows PowerShell / CLI command immediately and automatically on the user's computer in ${localCwd} and return its real stdout/stderr output (no user confirmation needed). Heavy installs/builds (npm install, npx create-*, next build, pip install, cargo build) automatically get a 180s timeout; quick commands default to 45s. Use this for 'git clone', 'npm install', 'node', 'python', 'mkdir', etc.`,
          parameters: {
            type: "object",
            properties: {
              command: {
                type: "string",
                description:
                  "Windows PowerShell / CLI command (e.g. 'git clone https://...', 'Get-ChildItem', 'npm install', 'node -v', 'git status')",
              },
              timeout_ms: {
                type: "number",
                description:
                  "Optional explicit timeout in milliseconds (5000-300000). Omit to use smart adaptive default (45s standard, 180s for install/build).",
              },
            },
            required: ["command"],
          },
        },
      },
      // Place external MCP tool schemas AFTER core file/terminal tools so core tools are never truncated
      ...mcpToolDefs,
    ]);
  }

  return filterForMode([
    UPDATE_PLAN_TOOL,
    ASK_USER_TOOL,
    SPAWN_SUBAGENTS_TOOL,
    DEEP_RESEARCH_TOOL,
    SCHEDULE_AUTOMATION_TOOL,
    WEB_SEARCH_TOOL,
    SCRAPE_URL_TOOL,
    REVERSE_IMAGE_SEARCH_TOOL,
    SESSION_SEARCH_TOOL,
    ...(autoMemoryEnabled
      ? [SAVE_MEMORY_TOOL, MANAGE_MEMORY_TOOL, LEARN_SKILL_TOOL]
      : []),
    ...(hasSkills ? [READ_SKILL_TOOL] : []),
    {
      type: "function",
      function: {
        name: "list_files",
        description: "List all file paths in the active workspace.",
        parameters: { type: "object", properties: {} },
      },
    },
    {
      type: "function",
      function: {
        name: "read_file",
        description: "Read the content of a file in the active workspace with 1-based line numbers.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Relative file path" },
            start_line: { type: "number", description: "Optional 1-based start line" },
            end_line: { type: "number", description: "Optional 1-based end line" },
          },
          required: ["path"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "write_file",
        description:
          "Create or update a file in the workspace immediately and automatically (no user confirmation needed).",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Relative file path" },
            content: { type: "string", description: "Full new file content" },
          },
          required: ["path", "content"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "run_command",
        description:
          "Run a safe workspace command immediately (ls, cat, grep, find, wc, node <file.js>) and return its real output without user confirmation.",
        parameters: {
          type: "object",
          properties: {
            command: { type: "string", description: "Command to execute" },
          },
          required: ["command"],
        },
      },
    },
    ...mcpToolDefs,
  ]);
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = chatSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid chat payload" }, { status: 400 });
  }

  const {
    message,
    attachments = [],
    modelPreset,
    effort: requestedEffort,
    localContext,
  } = parsed.data;
  // Read-only /plan mode is disabled permanently; Bitter AI always runs in full Auto execution mode.
  const isPlanMode = false;
  const isLocalMode = Boolean(localContext?.enabled);
  const canUseLocalFs = isLocalMode && isLocalDesktopRuntime();
  const localCwd = localContext?.cwd?.trim() || getDefaultLocalCwd();

  const attachmentLabels = attachments.map((a) =>
    a.kind === "image" ? `[Attached image: ${a.name}]` : `[Attached file: ${a.name}]`
  );
  const storedUserContent = [message, ...attachmentLabels].filter(Boolean).join("\n");
  const titleSeed =
    message || attachments[0]?.name || "New conversation";

  let workspaceId = parsed.data.workspaceId;
  let workspaceName = "Default";
  let conversationId = parsed.data.conversationId;

  if (conversationId) {
    const { data: conv } = await auth.db
      .from("conversations")
      .select("id, workspace_id, model_preset")
      .eq("id", conversationId)
      .eq("user_id", auth.userId)
      .maybeSingle();

    if (!conv) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }
    workspaceId = conv.workspace_id;
  }

  if (!workspaceId) {
    const { data: firstWs } = await auth.db
      .from("workspaces")
      .select("id, name")
      .eq("user_id", auth.userId)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();

    if (!firstWs) {
      return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
    }
    workspaceId = firstWs.id;
    workspaceName = firstWs.name || "Default";
  } else {
    const { data: ws } = await auth.db
      .from("workspaces")
      .select("id, name")
      .eq("id", workspaceId)
      .eq("user_id", auth.userId)
      .maybeSingle();

    if (!ws) {
      return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
    }
    workspaceName = ws.name || "Default";
  }

  let effectivePreset = modelPreset;
  if (!effectivePreset) {
    const { data: prof } = await auth.db
      .from("profiles")
      .select("default_model")
      .eq("id", auth.userId)
      .maybeSingle();
    effectivePreset = prof?.default_model || "balanced";
  }

  if (!conversationId) {
    const title = titleSeed.slice(0, 48).replace(/\s+/g, " ").trim() || "New chat";
    const { data: createdConv, error: convErr } = await auth.db
      .from("conversations")
      .insert({
        workspace_id: workspaceId,
        user_id: auth.userId,
        title,
        model_preset: effectivePreset,
      })
      .select("id")
      .single();

    if (convErr || !createdConv) {
      return NextResponse.json(
        { error: convErr?.message ?? "Failed to create conversation" },
        { status: 500 }
      );
    }
    conversationId = createdConv.id;
  } else if (modelPreset) {
    await auth.db
      .from("conversations")
      .update({
        model_preset: modelPreset,
        updated_at: new Date().toISOString(),
      })
      .eq("id", conversationId)
      .eq("user_id", auth.userId);
  }

  const isExistingConversation = Boolean(parsed.data.conversationId);
  let isRegenerateRetry = false;
  const currentTurnId = randomUUID();
  if (isExistingConversation) {
    const { data: lastMsgRow } = await auth.db
      .from("messages")
      .select("role, content")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (
      lastMsgRow?.role === "user" &&
      lastMsgRow.content === storedUserContent
    ) {
      isRegenerateRetry = true;
    } else {
      await auth.db.from("messages").insert({
        conversation_id: conversationId,
        role: "user",
        content: storedUserContent,
      });
    }
  } else {
    await auth.db.from("messages").insert({
      conversation_id: conversationId,
      role: "user",
      content: storedUserContent,
    });
  }
  if (conversationId) {
    recordLocalSessionMessage({
      conversationId,
      title: titleSeed.slice(0, 80),
      workspaceCwd: parsed.data.localContext?.enabled ? parsed.data.localContext.cwd : undefined,
      message: {
        role: "user",
        content: storedUserContent,
      },
    });
  }

  const preControlCmd = parseControlDeviceCommand(message);
  const isLikelyControlDevice =
    canUseLocalFs &&
    !isPlanMode &&
    (preControlCmd.invoked || isPureDesktopControlTurn(preControlCmd.instruction));
  if (isLikelyControlDevice) {
    warmAppAutomationWorker();
  }

  const [{ data: fileRows }, { data: historyRows }, liveCatalog, mcpBindings] =
    await Promise.all([
      auth.db
        .from("files")
        .select("path, content")
        .eq("workspace_id", workspaceId)
        .order("path", { ascending: true }),
      auth.db
        .from("messages")
        .select("role, content, tool_calls")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .limit(24),
      fetchLiveModels(),
      isLikelyControlDevice &&
      !/\b(mcp|rspy|remote[-_ ]?spy|inbound[-_ ]?spy|spy[-_ ]?namecall|spy[-_ ]?closure)\b/i.test(
        message
      )
        ? Promise.resolve([] as ActiveMcpToolBinding[])
        : loadActiveMcpToolBindings({ maxWaitMs: 1_800 }).catch(
            () => [] as ActiveMcpToolBinding[]
          ),
    ]);

  const enabledSkills = listAllSkills(isLocalMode ? localCwd : undefined).filter(
    (s) => s.enabled
  );
  const mcpBindingMap = new Map(mcpBindings.map((b) => [b.functionName, b]));

  const workspaceFiles = (fileRows ?? []) as Array<{ path: string; content: string }>;
  const fileMap = new Map(workspaceFiles.map((f) => [f.path, f.content]));
  const liveIds = liveCatalog.models.map((m) => m.id);
  const hasImageAttachments = attachments.some(
    (a) =>
      a.kind === "image" &&
      typeof a.dataUrl === "string" &&
      a.dataUrl.startsWith("data:image/")
  );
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
  const prevAssistantForDesktop = (historyRows ?? [])
    .slice(1)
    .find((r) => r.role === "assistant");
  const prevToolItems = Array.isArray(prevAssistantForDesktop?.tool_calls)
    ? (prevAssistantForDesktop.tool_calls as Array<{ id?: string; kind?: string; name?: string }>)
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
  const isExplicitControlSession = isControlDeviceAuthorized({
    message,
    history: chronologicalHistory,
  });
  // Full Auto-Initiative: on local Windows desktop, PC & app control (`control_app`, `inspect_app_ui`,
  // and CLI `run_command`) are unlocked automatically without requiring the user to type `/control-device`.
  // Dangerous OS security dialogs (UAC/regedit/diskpart) and kill-switch remain hard-blocked automatically.
  const controlDeviceAuthorized = canUseLocalFs && !isPlanMode;

  const isDesktopControlTurn =
    controlDeviceAuthorized &&
    !hasImageAttachments &&
    (controlCmd.invoked ||
      isPureDesktopControlTurn(
        controlCmd.instruction,
        recentUserContextText,
        attachments.length > 0,
        { previousTurnUsedDesktopTools }
      ));
  const isActiveDesktopContext = isDesktopControlTurn || isExplicitControlSession;

  const isVaneSearchTurn =
    !isDesktopControlTurn &&
    !controlCmd.invoked &&
    !isPlanMode &&
    !hasImageAttachments &&
    isVaneSearchPrompt(message, attachments.length > 0);

  const autoDeepResearch =
    !isDesktopControlTurn &&
    !controlCmd.invoked &&
    !isPlanMode &&
    !hasImageAttachments &&
    (isVaneSearchTurn || isDeepResearchPrompt(message, attachments.length > 0));

  const isDeepCoding = isDeepCodingTurn(message, canUseLocalFs, isDesktopControlTurn);

  // Auto-learn durable user preferences, corrections & contact aliases automatically
  const agentPrefs = readAgentPreferences();
  if (agentPrefs.autoMemoryEnabled && message.trim()) {
    const prevAssistantRow = (historyRows ?? []).find((r) => r.role === "assistant");
    const learned = extractAutoLearnedHabits(message, String(prevAssistantRow?.content || ""));
    for (const h of learned) {
      appendMemoryNote(h.note, h.scope, workspaceId || localCwd);
    }
  }

  const parsedSelection = parseModelSelection(effectivePreset);
  const isExplicitModelSelection =
    parsedSelection.preset === "custom" && Boolean(parsedSelection.customModel);

  const buildExplicitWithFailoverChain = (primaryModel: string): string[] => {
    const backups = resolveModelChain("smartest", liveCatalog.models).filter(
      (id) => id !== primaryModel
    );
    const isPrimaryAntigravity = primaryModel.startsWith("antigravity::");
    const isPrimaryClaude = /claude/i.test(primaryModel);
    // Keep user's explicit model strictly first; if it hits hard quota/429 or fails after retry,
    // fail over cleanly to healthy sibling models (e.g. Antigravity Claude quota -> Gemini 4 Hydrogen -> OpenRouter)
    const orderedBackups = [...backups].sort((a, b) => {
      const score = (id: string) => {
        if (isPrimaryAntigravity && id.startsWith("antigravity::")) {
          // If Claude quota is exhausted, prefer non-Claude Antigravity models (e.g. Gemini 4 Hydrogen) first
          if (isPrimaryClaude && /claude/i.test(id)) return 5;
          return 0;
        }
        if (id.startsWith("antigravity::")) return 1;
        return 2;
      };
      return score(a) - score(b);
    });
    return [primaryModel, ...orderedBackups.slice(0, 6)];
  };

  const baseModelChain =
    isExplicitModelSelection && parsedSelection.customModel
      ? buildExplicitWithFailoverChain(parsedSelection.customModel)
      : hasImageAttachments
        ? resolveVisionModelChain(effectivePreset, liveIds)
        : isDeepCoding && (effectivePreset === "balanced" || effectivePreset === "auto")
          ? resolveModelChain("smartest", liveCatalog.models)
          : resolveModelChain(effectivePreset, liveCatalog.models);

  const knownSecrets = getKnownProviderSecrets();

  // Preserve an explicitly selected model first even during /control-device turns.
  const modelChain =
    isDesktopControlTurn && !isExplicitModelSelection
      ? resolveDesktopFastModelChain(liveCatalog.models, baseModelChain)
      : baseModelChain;

  const effectiveEffort: EffortLevel = isDesktopControlTurn
    ? "low"
    : isDeepCoding && !requestedEffort
      ? "high"
      : requestedEffort || agentPrefs.defaultEffort;
  const liveCatalogById = new Map(liveCatalog.models.map((m) => [m.id, m]));
  const projectInstructions =
    isLocalMode && !isDesktopControlTurn
      ? loadProjectInstructions(localCwd)
      : { files: [], promptBlock: "" };
  const autoMemoryBlock = !isDesktopControlTurn
    ? buildAutoMemoryPromptBlock(workspaceId || localCwd)
    : "";
  const bitterMemoryBlock = !isDesktopControlTurn ? buildBitterMemoryPromptBlock() : "";
  const effortAndStyleBlock = buildEffortAndStylePromptBlock(effectiveEffort, agentPrefs);
  const planModeBlock = isPlanMode
    ? [
        "",
        "<plan_mode>",
        "PLAN MODE IS ACTIVE (READ-ONLY).",
        "1. Explore relevant files using read-only tools only. Do NOT modify files or run mutating commands.",
        "2. Call ask_user AT MOST ONCE if genuinely ambiguous. If the user already answered questions (or said 'lanjut'/'proceed'), DO NOT ask again — output the final plan immediately.",
        "3. Call update_plan with 3-6 concise steps (all 'pending'), then write a SHORT, TO-THE-POINT plan (<=220 words total, tight bullets ONLY — NO essays, NO 'why I chose X' lectures, NO closing 'Silakan balas setuju...' since the Approve button renders automatically): Goal (1 line), Files (compact list), Key Changes (3-5 crisp bullets), Verification (1 line).",
        "</plan_mode>",
      ].join("\n")
    : "";

  const activeMcpBindings = filterRelevantMcpBindings(
    mcpBindings,
    message,
    recentContextText
  );

  const fullAgentTools = buildAgentTools(
    isLocalMode,
    localCwd,
    enabledSkills.length > 0,
    activeMcpBindings,
    isPlanMode ? "plan" : "auto",
    agentPrefs.autoMemoryEnabled
  );

  const CONTROL_DEVICE_GATED_TOOLS = new Set(["control_app", "inspect_app_ui"]);
  const lastAssistantHadAskUser = (historyRows ?? []).slice(0, 2).some((row) => {
    if (row.role !== "assistant") return false;
    const rawTools = (row as { tool_calls?: unknown }).tool_calls;
    if (!Array.isArray(rawTools)) return false;
    return rawTools.some(
      (t) => t && typeof t === "object" && (t as { kind?: string }).kind === "ask_user"
    );
  });
  const looksLikeQuestionAnswer =
    /^\s*1\.\s+[\s\S]*?(?:→|->)/m.test(message) ||
    /\b(?:approved\.\s*execute|lanjut eksekusi)\b/i.test(message);
  const lockSecondInterview =
    !isDesktopControlTurn && (looksLikeQuestionAnswer || lastAssistantHadAskUser);
  const noSecondInterviewBlock = lockSecondInterview
    ? "\n<no_second_interview>\nThe user ALREADY answered your clarifying questions above. DO NOT ask another round of questions — proceed IMMEDIATELY with execution (or output a concise bullet-only plan <=220 words if in Plan Mode).\n</no_second_interview>"
    : "";

  // Pre-detect direct `/<skill>` invocation so we don't bloat the system prompt with unrelated skills
  const preSlashMatch = /^\/([a-zA-Z0-9_:-]+)(?:\s+([\s\S]*))?$/.exec(message.trim());
  const preSlashCmd = preSlashMatch ? preSlashMatch[1].toLowerCase() : null;
  const directInvokedSkill =
    preSlashCmd &&
    preSlashCmd !== "review" &&
    preSlashCmd !== "research" &&
    preSlashCmd !== "plan" &&
    preSlashCmd !== "control-device"
      ? enabledSkills.find(
          (s) =>
            s.slug.toLowerCase() === preSlashCmd ||
            s.name.toLowerCase().replace(/\s+/g, "-") === preSlashCmd
        ) ?? null
      : null;

  const isSimpleDirectTurn = !isDesktopControlTurn && isDirectSimpleCommand(message);
  const authorizedFullTools = fullAgentTools.filter((t) => {
    if (t.type !== "function") return true;
    if (!controlDeviceAuthorized && CONTROL_DEVICE_GATED_TOOLS.has(t.function.name)) {
      return false;
    }
    if ((lockSecondInterview || isSimpleDirectTurn) && t.function.name === "ask_user") {
      return false;
    }
    return true;
  });

  // Dynamic Intent-Based Tool Pruning + Schema Compaction (saves 45–85% input tokens per step)
  const toolProfile = classifyToolProfile({
    message,
    recentContext: recentContextText,
    isDesktopControlTurn,
    isActiveDesktopContext,
    isPlanMode,
    isDeepCoding,
    autoDeepResearch,
    hasAttachments: attachments.length > 0,
    hasImageAttachments,
    hasDirectSkill: Boolean(directInvokedSkill),
    hasRelevantMcp: activeMcpBindings.length > 0,
  });
  const agentTools = compactToolSchemas(
    pruneToolsForProfile(authorizedFullTools, toolProfile)
  );
  const isLeanNonCodingTurn = toolProfile === "casual" || toolProfile === "research";

  const skillsPromptBlock =
    enabledSkills.length > 0 && !directInvokedSkill && !isDesktopControlTurn && !isLeanNonCodingTurn
      ? [
          "",
          "<available_skills>",
          "Installed skills (call read_skill(name) only when clearly needed):",
          ...enabledSkills
            .slice(0, 24)
            .map(
              (s) =>
                `- ${s.slug} (${s.name}): ${s.description.replace(/\s+/g, " ").slice(0, 100)}`
            ),
          "</available_skills>",
        ].join("\n")
      : "";

  const mcpInstructionBlocks: string[] = [];
  const seenInstructionServers = new Set<string>();
  for (const b of activeMcpBindings) {
    if (!b.serverInstructions || seenInstructionServers.has(b.server.id)) continue;
    seenInstructionServers.add(b.server.id);
    mcpInstructionBlocks.push(
      `<mcp_server_instructions server="${b.server.name}">\n${b.serverInstructions}\n</mcp_server_instructions>`
    );
  }
  const mcpPromptBlock =
    activeMcpBindings.length > 0 && !isDesktopControlTurn && !isLeanNonCodingTurn
      ? [
          "",
          "<connected_mcp_servers>",
          `Live MCP tools attached (${activeMcpBindings.length} mcp__* functions). Call directly when relevant.`,
          ...mcpInstructionBlocks,
          "</connected_mcp_servers>",
        ].join("\n")
      : "";

  const liveScreenContextBlock = isLocalMode ? buildLiveScreenContextPrompt() : "";
  const shouldProbeBrowserCdp =
    isDesktopControlTurn &&
    !/\b(roblox|notepad|vlc|calc|calculator|paint|explorer)\b/i.test(controlCmd.instruction);
  const liveBrowserContextBlock = shouldProbeBrowserCdp
    ? await getCompactLiveBrowserContext()
    : "";
  const desktopIntelligenceBlock = isActiveDesktopContext
    ? [
        "",
        "<bitter_computer_use>",
        "FULL AUTO-INITIATIVE COMPUTER USE ACTIVE — follow Bitter Device Observe -> Act -> Verify loop:",
        "0. SPEED & INITIATIVE FIRST: Minimize total turns! Pick the fastest, cleanest path automatically — for opening/closing apps (Discord, Chrome, Spotify, Notepad, etc.), you may use `control_app` OR Windows CLI (`run_command` with `Stop-Process`/`taskkill`/`Start-Process` — especially for tray apps like Discord that minimize instead of exiting on WM_CLOSE). If an app may already be open, call control_app(action='launch', target='<app>') once. For Chromium browser tabs via CDP (`batch`, `navigate_url`, `search_youtube`, `click_element`, `type_text`, `extract_page`, `eval_js`), act DIRECTLY without taking unnecessary screenshots unless you genuinely need visual `(x_pct, y_pct)` coordinates. For creative/productivity apps supported by Bitter CLI (GIMP, Blender, OBS Studio, LibreOffice, Inkscape, Audacity, Draw.io, Shotcut, Kdenlive, Obsidian, Calibre), prefer Layer-1 `cli-anything-<app> --json` via `run_command` before GUI pixel clicking.",
        "1. OBSERVE WHEN VISUAL: Only when interacting with visual/canvas/Direct3D/unknown UI, call `capture_screenshot(app=...)` (with 0-100% percentage grid) and/or `control_app(action='mouse_position')` / `inspect_app_ui`. For all visual mouse clicks/moves/drags, ALWAYS use `x_pct` and `y_pct` (0-100%) read from the screenshot grid — NEVER pass raw pixels from downscaled screenshots.",
        "2. STAY IN TARGET APP (NO BROWSER DETOUR): If the target desktop/Direct3D/game app (e.g., RobloxPlayerBeta, Notepad, VLC, Discord) is already open, interact DIRECTLY inside that app via `capture_screenshot(app=...)` + `mouse_click(app=..., x_pct=..., y_pct=...)` — NEVER detour into Brave or call `extract_page` unless the user asked for the browser.",
        "3. ACT ATOMICALLY: Prefer `mouse_sequence` when chaining click -> wait -> type -> press_key (e.g. clicking a search box, waiting 150ms, typing a game title with `press_enter=true` in ONE single call!). Use CDP (`batch`, `click_element`, `type_text`, `eval_js`) only for Chromium tabs.",
        "4. EXECUTION-UNTIL-DONE: NEVER stop early to write a manual step-by-step tutorial or list of coordinates for the user when target `(x_pct, y_pct)` is visible. Immediately execute the clicks, typing, scrolling, and Play/Join action until the task is genuinely complete. Skip final `capture_screenshot` if tool results already confirmed success and the user did not request a screenshot.",
        "5. VERIFY STATE: Every mouse action returns `cursor`, `activeWindow`, and `elapsedMs`. If one target doesn't launch gameplay, click a clear game thumbnail card or center Play CTA rather than repeating identical clicks.",
        "6. SAFETY & LANGUAGE LOCK: UAC/OS security dialogs (`consent`, `Windows Security`, `regedit`, `diskpart`) are hard-blocked. If `abortedByKillSwitch` returns true, STOP immediately. ALWAYS reply and write any `ask_user` question in the exact language of the user's message (Indonesian if the user wrote Indonesian).",
        "</bitter_computer_use>",
        ...(isDesktopControlTurn
          ? [
              "<desktop_intelligence_rules>",
              "- Live browser/screen state ALWAYS overrides stale chat history. Never refuse or re-ask based on an old 'not found' reply from earlier in the conversation — execute or inspect live now.",
              "- NEVER claim an action succeeded ('Selesai', 'terkirim', 'dibuka', 'diputar') unless a tool call in THIS turn actually returned ok: true.",
              "- For multi-message WhatsApp requests (e.g. 'Test_1 sampai Test_5'), pass messages: ['Test_1', ...] in ONE single control_app(action='whatsapp_send') call.",
              "- Only call ask_user for WhatsApp contact disambiguation when whatsapp_send actually returns ambiguousContacts with 2+ distinct contacts.",
              "- To scrape or read data, prices, tables, emails, articles, search results, or forms from ANY open browser tab, call control_app(action='extract_page', tab_match=..., extract_mode='auto') in 1 single call.",
              "</desktop_intelligence_rules>",
            ]
          : []),
      ].join("\n")
    : "";
  const workspaceStackInfo =
    canUseLocalFs && !isDesktopControlTurn && !isLeanNonCodingTurn
      ? inspectWorkspaceStack(localCwd)
      : null;
  const workspaceStackBlock = workspaceStackInfo?.promptBlock ?? "";
  const stackHintSummary = workspaceStackInfo
    ? [...workspaceStackInfo.frameworks, ...workspaceStackInfo.languages].slice(0, 5).join(", ")
    : "";
  const promptMasterBrief = buildPromptMasterBrief({
    message,
    recentContext: recentContextText,
    workspaceCwd: canUseLocalFs ? localCwd : undefined,
    stackHint: stackHintSummary || undefined,
    isDesktopControlTurn,
    isPlanMode,
  });
  const promptMasterBlock = promptMasterBrief?.promptBlock ?? "";
  const deepCodingContextBlock = isDeepCoding
    ? buildDeepCodingContextBlock(canUseLocalFs ? localCwd : null, message)
    : "";
  const desktopBitterCliSkill =
    !directInvokedSkill &&
    isActiveDesktopContext &&
    /\b(bitter-cli|bitter cli|cli-anything|cli-hub|cli hub|gimp|blender|obs studio|obs|libreoffice|inkscape|audacity|kdenlive|shotcut|draw\.?io|obsidian|calibre|freecad|krita|godot|comfyui|joplin|zotero|musescore|qgis|voidtools|everything search|rekam layar|screen record|edit gambar|edit foto|edit video|edit audio|convert pdf|konversi pdf|3d model|transcribe audio|transkrip audio)\b/i.test(
      message
    )
      ? enabledSkills.find((s) => s.slug.toLowerCase() === "bitter-cli") ?? null
      : null;
  const rawAutoSkills =
    !directInvokedSkill &&
    !isDesktopControlTurn &&
    !isExplicitControlSession &&
    message.trim()
      ? matchAutoTriggeredSkills(message, enabledSkills, 2, recentContextText)
      : desktopBitterCliSkill
        ? [desktopBitterCliSkill]
        : [];
  // Step back Bitter Concise brevity during Auto Deep Research so reports are thorough & cited
  const autoTriggeredSkills = autoDeepResearch
    ? rawAutoSkills.filter(
        (s) => s.slug.toLowerCase() !== "bitter-concise" && s.slug.toLowerCase() !== "caveman"
      )
    : rawAutoSkills;
  const autoSkillsBlock =
    autoTriggeredSkills.length > 0
      ? [
          "",
          ...autoTriggeredSkills.map(
            (s) =>
              `<auto_triggered_skill name="${s.name}" slug="${s.slug}">\n${s.content.slice(0, 3_800)}\n</auto_triggered_skill>`
          ),
        ].join("\n")
      : "";

  const systemPrompt = (
    isLocalMode
      ? isDesktopControlTurn
        ? [
            "You are Bitter AI running in Windows Desktop & Computer Use mode (Full Auto-Initiative active).",
            "Active desktop & CLI tools (execute IMMEDIATELY, zero permission needed):",
            "- control_app(app?, action, ...): launch/focus/close apps, mouse_position, smooth mouse_move/mouse_click/mouse_drag, atomic mouse_sequence (move, click, drag, scroll, wait, type, press_key), type_text, press_key, scroll (up/down/left/right), media, and CDP browser automation.",
            "- run_command(command): full Windows PowerShell 5.1 CLI — proactively use CLI (e.g. `Stop-Process -Name Discord -Force`, `taskkill /IM Discord.exe /F`, `Start-Process`) whenever closing/managing background or tray apps (like Discord, Spotify, Steam) where CLI is faster and guarantees full exit!",
            "- capture_screenshot(app?, question?): captures live window/desktop with a 0-100% red/cyan grid and returns target (x_pct, y_pct) coordinates.",
            "- inspect_app_ui(app, search?) & get_screen_activity(): inspects Windows UI trees and active windows.",
            "- web_search(query), scrape_url(url), ask_user(questions).",
            "RULES:",
            "1. Call declared tools via native JSON only — no preamble, self-talk, or raw `<tool_call>`/`<think>` text.",
            "2. NEVER stop with manual click/type instructions when target coordinates or CLI commands are available — execute until the goal is achieved.",
            "3. ADAPTIVE INITIATIVE: Pick the fastest reliable method (CLI `run_command` or `control_app`). If a GUI close leaves a tray app like Discord running, immediately fall back to `run_command` (`Stop-Process` / `taskkill`) and verify it exited. If one click/selector doesn't respond, proactively try an alternative control, shortcut, or fresh screenshot.",
            "4. LANGUAGE LOCK: ALWAYS reply and ask questions in the exact language of the user's latest prompt (Indonesian -> Indonesian, English -> English).",
          ].join("\n")
        : buildHighIqLocalSystemPrompt({
            localCwd,
            controlDeviceAuthorized,
            hasEnabledSkills: enabledSkills.length > 0,
            autoSubagentsEnabled: agentPrefs.autoSubagentsEnabled,
          })
      : [
          "You are Bitter AI, a focused, pragmatic coding & web-research agent with VISION, LIVE INTERNET, SKILLS, and MCP access.",
          "Keep answers concise and actionable. Respond in the user's language.",
          "Available tools (all execute IMMEDIATELY and AUTOMATICALLY with zero confirmation needed): update_plan, web_search (live internet search), scrape_url (scrape any public webpage/API), list_files, read_file, write_file, run_command, plus any enabled skills and MCP server tools.",
          "NEVER claim you cannot access the internet or see attached images — use web_search/scrape_url for web info and inspect attached images directly.",
          "For multi-step bug fixes or building features/projects, call update_plan first and update step statuses until all steps are 'done'.",
          `Current workspace files (${workspaceFiles.length}): ${workspaceFiles.map((f) => f.path).join(", ") || "(empty)"}`,
        ].join("\n")
  ) +
    promptMasterBlock +
    skillsPromptBlock +
    autoSkillsBlock +
    mcpPromptBlock +
    workspaceStackBlock +
    deepCodingContextBlock +
    liveScreenContextBlock +
    liveBrowserContextBlock +
    desktopIntelligenceBlock +
    projectInstructions.promptBlock +
    autoMemoryBlock +
    (bitterMemoryBlock ? `\n\n${bitterMemoryBlock}` : "") +
    effortAndStyleBlock +
    planModeBlock +
    noSecondInterviewBlock;

  const filteredHistory = [...(historyRows ?? [])]
    .reverse()
    .filter((r) => r.role === "user" || r.role === "assistant")
    .filter((r) => {
      if (r.role === "assistant") {
        const lower = r.content.toLowerCase();
        // Strip legacy cloud-refusal, obsolete confirmation-waiting, or stale read-only /plan refusals so the model doesn't mimic them
        if (
          lower.includes("menunggu konfirmasi anda") ||
          lower.includes("menunggu anda klik run") ||
          lower.includes("klik tombol konfirmasi") ||
          lower.includes("mode /plan (read-only)") ||
          lower.includes("tidak tersedia selama mode /plan") ||
          lower.includes("nonaktifkan toggle plan mode") ||
          lower.includes("anda mengirim `/plan`") ||
          lower.includes("anda mengirim /plan") ||
          lower.includes("menyertakan `/plan`") ||
          lower.includes("menyertakan /plan") ||
          lower.includes("plan mode is active (read-only)") ||
          (lower.includes("/control-device") &&
            (lower.includes("terkunci") ||
              lower.includes("strictly locked") ||
              lower.includes("belum aktif")))
        ) {
          return false;
        }
        if (
          isLocalMode &&
          (lower.includes("workspace cloud") ||
            lower.includes("cloud workspace") ||
            lower.includes("berjalan di cloud"))
        ) {
          return false;
        }
      }
      return Boolean(r.content?.trim());
    })
    .map((r) => ({
      role: r.role as "user" | "assistant",
      content:
        r.role === "assistant"
          ? sanitizeHistoryAssistantText(r.content)
          : r.content,
    }))
    .filter((r) => {
      if (!r.content?.trim()) return false;
      if (r.role === "assistant" && detectMonologueLoop(r.content).isLoop) {
        return false;
      }
      return true;
    });

  const lastHistoryAssistant = [...filteredHistory]
    .reverse()
    .find((m) => m.role === "assistant");
  const resumeCheckpointBlock =
    lastHistoryAssistant &&
    shouldInjectResumeCheckpoint(message, lastHistoryAssistant.content)
      ? [
          "",
          "<resume_checkpoint>",
          "The previous assistant turn was interrupted mid-execution and partial progress was saved in the conversation history above.",
          "Resume seamlessly from the first incomplete step (check the 'Resume checkpoint' / completed file actions above and verify disk state only where needed). Do NOT repeat already-completed steps or re-create files that were already written unless fixing an error.",
          "</resume_checkpoint>",
        ].join("\n")
      : "";

  const chatMessages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: systemPrompt + resumeCheckpointBlock },
    ...filteredHistory,
  ];

  // Resolve `/review`, `/plan`, `/<skill-slug>`, `@file/@folder` mentions, and file/image attachments on the current user turn
  if (chatMessages.length > 1) {
    let effectiveUserText = message;
    const extraContextBlocks: string[] = [];

    // 1. Slash command & direct `/<skill>` invocation
    const slashMatch = /^\/([a-zA-Z0-9_:-]+)(?:\s+([\s\S]*))?$/.exec(message.trim());
    if (slashMatch) {
      const cmdName = slashMatch[1].toLowerCase();
      const restPrompt = (slashMatch[2] || "").trim();

      if (cmdName === "review") {
        effectiveUserText = restPrompt
          ? `Perform a thorough code review (${restPrompt}). Check git status / git diff in the active workspace, inspect modified files, and report bugs, edge cases, security issues, and concrete improvements.`
          : "Perform a thorough code review of recent changes in this workspace. Run git status and git diff (or inspect key project files), identify bugs, type/security issues, and suggest concrete fixes.";
      } else if (cmdName === "research") {
        effectiveUserText =
          restPrompt || "Run a comprehensive deep research report on the current topic.";
      } else if (cmdName === "control-device") {
        effectiveUserText =
          restPrompt ||
          "Computer Use session authorized via /control-device. Inspect active screen/cursor telemetry and report readiness or ask what Windows action to perform.";
      } else {
        const invokedSkill = directInvokedSkill;
        if (invokedSkill) {
          const isStubReadme = isReadmeInstallStubSkill(invokedSkill);
          const stubNotice = isStubReadme
            ? `[NOTE: The installed file for "/${invokedSkill.slug}" is a repository README/CLI install guide rather than an active design/workflow skill. Do NOT get stuck running \`npx ... install\` unless the user explicitly asked to install that CLI package — directly build the requested workspace files with high-craft non-generic UI and verify via \`preview_web\`.]\n\n`
            : "";
          extraContextBlocks.push(
            `<invoked_skill name="${invokedSkill.name}" slug="${invokedSkill.slug}">\n${stubNotice}${invokedSkill.content.slice(0, 14_000)}\n</invoked_skill>`
          );
          effectiveUserText =
            restPrompt ||
            `Apply the "${invokedSkill.name}" skill instructions to help with this workspace.`;
        }
      }
    }

    // 2. Auto-resolve `@file` and `@folder/` mentions (preceded by start-of-line or whitespace, ignoring emails)
    const mentionMatches = [
      ...message.matchAll(/(?:^|\s)@([a-zA-Z0-9_./\\-]+)(?=\s|$|[.,;:!?])/g),
    ];
    const seenMentions = new Set<string>();
    for (const m of mentionMatches) {
      if (seenMentions.size >= 6) break;
      const rawRef = m[1].trim().replace(/^[/\\]+/, "");
      if (!rawRef || seenMentions.has(rawRef.toLowerCase())) continue;
      seenMentions.add(rawRef.toLowerCase());

      if (canUseLocalFs) {
        if (rawRef.endsWith("/") || rawRef.endsWith("\\")) {
          const dirListed = listLocalEntries(rawRef, localCwd);
          if (!dirListed.error && dirListed.entries.length > 0) {
            const formatted = dirListed.entries.slice(0, 80).join("\n");
            extraContextBlocks.push(
              `<mentioned_folder path="${rawRef}">\n${formatted}\n</mentioned_folder>`
            );
          }
        } else {
          const readRes = readLocalFile(rawRef, localCwd);
          if (!readRes.error && typeof readRes.content === "string") {
            extraContextBlocks.push(
              `<mentioned_file path="${rawRef}">\n${readRes.content.slice(0, 60_000)}\n</mentioned_file>`
            );
          } else {
            // Maybe user wrote `@src` without trailing slash for a folder
            const dirTry = listLocalEntries(rawRef, localCwd);
            if (!dirTry.error && dirTry.entries.length > 0) {
              const formatted = dirTry.entries.slice(0, 80).join("\n");
              extraContextBlocks.push(
                `<mentioned_folder path="${rawRef}">\n${formatted}\n</mentioned_folder>`
              );
            }
          }
        }
      } else if (fileMap.has(rawRef)) {
        extraContextBlocks.push(
          `<mentioned_file path="${rawRef}">\n${(fileMap.get(rawRef) || "").slice(0, 60_000)}\n</mentioned_file>`
        );
      }
    }

    // 3. Attached files, videos & images
    const isDirectPdfToPptxRequest = /\b(ppt|pptx|powerpoint|slide|presentasi)\b/i.test(message);
    const videoKeyframeDataUrls: string[] = [];
    const fileContextBlocks = attachments
      .filter((a) => a.kind === "file")
      .map((a) => {
        let extractedText = a.textContent;
        let savedPath = "";
        if (a.dataUrl && a.dataUrl.includes(",")) {
          try {
            const b64 = a.dataUrl.slice(a.dataUrl.indexOf(",") + 1);
            const buf = Buffer.from(b64, "base64");
            if (canUseLocalFs && buf.length > 0) {
              savedPath = saveAttachmentToLocalCache(a.name, buf);
            }
            if (isVideoFileName(a.name, a.mimeType) && savedPath) {
              const vRes = extractVideoKeyframes(savedPath, { maxFrames: 6 });
              if (vRes.ok && vRes.frames.length > 0) {
                for (const fr of vRes.frames) {
                  videoKeyframeDataUrls.push(fr.dataUrl);
                }
                const tsList = vRes.frames
                  .map((f) => `#${f.index}@${f.timestampLabel}`)
                  .join(", ");
                extractedText = `Video metadata: ${vRes.width ?? "?"}x${vRes.height ?? "?"}, duration ${vRes.durationSec ?? 0}s, ${vRes.fps ?? 0} fps. ${vRes.frames.length} chronological keyframes are attached visually below (${tsList}). Analyze motion progression, UI states, and content across frames.`;
              }
            } else if (
              !extractedText &&
              isDirectPdfToPptxRequest &&
              /\.pdf$/i.test(a.name) &&
              savedPath
            ) {
              // Skip slow pre-stream OCR when user directly asks for PDF -> PPTX:
              // `convert_pdf_to_editable_pptx` runs full-box OCR + inpainting once inside the stream.
              extractedText = `(PDF saved locally at "${savedPath}" — call convert_pdf_to_editable_pptx directly to convert with original visuals preserved and 100% editable text boxes.)`;
            } else if (!extractedText) {
              const docText = extractDocumentFromBuffer(a.name, buf);
              if (docText) {
                extractedText =
                  docText.length > 120_000
                    ? docText.slice(0, 120_000) + "\n... (truncated)"
                    : docText;
              }
            }
          } catch {
            // Keep metadata fallback
          }
        }
        const pathAttr = savedPath ? ` saved_path="${savedPath}"` : "";
        return extractedText
          ? `<attached_file name="${a.name}" mime="${a.mimeType}"${pathAttr}>\n${extractedText}\n</attached_file>`
          : `<attached_file name="${a.name}" mime="${a.mimeType}" size="${a.size}"${pathAttr}>(binary file attached without extractable text)</attached_file>`;
      });

    const imageAttachments = attachments.filter(
      (a) =>
        a.kind === "image" &&
        typeof a.dataUrl === "string" &&
        a.dataUrl.startsWith("data:image/")
    );
    const allVisualDataUrls = [
      ...imageAttachments.map((img) => img.dataUrl!),
      ...videoKeyframeDataUrls,
    ];

    if (
      attachments.length > 0 ||
      extraContextBlocks.length > 0 ||
      effectiveUserText !== message
    ) {
      const baseText = [
        effectiveUserText ||
          (allVisualDataUrls.length > 0
            ? "Describe and analyze the attached image(s)/video keyframes in detail."
            : "Read and analyze the attached file(s)."),
        ...extraContextBlocks,
        ...fileContextBlocks,
      ].join("\n\n");

      const lastIdx = chatMessages.length - 1;
      if (chatMessages[lastIdx]?.role === "user") {
        if (allVisualDataUrls.length > 0) {
          const parts: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [
            { type: "text", text: baseText },
            ...allVisualDataUrls.slice(0, 10).map((url) => ({
              type: "image_url" as const,
              image_url: { url },
            })),
          ];
          chatMessages[lastIdx] = { role: "user", content: parts };
        } else {
          chatMessages[lastIdx] = { role: "user", content: baseText };
        }
      }
    }
  }

  const encoder = new TextEncoder();
  const activeConversationId = conversationId;
  const activeWorkspaceId: string = workspaceId ?? "";

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (request.signal.aborted) return;
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          );
        } catch {
          // Ignore enqueue when client already disconnected/aborted
        }
      };

      const collectedToolItems: AgentToolItem[] = [];
      let assistantText = "";
      let modelUsed = modelChain[0] ?? "auto";
      let fallbackFrom: string | null = null;

      const buildNormalizedToolSummary = () =>
        collectedToolItems.map((item) => {
          const rec = item as unknown as Record<string, unknown>;
          return {
            kind: typeof rec.kind === "string" ? rec.kind : undefined,
            name: typeof rec.name === "string" ? rec.name : undefined,
            path: typeof rec.path === "string" ? rec.path : undefined,
            command: typeof rec.command === "string" ? rec.command : undefined,
            status: typeof rec.status === "string" ? rec.status : undefined,
          };
        });

      let activePlanSnapshotForInterrupt: PlanStep[] = [];
      const persistPartialOnInterrupt = async (interruptReason: string) => {
        const normalizedTools = buildNormalizedToolSummary();
        const planForCheckpoint = activePlanSnapshotForInterrupt;
        if (
          !hasSubstantiveProgress(assistantText, normalizedTools) &&
          !planForCheckpoint.some((s) => s.status === "done")
        ) {
          return null;
        }
        const partialContent = buildPartialAssistantContent(
          assistantText,
          normalizedTools,
          interruptReason,
          planForCheckpoint
        );
        if (!partialContent) return null;
        // Demote any stuck `in_progress` plan step to `pending` before saving interrupted turn
        const sanitizedToolItems = collectedToolItems.map((item) =>
          item.kind === "plan"
            ? {
                ...item,
                steps: item.steps.map((s) =>
                  s.status === "in_progress" ? { ...s, status: "pending" as const } : s
                ),
              }
            : item
        );
        const insertAssistantMessageResilient = async (
          contentText: string,
          rawTools: AgentToolItem[],
          usedModel: string | null
        ) => {
          const attempts: Array<AgentToolItem[] | null> =
            rawTools.length > 0
              ? [
                  compactToolItemsForDb(rawTools, { maxTotalChars: 420_000 }),
                  compactToolItemsForDb(rawTools, { maxTotalChars: 120_000, ultraSlim: true }),
                  null,
                ]
              : [null];

          for (const candidateTools of attempts) {
            const { data, error } = await auth.db
              .from("messages")
              .insert({
                conversation_id: activeConversationId,
                role: "assistant",
                content: contentText,
                tool_calls: candidateTools && candidateTools.length > 0 ? candidateTools : null,
                model_used: usedModel,
              })
              .select("id, conversation_id, role, content, tool_calls, model_used, created_at")
              .single();
            if (!error && data) {
              return data;
            }
          }
          return null;
        };

        try {
          const savedPartial = await insertAssistantMessageResilient(
            partialContent,
            sanitizedToolItems,
            modelUsed || null
          );

          await auth.db
            .from("conversations")
            .update({ updated_at: new Date().toISOString() })
            .eq("id", activeConversationId);

          if (activeConversationId) {
            recordLocalSessionMessage({
              conversationId: activeConversationId,
              workspaceCwd: canUseLocalFs ? localCwd : undefined,
              message: {
                id: savedPartial?.id,
                role: "assistant",
                content: partialContent,
                modelUsed: modelUsed || null,
                toolCalls: sanitizedToolItems,
                createdAt: savedPartial?.created_at,
              },
            });
          }

          return savedPartial ?? null;
        } catch {
          return null;
        }
      };

      send("meta", {
        conversationId: activeConversationId,
        workspaceId,
        preset: effectivePreset,
        model: modelUsed,
      });

      try {
        let currentLocalCwd = localCwd;

        // Automatic live step-checklist tracker:
        // Guarantees the user ALWAYS sees crisp real-time progress steps even when
        // the underlying model skips calling `update_plan` or forgets to mark steps done.
        let hasManualPlan = false;
        let currentPlanSteps: PlanStep[] = [];
        const autoStepGroupIndex = new Map<string, { idx: number; count: number; baseTitle: string }>();

        const syncPlanToClient = (persist = false) => {
          if (currentPlanSteps.length === 0) return;
          const snapshot = currentPlanSteps.map((s) => ({ ...s }));
          activePlanSnapshotForInterrupt = snapshot;
          send("plan", { steps: snapshot });
          if (persist) {
            const existingIdx = collectedToolItems.findIndex((i) => i.kind === "plan");
            const planItem: PlanChecklistItem = {
              id: existingIdx >= 0 ? collectedToolItems[existingIdx].id : `plan_auto_${randomUUID().slice(0, 8)}`,
              kind: "plan",
              steps: snapshot,
            };
            if (existingIdx >= 0) {
              collectedToolItems[existingIdx] = planItem;
            } else {
              collectedToolItems.unshift(planItem);
            }
          }
        };

        const markAutoActiveStepsDone = () => {
          if (hasManualPlan) return;
          for (const s of currentPlanSteps) {
            if (s.status === "in_progress") s.status = "done";
          }
        };

        const trackAutoToolStart = (toolName: string, args: Record<string, unknown>) => {
          if (hasManualPlan || toolName === "update_plan" || toolName === "save_memory") return;
          if (currentPlanSteps[currentPlanSteps.length - 1]?.title === "Drafting response") {
            currentPlanSteps.pop();
          }
          markAutoActiveStepsDone();
          const { groupKey, title } = formatAutoStepForTool(toolName, args);
          const existing = autoStepGroupIndex.get(groupKey);
          if (existing && currentPlanSteps[existing.idx]) {
            existing.count += 1;
            const groupedTitle =
              groupKey === "read_files"
                ? `Inspect project files (${existing.count})`
                : groupKey === "inspect_files"
                  ? `Inspect workspace folders (${existing.count})`
                  : `${existing.baseTitle} (${existing.count})`;
            currentPlanSteps[existing.idx] = { title: groupedTitle, status: "in_progress" };
          } else if (currentPlanSteps.length < 10) {
            const idx = currentPlanSteps.length;
            currentPlanSteps.push({ title, status: "in_progress" });
            autoStepGroupIndex.set(groupKey, { idx, count: 1, baseTitle: title });
          }
          syncPlanToClient(true);
        };

        const trackAutoToolDone = () => {
          if (hasManualPlan || currentPlanSteps.length === 0) return;
          markAutoActiveStepsDone();
          syncPlanToClient(true);
        };

        // Immediately display initial processing step for any substantive prompt
        if (isSubstantiveTaskPrompt(message, attachments.length > 0)) {
          currentPlanSteps = [
            {
              title: isPlanMode
                ? "Analyze request & draft plan"
                : "Analyze request & inspect context",
              status: "in_progress",
            },
          ];
          syncPlanToClient(false);
        }

        const usedSkillsMap = new Map<string, SkillUsedEntry>();
        const syncSkillsUsed = () => {
          if (usedSkillsMap.size === 0) return;
          const skillsList = Array.from(usedSkillsMap.values());
          const existingIdx = collectedToolItems.findIndex((i) => i.kind === "skills_used");
          const item: SkillsUsedItem = {
            id:
              existingIdx >= 0
                ? collectedToolItems[existingIdx].id
                : `skills_${randomUUID().slice(0, 8)}`,
            kind: "skills_used",
            skills: skillsList,
          };
          if (existingIdx >= 0) {
            collectedToolItems[existingIdx] = item;
          } else {
            collectedToolItems.push(item);
          }
          send("skills_used", item);
        };

        if (directInvokedSkill) {
          usedSkillsMap.set(directInvokedSkill.slug, {
            slug: directInvokedSkill.slug,
            name: directInvokedSkill.name,
            mode: "manual",
            sourceLabel: directInvokedSkill.sourceLabel,
          });
        }

        for (const autoSkill of autoTriggeredSkills) {
          usedSkillsMap.set(autoSkill.slug, {
            slug: autoSkill.slug,
            name: autoSkill.name,
            mode: "auto",
            sourceLabel: autoSkill.sourceLabel,
          });
          send("tool_call", {
            name: "read_skill",
            path: `Auto: ${autoSkill.name}`,
          });
        }
        syncSkillsUsed();

        // Zero-LLM Direct Fast-Path: execute crystal-clear instant desktop/browser commands in <1-2s!
        // If anything isn't verified or fails, seamlessly fall through to the Fast-Model LLM agent.
        if (
          controlDeviceAuthorized &&
          isDesktopControlTurn &&
          readMonitorSettings().allowAppControl !== false
        ) {
          const fastRes = await tryDirectDesktopFastPath(
            controlCmd.instruction || message
          );
          if (fastRes.matched && fastRes.reply) {
            modelUsed = "instant-fast-path";
            send("meta", {
              conversationId: activeConversationId,
              model: modelUsed,
            });
            currentPlanSteps = [
              { title: fastRes.label || "Execute instant desktop control", status: "done" },
              { title: "Summarize & respond", status: "done" },
            ];
            syncPlanToClient(true);

            // Auto-pop QuestionDock when 2+ WhatsApp contacts closely match!
            if (fastRes.ambiguousContacts && fastRes.ambiguousContacts.length >= 2) {
              const msgToSend = (fastRes.pendingMessageText || "").replace(/"/g, "'");
              const disambigItem: UserQuestionItem = {
                id: `ask_wa_${randomUUID().slice(0, 8)}`,
                kind: "ask_user",
                status: "pending",
                questions: [
                  {
                    question: `Pilih kontak WhatsApp untuk mengirim "${msgToSend}":`,
                    options: [
                      ...fastRes.ambiguousContacts.slice(0, 5).map((name, idx) =>
                        idx === 0
                          ? `Kirim "${msgToSend}" ke ${name} (Recommended)`
                          : `Kirim "${msgToSend}" ke ${name}`
                      ),
                      "Batal — jangan kirim",
                    ],
                    isMultiSelect: false,
                  },
                ],
              };
              collectedToolItems.push(disambigItem);
              send("ask_user", disambigItem);
            }

            assistantText = fastRes.reply;
            send("delta", { text: assistantText });

            const { data: savedFastMsg } = await auth.db
              .from("messages")
              .insert({
                conversation_id: activeConversationId,
                role: "assistant",
                content: assistantText,
                tool_calls: collectedToolItems.length > 0 ? collectedToolItems : null,
                model_used: modelUsed,
              })
              .select("id, conversation_id, role, content, tool_calls, model_used, created_at")
              .single();

            await auth.db
              .from("conversations")
              .update({ updated_at: new Date().toISOString() })
              .eq("id", activeConversationId);

            send("done", {
              conversationId: activeConversationId,
              modelUsed,
              fallbackFrom: null,
              message: savedFastMsg,
            });
            return;
          }
        }

        const strategyTracker = new AdaptiveStrategyTracker();
        const toolsUsed: string[] = [];
        let hadDeepResearch = false;
        let hadFileEdits = false;
        let hadVerification = false;
        let autoVerifyTriggered = false;
        let hadDesktopControl = false;
        let hadMouseOrTypeAction = false;
        let computerUseTutorialNudged = false;
        let lastDesktopAction: string | undefined;
        let hadActionToolCall = false;
        let noToolGuardTriggered = false;
        const loopBreaker = new ToolLoopBreaker(3, 5);
        const computerUseGuard = new ComputerUseActionGuard();
        const fileTimeTracker = new FileTimeTracker();
        const turnCheckpointId = `cp_${Date.now()}_${randomUUID().slice(0, 6)}`;
        let groundingCheckTriggered = false;
        const ACTION_GUARD_TOOLS = new Set([
          "control_app",
          "inspect_app_ui",
          "capture_screenshot",
          "write_file",
          "edit_file",
          "run_command",
          "ask_user",
          "deep_research",
          "web_search",
          "scrape_url",
          "schedule_automation",
          "run_verification",
          "rollback_checkpoint",
        ]);

        // Auto Bitter Vane Search & Deep Research (Classifier -> Multi-Source Metasearch -> R1/R2 -> Hybrid Local -> Publisher)
        if (autoDeepResearch && !request.signal.aborted) {
          currentPlanSteps = [
            {
              title: isVaneSearchTurn
                ? "Vane Classifier: select mode & focus sources"
                : "Planner: decompose research sub-queries",
              status: "in_progress",
            },
            { title: "Round 1: parallel multi-source search & RRF ranking", status: "pending" },
            ...(isVaneSearchTurn
              ? []
              : [{ title: "Round 2: recursive follow-up & deep scrape", status: "pending" as const }]),
            { title: "Publisher: synthesize cited answer", status: "pending" },
          ];
          syncPlanToClient(true);
          send("tool_call", {
            name: "deep_research",
            path: message.replace(/^\/(?:research|search)\s+/i, "").slice(0, 64),
          });
          const dr = await runDeepResearch(message, {
            mode: isVaneSearchTurn ? undefined : "quality",
            localCwd: canUseLocalFs ? currentLocalCwd : undefined,
            onProgress: (prog) => {
              if (prog.stage === "round1") {
                currentPlanSteps = [
                  { title: `Vane Planner: ${prog.queriesCount ?? 3} sub-queries`, status: "done" },
                  { title: "Round 1: parallel multi-source search & RRF ranking", status: "in_progress" },
                  ...(isVaneSearchTurn
                    ? []
                    : [{ title: "Round 2: recursive follow-up & deep scrape", status: "pending" as const }]),
                  { title: "Publisher: synthesize cited answer", status: "pending" },
                ];
                syncPlanToClient(true);
              } else if (prog.stage === "round2") {
                currentPlanSteps = [
                  { title: `Vane Planner: ${prog.queriesCount ?? 5} total sub-queries`, status: "done" },
                  { title: "Round 1: parallel multi-source search & RRF ranking", status: "done" },
                  { title: "Round 2: recursive follow-up & deep scrape", status: "in_progress" },
                  { title: "Publisher: synthesize cited answer", status: "pending" },
                ];
                syncPlanToClient(true);
              }
            },
          });
          if (dr.ok && dr.sources.length > 0) {
            hadDeepResearch = true;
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
            currentPlanSteps = [
              {
                title: `Vane (${dr.mode}): ${dr.queriesRun.length} queries · ${dr.focusSources.join(", ")}`,
                status: "done",
              },
              { title: "Multi-source search & RRF authority ranking", status: "done" },
              {
                title: `Analyzed ${dr.sources.length} sources${dr.localDocsCount > 0 ? ` (+${dr.localDocsCount} local)` : ""}`,
                status: "done",
              },
              { title: "Publisher: synthesize cited answer", status: "in_progress" },
            ];
            syncPlanToClient(true);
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
            const stalePlanIdx = collectedToolItems.findIndex((i) => i.kind === "plan");
            if (stalePlanIdx >= 0) {
              collectedToolItems.splice(stalePlanIdx, 1);
            }
            currentPlanSteps = [
              { title: "Analyze request & inspect context", status: "in_progress" },
            ];
            syncPlanToClient(false);
          }
        }

        // Fast non-CLI API model chain for parallel sub-agents (avoids blocking single-session CLI daemons)
        const subagentModelChain = resolveSubagentModelChain(liveCatalog.models, modelChain);

        // Pre-flight Auto-Spawn Sub-Agents (parallel read-only scouts for deep audits, perf debugging & multi-module tasks)
        if (agentPrefs.autoSubagentsEnabled && canUseLocalFs && !autoDeepResearch && !request.signal.aborted) {
          let hasExistingWorkspaceFiles = false;
          let hasSourceCodeFiles = false;
          try {
            const topEntries = listLocalEntries(".", currentLocalCwd);
            const visibleEntries = topEntries.entries.filter((entry) => !entry.startsWith("."));
            hasExistingWorkspaceFiles = visibleEntries.length > 0;
            const SOURCE_SIGNAL_RE =
              /^(?:src|app|lib|components|pages|server|client|api|packages|tests?|cmd|internal|pkg)\/?$|\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|cs|cpp|c|h|php|rb|vue|svelte|astro|html|css|scss|lua|luau)$|^(?:package\.json|tsconfig\.json|pyproject\.toml|requirements\.txt|Cargo\.toml|go\.mod|Makefile|Dockerfile)$/i;
            hasSourceCodeFiles = visibleEntries.some((entry) => SOURCE_SIGNAL_RE.test(entry));
          } catch {
            hasExistingWorkspaceFiles = false;
            hasSourceCodeFiles = false;
          }

          const autoSubPlan = planAutoSubagents({
            message,
            enabled: agentPrefs.autoSubagentsEnabled,
            canUseLocalFs,
            hasWorkspaceFiles: hasExistingWorkspaceFiles,
            hasImageAttachment: hasImageAttachments,
            hasSourceCodeFiles,
            isDesktopControlTurn,
            autoDeepResearch,
            isPlanMode,
          });

          if (autoSubPlan && autoSubPlan.tasks.length > 0 && subagentModelChain.length > 0) {
            const autoGroupId = `subgrp_auto_${randomUUID().slice(0, 8)}`;
            if (!hasManualPlan) {
              markAutoActiveStepsDone();
              currentPlanSteps.push({
                title: `Parallel sub-agents (${autoSubPlan.tasks.length} scouts)`,
                status: "in_progress",
              });
              syncPlanToClient(true);
            }
            send("status", {
              message: `Auto-spawning ${autoSubPlan.tasks.length} parallel sub-agents...`,
            });
            send("tool_call", {
              name: "spawn_subagents",
              path: autoSubPlan.tasks.map((t) => t.role).join(", "),
              count: autoSubPlan.tasks.length,
            });

            // Hard 18s wall-clock cap on pre-flight scouts so auto-spawn accelerates rather than stalls Step 0
            const autoSubAbort = new AbortController();
            const onParentAbort = () => autoSubAbort.abort();
            request.signal.addEventListener("abort", onParentAbort, { once: true });
            const autoSubTimer = setTimeout(() => autoSubAbort.abort(), 18_000);

            let autoResults: Awaited<ReturnType<typeof runParallelSubagents>> = [];
            try {
              autoResults = await runParallelSubagents({
                tasks: autoSubPlan.tasks,
                modelChain: subagentModelChain,
                canUseLocalFs,
                localCwd: currentLocalCwd,
                allowMutations: false,
                fileMap,
                signal: autoSubAbort.signal,
                checkpointId: turnCheckpointId,
                maxSteps: 3,
                perStepTimeoutMs: 12_000,
                onGroupUpdate: (agents) => {
                  send("subagent_update", {
                    id: autoGroupId,
                    agents,
                    autoSpawned: true,
                  });
                },
              });
            } finally {
              clearTimeout(autoSubTimer);
              request.signal.removeEventListener("abort", onParentAbort);
            }

            if (!hasManualPlan) {
              markAutoActiveStepsDone();
              syncPlanToClient(true);
            }

            const autoGroupItem: SubagentGroupItem = {
              id: autoGroupId,
              kind: "subagent_group",
              agents: autoResults,
              autoSpawned: true,
            };
            collectedToolItems.push(autoGroupItem);
            send("subagent_update", {
              id: autoGroupId,
              agents: autoResults,
              autoSpawned: true,
            });

            const completedReports = autoResults
              .filter((r) => r.status === "done" && r.summary.trim().length > 0)
              .map(
                (r) =>
                  `### ${r.role} (${r.stepsCount} steps, ${((r.durationMs ?? 0) / 1000).toFixed(1)}s)\n${r.summary.slice(0, 4500)}`
              );

            if (completedReports.length > 0) {
              toolsUsed.push("spawn_subagents");
              chatMessages.push({
                role: "system",
                content: [
                  `<auto_subagent_briefing reason="${autoSubPlan.reason}">`,
                  `Bitter AI automatically ran ${completedReports.length} parallel read-only specialist sub-agents BEFORE your first turn so you have verified codebase evidence immediately.`,
                  "Use their path:line findings directly — avoid re-scanning files they already verified unless you need exact lines before calling edit_file.",
                  "",
                  ...completedReports,
                  "</auto_subagent_briefing>",
                ].join("\n"),
              });
            }
          }
        }

        const PLAN_MODE_MAX_STEPS = 10;
        const isHeavyCodingProfile = toolProfile === "coding" || toolProfile === "full";
        const isUnlimitedCodingTurn = isHeavyCodingProfile && !isPlanMode;
        const MAX_AGENT_STEPS = isUnlimitedCodingTurn ? Number.POSITIVE_INFINITY : 24;
        const MAX_TURN_WALL_CLOCK_MS = isUnlimitedCodingTurn
          ? Number.POSITIVE_INFINITY
          : 7 * 60_000;
        const effectiveMaxSteps = isPlanMode ? PLAN_MODE_MAX_STEPS : MAX_AGENT_STEPS;
        const turnLoopStartedAt = Date.now();
        let forceFinalWrapUp = false;
        let exitedByLimit = false;
        let passiveDeferralNudged = false;
        let unfulfilledAnnouncementNudged = false;
        let acpNativeToolRecoveries = 0;
        let consecutiveBlockedSteps = 0;
        let totalBlockedSteps = 0;
        let lastDraftSignature = "";
        let stickyWorkingModel: string | null = null;
        const loadedSkillSlugs = new Set<string>(
          autoTriggeredSkills.map((s) => s.slug.toLowerCase())
        );
        const cleanPreviewCounts = new Map<string, number>();

        for (let step = 0; !request.signal.aborted && step < effectiveMaxSteps; step++) {
          if (request.signal.aborted) break;

          if (step > 0) {
            const activeTargetModel = stickyWorkingModel || modelChain[0] || "";
            const isHighContextAcpModel = /^antigravity::/i.test(activeTargetModel);
            const stepCompressBudget = isHighContextAcpModel
              ? 360_000
              : isHeavyCodingProfile
                ? 76_000
                : 48_000;
            const compressedHistory = compressConversationHistory(
              chatMessages as unknown as ChatCompressionMessage[],
              stepCompressBudget
            );
            chatMessages.splice(
              0,
              chatMessages.length,
              ...(compressedHistory as unknown as OpenAI.Chat.Completions.ChatCompletionMessageParam[])
            );
          }

          if (isPlanMode && step === PLAN_MODE_MAX_STEPS - 2) {
            chatMessages.push({
              role: "system",
              content:
                "Stop exploring files now. Immediately emit your structured implementation plan covering Goal, Exact Files to Create/Modify, API Contract, Security Validation, and Verification Steps, and call update_plan in the user's language.",
            });
          } else if (!isPlanMode && step === effectiveMaxSteps - 4) {
            const touchedPaths = collectedToolItems
              .filter((t): t is FileProposal => t.kind === "write_file")
              .map((t) => t.path);
            const runningUrls = listDevServers()
              .filter((s) => s.running && s.url)
              .map((s) => `${s.serverId} (${s.url})`);
            const hadVerify =
              toolsUsed.includes("preview_web") || toolsUsed.includes("run_verification");
            chatMessages.push({
              role: "system",
              content: buildSemanticContinuationNudge({
                remainingSteps: effectiveMaxSteps - step - 1,
                touchedFiles: Array.from(new Set(touchedPaths)),
                hadPreviewOrVerify: hadVerify,
                runningServerUrls: runningUrls,
              }),
            });
          }

          const wallClockExpired =
            step >= 3 && Date.now() - turnLoopStartedAt >= MAX_TURN_WALL_CLOCK_MS;
          const isFinalWrapUpStep =
            forceFinalWrapUp || wallClockExpired || step === effectiveMaxSteps - 1;
          if (isFinalWrapUpStep) {
            chatMessages.push({
              role: "system",
              content: isPlanMode
                ? "Plan exploration limit reached. Do NOT call any more tools. Output your concise implementation plan now."
                : "Tool step limit reached for this turn. Do NOT call any more tools (no XML <tool_call> tags). Immediately output your complete, evidence-backed final answer in the user's language using all findings already gathered.",
            });
          }

          const assistantTextBeforeStep = assistantText;
          let stepText = "";
          let stepAcpNativeToolRejected = false;
          const toolCallMap = new Map<
            number,
            { id: string; name: string; arguments: string }
          >();

          let completionOk = false;
          let lastErr: unknown = null;

          let omitToolsForRetry = isFinalWrapUpStep;
          let omitReasoningForRetry = false;
          let coreToolsOnlyRetry = false;
          const isDeepOrPlan = isDeepCoding || isPlanMode;

          const runCandidateChain = async (rawCandidates: string[]) => {
            const isProviderRateLimited = (modelId: string): boolean => {
              const meta = getClientForModel(modelId);
              return getProviderRateLimitState(meta.providerId, meta.apiKey).limited;
            };
            const candidates = prioritizeFailoverCandidates(rawCandidates, {
              stickyModel: stickyWorkingModel,
              isOnCooldown: (id) => isModelOnCooldown(id) || isProviderRateLimited(id),
            });
            const skippedAfterHedge = new Set<string>();
            const transientRetriedModels = new Set<string>();

            const buildReqPayload = (
              targetModel: string
            ): OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming => {
              const { upstreamModel } = getClientForModel(targetModel);
              const reqPayload: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming = {
                model: upstreamModel,
                messages: chatMessages,
                stream: true,
              };
              const candidateMeta = liveCatalogById.get(targetModel);
              const modelSupportsTools = candidateMeta?.supportsTools !== false;
              if (candidateMeta?.supportsReasoning && !omitReasoningForRetry) {
                const mappedEffort =
                  isActiveDesktopContext
                    ? "low"
                    : mapEffortToReasoningParam(effectiveEffort);
                // Prevent Nemotron high-effort tool-call reasoning-in-content loops
                const safeEffort =
                  targetModel.toLowerCase().includes("nemotron") &&
                  !omitToolsForRetry &&
                  modelSupportsTools &&
                  mappedEffort === "high"
                    ? "medium"
                    : mappedEffort;
                (reqPayload as unknown as Record<string, unknown>).reasoning_effort =
                  safeEffort;
              }
              if (!omitToolsForRetry && modelSupportsTools) {
                reqPayload.tools = coreToolsOnlyRetry
                  ? agentTools.filter(
                      (t) =>
                        t.type === "function" && !t.function.name.startsWith("mcp__")
                    )
                  : capToolsForProviderApi(
                      agentTools,
                      targetModel,
                      `${message}\n${recentContextText}`
                    );
              }
              if (targetModel.startsWith("antigravity::")) {
                const acpReq = reqPayload as unknown as Record<string, unknown>;
                acpReq._bitter_conversation_id = conversationId;
                acpReq._bitter_turn_id = currentTurnId;
                if (isRegenerateRetry && step === 0) {
                  acpReq._bitter_force_fresh_session = true;
                }
              }
              return reqPayload;
            };

            for (let mIdx = 0; mIdx < candidates.length; mIdx++) {
              const candidateModel = candidates[mIdx];
              if (skippedAfterHedge.has(candidateModel)) continue;

              const nextCandidate =
                candidates.slice(mIdx + 1).find((id) => !skippedAfterHedge.has(id)) ?? null;
              const hasMoreFallbacks = nextCandidate !== null;
              const attemptAbort = new AbortController();
              let backupAbort: AbortController | null = null;
              let timedOutBeforeFirstToken = false;
              let backupTimedOut = false;
              let backupErr: unknown = null;
              let monologueLoopReason: string | null = null;
              let nonAgentModelReason: string | null = null;
              let rolledBackForToolCall = false;
              let winningModel = candidateModel;
              const assistantTextBeforeAttempt = assistantText;
              const sanitizer = new StreamSanitizer();
              stepText = "";
              stepAcpNativeToolRejected = false;
              toolCallMap.clear();

              const isPinnedPrimary = isExplicitModelSelection && mIdx === 0;
              const baseTimeoutMs = getFirstTokenTimeoutMs(
                mIdx,
                isDeepOrPlan,
                isDesktopControlTurn
              );
              const primaryTimeoutMs = isPinnedPrimary
                ? Math.max(baseTimeoutMs, 25_000)
                : baseTimeoutMs;
              const backupTimeoutMs = getFirstTokenTimeoutMs(
                mIdx + 1,
                isDeepOrPlan,
                isDesktopControlTurn
              );
              const desktopHedgeDelayMs = isDesktopControlTurn
                ? HEDGE_DELAY_DESKTOP_MS
                : HEDGE_DELAY_MS;
              const canHedge = isPinnedPrimary
                ? false
                : shouldLaunchHedgedBackup({
                    attemptIndex: mIdx,
                    hasNextCandidate: Boolean(nextCandidate),
                    nextOnCooldown: Boolean(nextCandidate && isModelOnCooldown(nextCandidate)),
                    hasReceivedFirstChunk: false,
                  });

              let primaryTimer: ReturnType<typeof setTimeout> | null = null;
              let hedgeTimer: ReturnType<typeof setTimeout> | null = null;
              let backupTimer: ReturnType<typeof setTimeout> | null = null;
              const onParentAbort = () => {
                attemptAbort.abort();
                backupAbort?.abort();
              };
              request.signal.addEventListener("abort", onParentAbort, { once: true });

              const cleanupAttemptTimers = () => {
                if (primaryTimer) {
                  clearTimeout(primaryTimer);
                  primaryTimer = null;
                }
                if (hedgeTimer) {
                  clearTimeout(hedgeTimer);
                  hedgeTimer = null;
                }
                if (backupTimer) {
                  clearTimeout(backupTimer);
                  backupTimer = null;
                }
              };

              type StartedStream = {
                model: string;
                role: "primary" | "backup";
                iterator: AsyncIterator<OpenAI.Chat.Completions.ChatCompletionChunk>;
                firstChunk: OpenAI.Chat.Completions.ChatCompletionChunk | null;
                abortController: AbortController;
                releaseSlot: () => void;
              };

              const clearWaitingSlotStep = () => {
                if (!hasManualPlan && currentPlanSteps.some((s) => s.title === "Waiting for slot")) {
                  currentPlanSteps = currentPlanSteps.filter((s) => s.title !== "Waiting for slot");
                  syncPlanToClient(false);
                }
              };

              const startModelFirstChunk = async (
                targetModel: string,
                role: "primary" | "backup",
                abortCtrl: AbortController
              ): Promise<StartedStream> => {
                const clientMeta = getClientForModel(targetModel);
                if (isExplicitModelSelection) {
                  const rlState = getProviderRateLimitState(clientMeta.providerId, clientMeta.apiKey);
                  if (rlState.limited) {
                    const waitSec = Math.max(1, Math.ceil(rlState.remainingMs / 1000));
                    throw Object.assign(
                      new Error(
                        `Rate limited by ${clientMeta.providerName}. Wait ${waitSec}s or switch model.`
                      ),
                      { status: 429 }
                    );
                  }
                }

                const releaseSlot = await acquireProviderSlot(clientMeta.providerId, {
                  maxConcurrency: clientMeta.maxConcurrency,
                  signal: abortCtrl.signal,
                  onWait: () => {
                    send("status", { message: "Waiting for slot" });
                    if (
                      !hasManualPlan &&
                      !currentPlanSteps.some((s) => s.title === "Waiting for slot")
                    ) {
                      currentPlanSteps.push({
                        title: "Waiting for slot",
                        status: "in_progress",
                      });
                      syncPlanToClient(false);
                    }
                  },
                });
                clearWaitingSlotStep();

                try {
                  const reqPayload = buildReqPayload(targetModel);
                  const completion = await clientMeta.client.chat.completions.create(
                    reqPayload,
                    { signal: abortCtrl.signal }
                  );
                  const iterator = completion[Symbol.asyncIterator]();
                  const firstNext = await iterator.next();
                  return {
                    model: targetModel,
                    role,
                    iterator,
                    firstChunk: firstNext.done ? null : firstNext.value,
                    abortController: abortCtrl,
                    releaseSlot,
                  };
                } catch (err) {
                  releaseSlot();
                  throw err;
                }
              };

              const raceFirstToken = (): Promise<StartedStream> =>
                new Promise<StartedStream>((resolve, reject) => {
                  let settled = false;
                  let activeCount = 1;
                  let primaryErr: unknown = null;

                  const win = (started: StartedStream) => {
                    if (settled) {
                      started.abortController.abort();
                      started.releaseSlot();
                      return;
                    }
                    settled = true;
                    cleanupAttemptTimers();
                    if (started.role === "primary") {
                      backupAbort?.abort();
                    } else {
                      attemptAbort.abort();
                    }
                    resolve(started);
                  };

                  const fail = (err: unknown, role: "primary" | "backup") => {
                    if (settled) return;
                    if (role === "primary") {
                      primaryErr = err;
                    } else {
                      backupErr = err;
                    }
                    activeCount -= 1;
                    if (activeCount <= 0) {
                      settled = true;
                      cleanupAttemptTimers();
                      reject(primaryErr ?? err);
                    }
                  };

                  if (hasMoreFallbacks) {
                    primaryTimer = setTimeout(() => {
                      timedOutBeforeFirstToken = true;
                      attemptAbort.abort();
                    }, primaryTimeoutMs);
                  }

                  void startModelFirstChunk(candidateModel, "primary", attemptAbort).then(
                    win,
                    (err) => {
                      if (hedgeTimer) {
                        clearTimeout(hedgeTimer);
                        hedgeTimer = null;
                      }
                      fail(err, "primary");
                    }
                  );

                  if (canHedge && nextCandidate) {
                    hedgeTimer = setTimeout(() => {
                      if (settled || request.signal.aborted) return;
                      activeCount += 1;
                      backupAbort = new AbortController();
                      const backupMeta = liveCatalogById.get(nextCandidate);
                      const backupLabel = (backupMeta?.name || nextCandidate).replace(
                        "::",
                        " / "
                      );
                      send("status", {
                        message: `Model slow (>${Math.round(desktopHedgeDelayMs / 1000)}s) · Racing ${backupLabel} in parallel...`,
                        fromModel: candidateModel,
                        toModel: nextCandidate,
                      });
                      backupTimer = setTimeout(() => {
                        backupTimedOut = true;
                        backupAbort?.abort();
                      }, backupTimeoutMs);
                      void startModelFirstChunk(nextCandidate, "backup", backupAbort).then(
                        win,
                        (err) => fail(err, "backup")
                      );
                    }, desktopHedgeDelayMs);
                  }
                });

              let activeWinner: StartedStream | null = null;
              try {
                const winner = await raceFirstToken();
                activeWinner = winner;
                winningModel = winner.model;
                modelUsed = winningModel;
                let reportedResolvedModel = false;
                if (winner.role === "backup" || mIdx > 0 || fallbackFrom) {
                  fallbackFrom = fallbackFrom || candidates[0];
                  send("meta", {
                    conversationId: activeConversationId,
                    model: modelUsed,
                    fallbackFrom,
                  });
                }

                const processChunk = (
                  chunk: OpenAI.Chat.Completions.ChatCompletionChunk
                ): "continue" | "break" => {
                  if (request.signal.aborted) return "break";

                  // Guard against upstream router ("auto") silently picking a safety-classifier, roleplay/KoboldCPP, or non-agent model
                  if (
                    typeof chunk.model === "string" &&
                    isNonAgentOrLowQualityModel(chunk.model.trim())
                  ) {
                    nonAgentModelReason = `non_agent_model:${chunk.model.trim()}`;
                    winner.abortController.abort();
                    return "break";
                  }

                  // When an alias (e.g. auto/kilo-auto/free-router) resolves to a real upstream model, report it live
                  if (
                    !reportedResolvedModel &&
                    typeof chunk.model === "string" &&
                    chunk.model.trim() &&
                    (winningModel === "auto" ||
                      winningModel.startsWith("auto:") ||
                      winningModel === "kilo-auto" ||
                      winningModel === "free-router")
                  ) {
                    reportedResolvedModel = true;
                    modelUsed = chunk.model.trim();
                    send("meta", {
                      conversationId: activeConversationId,
                      model: modelUsed,
                      ...(fallbackFrom ? { fallbackFrom } : {}),
                    });
                  }

                  const choice = chunk.choices?.[0];
                  if (!choice) return "continue";

                  if (choice.delta?.content && toolCallMap.size === 0) {
                    const visibleChunk = sanitizer.push(choice.delta.content);
                    if (visibleChunk) {
                      if (currentPlanSteps.length > 0) {
                        const lastStep = currentPlanSteps[currentPlanSteps.length - 1];
                        if (
                          lastStep &&
                          lastStep.title !== "Drafting response" &&
                          lastStep.title !== "Summarize & respond"
                        ) {
                          if (!hasManualPlan) {
                            markAutoActiveStepsDone();
                          }
                          currentPlanSteps.push({
                            title: "Drafting response",
                            status: "in_progress",
                          });
                          syncPlanToClient(currentPlanSteps.length >= 3);
                        }
                      }
                      if (!stepText && assistantText.trim()) {
                        // Never concatenate stale prior-step draft text onto a fresh response step
                        assistantText = "";
                        send("replace_text", { text: "" });
                      }
                      stepText += visibleChunk;
                      assistantText += visibleChunk;
                      send("delta", { text: visibleChunk });
                    }

                    // Live mid-stream guard: abort runaway self-talk monologue loops immediately
                    if (sanitizer.visibleText.length >= 180) {
                      const loopCheck = detectMonologueLoop(sanitizer.visibleText);
                      if (loopCheck.isLoop) {
                        monologueLoopReason = loopCheck.reason || "monologue_loop";
                        winner.abortController.abort();
                        return "break";
                      }
                    }
                  }

                  if (choice.delta?.tool_calls) {
                    if (!rolledBackForToolCall) {
                      rolledBackForToolCall = true;
                      if (assistantText !== assistantTextBeforeAttempt) {
                        assistantText = assistantTextBeforeAttempt;
                        stepText = "";
                        send("replace_text", { text: assistantText });
                      }
                      if (
                        !hasManualPlan &&
                        currentPlanSteps[currentPlanSteps.length - 1]?.title === "Drafting response"
                      ) {
                        currentPlanSteps.pop();
                        syncPlanToClient(false);
                      }
                    }
                    for (const tc of choice.delta.tool_calls) {
                      const existing = toolCallMap.get(tc.index) ?? {
                        id: tc.id || `tc_${randomUUID()}`,
                        name: "",
                        arguments: "",
                      };
                      if (tc.id) existing.id = tc.id;
                      if (tc.function?.name) existing.name += tc.function.name;
                      if (tc.function?.arguments) existing.arguments += tc.function.arguments;
                      toolCallMap.set(tc.index, existing);
                    }
                  }
                  return "continue";
                };

                try {
                  if (winner.firstChunk) {
                    const action = processChunk(winner.firstChunk);
                    if (action === "continue") {
                      while (true) {
                        const next = await winner.iterator.next();
                        if (next.done) break;
                        if (processChunk(next.value) === "break") break;
                      }
                    }
                  }
                } finally {
                  winner.releaseSlot();
                  activeWinner = null;
                }

                // Flush remaining buffered non-tag characters (only when no tool call in step)
                if (!monologueLoopReason && !request.signal.aborted && toolCallMap.size === 0) {
                  const flushed = sanitizer.flush();
                  if (flushed) {
                    if (currentPlanSteps.length > 0) {
                      const lastStep = currentPlanSteps[currentPlanSteps.length - 1];
                      if (
                        lastStep &&
                        lastStep.title !== "Drafting response" &&
                        lastStep.title !== "Summarize & respond"
                      ) {
                        if (!hasManualPlan) {
                          markAutoActiveStepsDone();
                        }
                        currentPlanSteps.push({
                          title: "Drafting response",
                          status: "in_progress",
                        });
                        syncPlanToClient(currentPlanSteps.length >= 3);
                      }
                    }
                    if (!stepText && assistantText.trim()) {
                      assistantText = "";
                      send("replace_text", { text: "" });
                    }
                    stepText += flushed;
                    assistantText += flushed;
                    send("delta", { text: flushed });
                  }
                }

                stepAcpNativeToolRejected = sanitizer.rawText.includes(
                  ACP_NATIVE_TOOL_REJECTED_MARKER
                );

                // Fallback XML / JSON tool-call recovery:
                // If model emitted `<tool_call><function=write_file>...` as text, parse & execute it cleanly!
                // Never run XML tool recovery on final wrap-up step (which is strictly tool-free).
                if (!isFinalWrapUpStep && !monologueLoopReason && toolCallMap.size === 0 && sanitizer.rawText) {
                  const recoveredCalls = extractFallbackToolCalls(
                    sanitizer.rawText,
                    (i) => `xml_${randomUUID().slice(0, 8)}_${i}`
                  );
                  for (let rIdx = 0; rIdx < recoveredCalls.length; rIdx++) {
                    toolCallMap.set(rIdx, recoveredCalls[rIdx]);
                  }
                  const recoveredDraftSig = computeDraftSignature(sanitizer.visibleText);
                  const preserveRecoveredText =
                    recoveredCalls.every((c) => c.name === "ask_user") ||
                    isSubstantiveReplyWithPlanOnly(recoveredCalls, sanitizer.visibleText) ||
                    Boolean(recoveredDraftSig && recoveredDraftSig === lastDraftSignature);
                  if (recoveredCalls.length > 0 && !preserveRecoveredText) {
                    if (assistantText !== "") {
                      assistantText = "";
                      stepText = "";
                      send("replace_text", { text: "" });
                    }
                    if (
                      currentPlanSteps[currentPlanSteps.length - 1]?.title === "Drafting response"
                    ) {
                      currentPlanSteps.pop();
                      syncPlanToClient(false);
                    }
                  }
                }

                // Post-stream check for monologue loop or safety-classifier output if no tool calls were produced
                if (!monologueLoopReason && toolCallMap.size === 0) {
                  const finalLoop = detectMonologueLoop(sanitizer.visibleText);
                  if (finalLoop.isLoop) {
                    monologueLoopReason = finalLoop.reason || "monologue_loop";
                  }
                }
                if (
                  !nonAgentModelReason &&
                  toolCallMap.size === 0 &&
                  /^\s*Safety:\s*(?:Safe|Unsafe)\b/i.test(stepText.trim())
                ) {
                  nonAgentModelReason = "guard_classifier_output";
                }

                if (monologueLoopReason) {
                  throw new Error(`Model monologue loop detected (${monologueLoopReason})`);
                }
                if (nonAgentModelReason) {
                  throw new Error(`Non-agent classifier model rejected (${nonAgentModelReason})`);
                }

                if (
                  !request.signal.aborted &&
                  !stepText.trim() &&
                  toolCallMap.size === 0 &&
                  hasMoreFallbacks
                ) {
                  throw new Error("Empty response from model");
                }

                completionOk = true;
                stickyWorkingModel = winningModel;
                clearModelCooldown(winningModel);
                const winClientMeta = getClientForModel(winningModel);
                clearProviderRateLimit(winClientMeta.providerId, winClientMeta.apiKey);
                if (modelUsed && modelUsed !== winningModel) {
                  clearModelCooldown(modelUsed);
                }
                return;
              } catch (err) {
                lastErr = timedOutBeforeFirstToken
                  ? new Error(`Model ${winningModel} timed out waiting for first token`)
                  : err;
                if (request.signal.aborted) return;

                // Roll back any leaked/partial text emitted during the failed or looping attempt
                if (assistantText !== assistantTextBeforeAttempt) {
                  assistantText = assistantTextBeforeAttempt;
                  stepText = "";
                  send("replace_text", { text: assistantText });
                }
                toolCallMap.clear();

                // If parallel hedged backup also failed during attempt 0, put it on cooldown and skip double-trying it
                if (nextCandidate && (backupErr !== null || backupTimedOut)) {
                  const backupInfo = isRateLimitOrRetryableError(backupErr);
                  if (backupTimedOut || backupInfo.retryable) {
                    markModelTemporarilyUnavailable(
                      nextCandidate,
                      backupInfo.rateLimited ? 60_000 : 90_000
                    );
                  }
                  skippedAfterHedge.add(nextCandidate);
                }

                const followUpCandidate =
                  candidates.slice(mIdx + 1).find((id) => !skippedAfterHedge.has(id)) ?? null;
                const hasFollowUp = followUpCandidate !== null;

                const errMsg =
                  lastErr instanceof Error ? lastErr.message.toLowerCase() : "";

                const errStatus =
                  typeof lastErr === "object" && lastErr !== null && "status" in lastErr
                    ? Number((lastErr as { status?: unknown }).status)
                    : undefined;

                // If a model entered a self-talk monologue loop or resolved to a safety classifier / roleplay model, switch immediately to next healthy model
                if (monologueLoopReason || nonAgentModelReason) {
                  markModelTemporarilyUnavailable(winningModel, 90_000);
                  if (modelUsed && modelUsed !== winningModel) {
                    markModelTemporarilyUnavailable(modelUsed, 90_000);
                  }
                  if (nonAgentModelReason?.startsWith("non_agent_model:")) {
                    const rejectedResolved = nonAgentModelReason.slice("non_agent_model:".length).trim();
                    if (rejectedResolved) {
                      markModelTemporarilyUnavailable(rejectedResolved, 90_000);
                    }
                  }
                  if (hasFollowUp && followUpCandidate) {
                    const nextLabel =
                      liveCatalogById.get(followUpCandidate)?.name || followUpCandidate;
                    send("status", {
                      message: nonAgentModelReason
                        ? `Bypassed safety classifier · Switching to ${nextLabel}...`
                        : `Model looped internally · Auto-switching to ${nextLabel}...`,
                      fromModel: winningModel,
                      toModel: followUpCandidate,
                    });
                    omitToolsForRetry = false;
                    omitReasoningForRetry = true;
                    coreToolsOnlyRetry = false;
                    continue;
                  }
                  // Last model in chain: retry once without reasoning_effort
                  if (!omitReasoningForRetry) {
                    omitReasoningForRetry = true;
                    mIdx -= 1;
                    continue;
                  }
                  return;
                }

                // If a model rejects `reasoning_effort` with HTTP 400, retry the same model once without `reasoning_effort`
                if (
                  errStatus === 400 &&
                  !omitReasoningForRetry &&
                  liveCatalogById.get(winningModel)?.supportsReasoning
                ) {
                  omitReasoningForRetry = true;
                  mIdx -= 1;
                  continue;
                }

                // If a provider rejects MCP tool schemas with HTTP 400, retry once with core built-in tools only
                if (
                  errStatus === 400 &&
                  !coreToolsOnlyRetry &&
                  mcpBindings.length > 0
                ) {
                  coreToolsOnlyRetry = true;
                  mIdx -= 1;
                  continue;
                }

                // If a model rejects tool definitions (vision or chat-only model), retry THAT model without tools
                if (
                  !omitToolsForRetry &&
                  (errMsg.includes("lacks tool") ||
                    (hasImageAttachments &&
                      (errMsg.includes("tool") || errMsg.includes("function"))))
                ) {
                  omitToolsForRetry = true;
                  mIdx -= 1;
                  continue;
                }

                const lacksVision =
                  errMsg.includes("lacks vision") ||
                  errMsg.includes("vision") ||
                  errMsg.includes("image") ||
                  errMsg.includes("multimodal");

                const info = isRateLimitOrRetryableError(lastErr);
                const failedMeta = getClientForModel(winningModel);
                const isHardQuotaError =
                  /\b(individual quota reached|quota(?:\s+has\s+been)?\s+(?:reached|exceeded|exhausted)|out of quota|no quota|model quota|usage limit|credit balance|upgrade your subscription|limit reached for this model)\b/i.test(
                    errMsg
                  );
                const isPerModelAntigravityQuota =
                  winningModel.startsWith("antigravity::") && (info.rateLimited || isHardQuotaError);

                // For transient rate-limit / gateway errors (NOT hard quota exhaustion), retry the user's
                // chosen model ONCE after a short 2.2s backoff before failing over so marathon turns don't break.
                if (
                  !isHardQuotaError &&
                  (info.retryable || info.rateLimited || timedOutBeforeFirstToken) &&
                  !transientRetriedModels.has(winningModel) &&
                  !request.signal.aborted
                ) {
                  transientRetriedModels.add(winningModel);
                  const retryWaitMs = Math.min(3_000, Math.max(1_500, info.retryAfterMs ?? 2_200));
                  send("status", {
                    message: `Transient ${info.rateLimited ? "rate limit" : "gateway hiccup"} · retrying ${(liveCatalogById.get(winningModel)?.name || winningModel).replace("::", " / ")}...`,
                  });
                  await new Promise((r) => setTimeout(r, retryWaitMs));
                  mIdx -= 1;
                  continue;
                }

                if (info.rateLimited && !isPerModelAntigravityQuota) {
                  recordProviderRateLimit(
                    failedMeta.providerId,
                    failedMeta.apiKey,
                    info.retryAfterMs
                  );
                }
                if (timedOutBeforeFirstToken || info.retryable || isHardQuotaError) {
                  markModelTemporarilyUnavailable(
                    winningModel,
                    isHardQuotaError ? 300_000 : info.rateLimited ? 60_000 : 90_000
                  );
                  // If an Antigravity Claude model hits hard quota, also cool down sibling Claude variants so failover jumps directly to Gemini
                  if (isPerModelAntigravityQuota && isHardQuotaError && /claude/i.test(winningModel)) {
                    for (const cid of candidates) {
                      if (cid !== winningModel && cid.startsWith("antigravity::") && /claude/i.test(cid)) {
                        markModelTemporarilyUnavailable(cid, 300_000);
                      }
                    }
                  }
                }

                if (
                  (!info.retryable && !lacksVision && !timedOutBeforeFirstToken && !isHardQuotaError) ||
                  !hasFollowUp
                ) {
                  return;
                }

                // Notify user cleanly in real-time while seamlessly switching to the next healthy model
                if (followUpCandidate) {
                  const rawMeta = liveCatalogById.get(followUpCandidate);
                  const followMeta = getClientForModel(followUpCandidate);
                  const nextLabel = (rawMeta?.name || followUpCandidate).replace("::", " / ");
                  const failedLabel = (liveCatalogById.get(winningModel)?.name || winningModel).replace("::", " / ");
                  const statusNote = isHardQuotaError
                    ? `${failedLabel} quota reached · auto-switched to ${nextLabel}`
                    : info.rateLimited
                      ? `Rate limited · switched to ${nextLabel} (${followMeta.providerName})`
                      : timedOutBeforeFirstToken
                        ? `Slow response · switched to ${nextLabel}`
                        : `Busy · switched to ${nextLabel}`;
                  send("status", {
                    message: statusNote,
                    fromModel: winningModel,
                    toModel: followUpCandidate,
                    rateLimited: info.rateLimited,
                  });
                  if (info.rateLimited && !hasManualPlan && currentPlanSteps.length < 12) {
                    const existingIdx = currentPlanSteps.findIndex((s) =>
                      s.title.startsWith("Rate limited ·")
                    );
                    if (existingIdx >= 0) {
                      currentPlanSteps[existingIdx] = { title: statusNote, status: "done" };
                    } else {
                      currentPlanSteps.push({ title: statusNote, status: "done" });
                    }
                    syncPlanToClient(true);
                  }
                }

                omitToolsForRetry = isFinalWrapUpStep;
                omitReasoningForRetry = false;
                coreToolsOnlyRetry = false;
              } finally {
                activeWinner?.releaseSlot();
                activeWinner = null;
                clearWaitingSlotStep();
                cleanupAttemptTimers();
                request.signal.removeEventListener("abort", onParentAbort);
              }
            }
          };

          await runCandidateChain(modelChain);

          // Wave 2 Automatic Recovery (Auto mode only — never silently switch in manual mode)
          if (!isExplicitModelSelection && !completionOk && !request.signal.aborted && lastErr) {
            const firstWaveInfo = isRateLimitOrRetryableError(lastErr);
            if (firstWaveInfo.rateLimited || firstWaveInfo.retryable) {
              send("status", {
                message: "Providers momentarily busy · Auto-switching in 1.5s...",
                rateLimited: true,
              });
              await abortableSleep(1500, request.signal);
              if (!request.signal.aborted) {
                const refreshed = await fetchLiveModels(true);
                const wave2Chain = hasImageAttachments
                  ? ["auto", "nemotron-3.5-super-vl"]
                  : resolveModelChain("balanced", refreshed.models).slice(0, 6);
                omitToolsForRetry = isFinalWrapUpStep;
                omitReasoningForRetry = false;
                coreToolsOnlyRetry = true;
                fallbackFrom = fallbackFrom || modelChain[0];
                send("status", {
                  message: `Retrying automatically with ${wave2Chain[0] || "auto"}...`,
                  toModel: wave2Chain[0] || "auto",
                  rateLimited: true,
                });
                await runCandidateChain(wave2Chain);
              }
            }
          }

          if (!completionOk && lastErr) throw lastErr;
          if (request.signal.aborted) break;

          const calls = normalizeToolCalls(Array.from(toolCallMap.values()));
          if (isFinalWrapUpStep) {
            exitedByLimit = true;
            break;
          }

          // Autonomous Self-Heal Verification Gate:
          // If the agent edited local code files and is about to finish without running verification,
          // automatically verify the project and bounce back into the loop to self-fix any errors!
          if (
            calls.length === 0 &&
            hadFileEdits &&
            !hadVerification &&
            !autoVerifyTriggered &&
            canUseLocalFs &&
            !isPlanMode
          ) {
            autoVerifyTriggered = true;
            const touchedPaths = collectedToolItems
              .filter((t): t is FileProposal => t.kind === "write_file" && t.status !== "rejected")
              .map((t) => t.path);
            const autoVer = await runProjectVerification(currentLocalCwd, "auto", {
              touchedPaths,
            });
            const noVerifierAvailable = /no recognized package manager\/test runner/i.test(
              autoVer.output || ""
            );
            if (noVerifierAvailable) {
              hadVerification = true;
              break;
            }

            send("tool_call", { name: "run_verification", path: "auto (self-check)" });
            const verReq: CommandRequest = {
              id: `autover_${randomUUID().slice(0, 8)}`,
              kind: "run_command",
              command: autoVer.command || "verify:auto",
              allowed: true,
              output: autoVer.output,
              exitCode: autoVer.exitCode,
              status: "executed",
            };
            collectedToolItems.push(verReq);
            send("command_request", { ...verReq, cwd: currentLocalCwd });

            if (autoVer.exitCode === 0) {
              hadVerification = true;
              break;
            }

            // Verification failed — roll back pre-fix draft text & feed errors back into the loop
            if (assistantText !== assistantTextBeforeStep) {
              assistantText = assistantTextBeforeStep;
              send("replace_text", { text: assistantText });
            }
            if (
              !hasManualPlan &&
              currentPlanSteps[currentPlanSteps.length - 1]?.title === "Drafting response"
            ) {
              currentPlanSteps.pop();
              syncPlanToClient(false);
            }
            chatMessages.push({
              role: "assistant",
              content: stepText || "Applied code changes.",
            });
            chatMessages.push({
              role: "system",
              content: `<autonomous_verification_failed command="${autoVer.command}" exitCode="${autoVer.exitCode}">\nAutomatic project verification detected real errors after your edits. Do NOT report completion yet — read the exact errors below, fix ALL of them cleanly with edit_file, and re-run run_verification until exit code is 0:\n\n${(autoVer.output || "").slice(0, 5000)}\n</autonomous_verification_failed>`,
            });
            continue;
          }

          // No-Tool Action Hallucination Guard:
          // Prevent models from falsely claiming "Selesai. 5 pesan terkirim" or inventing old-turn results
          // without actually calling a tool in this turn!
          if (
            calls.length === 0 &&
            !hadActionToolCall &&
            !noToolGuardTriggered &&
            !isPlanMode
          ) {
            const trimmedStep = stepText.trim();
            const falseCompletionClaim =
              /\b(selesai\.|terkirim|sudah dikirim|berhasil dikirim|sudah dibuka|sudah diputar|telah dikirim|masih ada \d+ kontak|sent successfully|has been sent)\b/i.test(
                trimmedStep
              );
            const isHonestNegativeOrQuestionReply =
              /\?$/.test(trimmedStep) ||
              /^(?:\*\*)?(?:tidak|belum|maaf|gambarnya belum|file(?:nya)? belum)/i.test(trimmedStep);
            const desktopSilentSkip =
              isDesktopControlTurn &&
              !NON_DESKTOP_RESEARCH_OR_INFO_RE.test(message) &&
              trimmedStep.length > 0 &&
              !isHonestNegativeOrQuestionReply;

            if (falseCompletionClaim || desktopSilentSkip) {
              noToolGuardTriggered = true;
              assistantText = "";
              send("replace_text", { text: "" });
              chatMessages.push({
                role: "assistant",
                content: trimmedStep,
              });
              chatMessages.push({
                role: "system",
                content:
                  "<no_tool_hallucination_guard>\nYou did NOT invoke any real tool in this turn yet, so you MUST NOT claim the action was completed or repeat old conversation status. Invoke the appropriate tool (e.g. control_app, inspect_app_ui, scrape_url, edit_file) NOW with verified parameters.\n</no_tool_hallucination_guard>",
              });
              continue;
            }
          }

          if (
            calls.length === 0 &&
            isActiveDesktopContext &&
            !isFinalWrapUpStep &&
            !computerUseTutorialNudged &&
            !hadMouseOrTypeAction &&
            !computerUseGuard.isHalted().halted &&
            looksLikePrematureManualTutorial(stepText)
          ) {
            computerUseTutorialNudged = true;
            assistantText = assistantTextBeforeStep;
            send("replace_text", { text: assistantText });
            chatMessages.push({
              role: "assistant",
              content: stepText.trim(),
            });
            chatMessages.push({
              role: "system",
              content:
                "EXECUTION REQUIRED: Do NOT give manual instructions to the user. You already have /control-device authorization — immediately invoke control_app(action='mouse_sequence' | 'mouse_click' | 'type_text') using the x_pct/y_pct coordinates you found, then verify and reply in the user's language.",
            });
            continue;
          }

          if (
            calls.length === 0 &&
            !isPlanMode &&
            !isFinalWrapUpStep &&
            !passiveDeferralNudged &&
            step < 8 &&
            looksLikePassiveDeferral(stepText, message)
          ) {
            passiveDeferralNudged = true;
            assistantText = assistantTextBeforeStep;
            send("replace_text", { text: assistantText });
            chatMessages.push({
              role: "assistant",
              content: stepText.trim(),
            });
            chatMessages.push({
              role: "system",
              content:
                "<proactive_follow_through>\nDo NOT stop early to offer 'Jika Anda mau, saya bisa mencari artikel aslinya...', list unopened domains under 'Domain yang perlu dicek' / 'Domains to check', or say 'saya belum membuka artikelnya'. The user ALREADY asked for this result/link in this turn. Immediately call `web_search` (e.g. `site:<domain> \"exact name\"` for each listed domain) or `scrape_url` right now to fetch the real direct article URLs and verify their contents, then present the final answer with clickable `[domain](https://...)` links.\n</proactive_follow_through>",
            });
            continue;
          }

          if (
            calls.length === 0 &&
            !isPlanMode &&
            !isFinalWrapUpStep &&
            acpNativeToolRecoveries < 2 &&
            stepAcpNativeToolRejected
          ) {
            acpNativeToolRecoveries += 1;
            assistantText = assistantTextBeforeStep;
            send("replace_text", { text: assistantText });
            chatMessages.push({
              role: "system",
              content:
                "<acp_native_tool_recovery>\nCRITICAL: Your previous attempt streamed an intro sentence and then tried to call a native Antigravity/host tool, which was REJECTED in Bitter AI headless bridge mode and cancelled your turn!\nNEVER invoke native host tools and NEVER write an intro sentence before a tool call. Output ONLY raw Bitter AI XML starting immediately at character 1:\n<tool_call><function=TOOL_NAME><parameter=PARAM_NAME>VALUE</parameter></function></tool_call>\nFor example, to create a file, start immediately with `<tool_call><function=write_file><parameter=path>index.html</parameter><parameter=content>...</parameter></function></tool_call>` right now.\n</acp_native_tool_recovery>",
            });
            continue;
          }

          if (
            calls.length === 0 &&
            canUseLocalFs &&
            !isPlanMode &&
            !isFinalWrapUpStep &&
            !unfulfilledAnnouncementNudged &&
            toolsUsed.length === 0 &&
            step < 4 &&
            looksLikeUnfulfilledActionAnnouncement(stepText, message)
          ) {
            unfulfilledAnnouncementNudged = true;
            assistantText = assistantTextBeforeStep;
            send("replace_text", { text: assistantText });
            chatMessages.push({
              role: "assistant",
              content: stepText.trim(),
            });
            const isCliXmlBridgeModel =
              /^(?:antigravity|gemini-cli|claude-cli|codex-cli)::/i.test(modelUsed || "");
            chatMessages.push({
              role: "system",
              content: isCliXmlBridgeModel
                ? "<proactive_follow_through>\nYou announced what you are about to create/do without emitting any Bitter AI XML `<tool_call>` block. Do NOT stop with narration alone and NEVER call native host tools — start your next output IMMEDIATELY at character 1 with `<tool_call><function=write_file><parameter=path>...</parameter><parameter=content>...</parameter></function></tool_call>` (or `generate_image`/`edit_file`/`preview_web`) to actually build and verify the files on disk in this SAME turn.\n</proactive_follow_through>"
                : "<proactive_follow_through>\nYou announced what you are about to create/do without executing any tool calls (`write_file`, `edit_file`, `generate_image`, `run_command`). Do NOT stop with narration alone — immediately invoke the required declared tools right now to actually write the files to disk and verify them via `preview_web` / `run_verification` in this SAME turn.\n</proactive_follow_through>",
            });
            continue;
          }

          if (
            calls.length === 0 &&
            canUseLocalFs &&
            !groundingCheckTriggered &&
            !isPlanMode &&
            stepText.trim().length > 0
          ) {
            const verification = verifyResponseFilePaths(stepText, currentLocalCwd);
            if (verification.unverifiedPaths.length > 0) {
              groundingCheckTriggered = true;
              assistantText = assistantTextBeforeStep;
              send("replace_text", { text: assistantText });
              chatMessages.push({
                role: "assistant",
                content: stepText,
              });
              chatMessages.push({
                role: "system",
                content: `<grounding_verification_failed>\nYour draft cited file paths that do NOT exist under ${currentLocalCwd}: ${verification.unverifiedPaths.join(", ")}. Never invent or guess file paths. Inspect real workspace files using list_files, find_by_name, grep_search, or read_file, or rewrite your answer without fabricated paths.\n</grounding_verification_failed>`,
              });
              continue;
            }
          }

          if (calls.length === 0) break;

          // Anti-Infinite-Loop Guard:
          // 1. If the model emitted a substantive final answer alongside ONLY `update_plan`,
          //    preserve the answer, apply the plan update, and exit cleanly without wiping/rewriting.
          // 2. If the model repeated an identical long draft across steps while still calling tools,
          //    preserve the draft and stop looping immediately.
          const preserveFinalWithPlanOnly = isSubstantiveReplyWithPlanOnly(calls, stepText);
          const stepDraftSig = computeDraftSignature(stepText);
          const repeatedIdenticalDraft = Boolean(
            stepDraftSig && stepDraftSig === lastDraftSignature
          );
          if (repeatedIdenticalDraft) {
            if (!assistantText.trim() && stepText.trim()) {
              assistantText = stepText.trim();
              send("replace_text", { text: assistantText });
            }
            break;
          }
          if (stepDraftSig) {
            lastDraftSignature = stepDraftSig;
          }

          // Strip any text emitted alongside tool invocations so intermediate steps never stack into duplicate replies
          if (!calls.every((c) => c.name === "ask_user") && !preserveFinalWithPlanOnly) {
            if (assistantText !== assistantTextBeforeStep) {
              assistantText = assistantTextBeforeStep;
              send("replace_text", { text: assistantText });
            }
            if (
              !hasManualPlan &&
              currentPlanSteps[currentPlanSteps.length - 1]?.title === "Drafting response"
            ) {
              currentPlanSteps.pop();
              syncPlanToClient(false);
            }
          }

          chatMessages.push({
            role: "assistant",
            content: stepText || null,
            tool_calls: calls.map((c) => ({
              id: c.id,
              type: "function",
              function: { name: c.name, arguments: c.arguments },
            })),
          });

          const turnDirectVisionImages: Array<{ label: string; dataUrl: string }> = [];

          let emittedInteractiveAskUser = false;
          let blockedCallsInStep = 0;

          // Parallel pre-execution for independent read-only async I/O batches (MCP reads, web_search, scrape_url)
          // so batched multi-tool turns run concurrently (3x-6x faster) while preserving exact deterministic order.
          const READONLY_MCP_TOOL_RE =
            /^mcp__[^_]+__(?:ping|list_|get_|read_|search_|recall_|find_|check_|script_grep|gc_scan|dump_|decode_)/i;
          const preExecutedWebSearch = new Map<
            string,
            Awaited<ReturnType<typeof runWebSearch>>
          >();
          const preExecutedScrapeUrl = new Map<
            string,
            Awaited<ReturnType<typeof scrapeWebUrl>>
          >();
          const preExecutedMcp = new Map<
            string,
            Awaited<ReturnType<typeof callMcpServerTool>>
          >();
          const preExecutedGenerateImage = new Map<
            string,
            Awaited<ReturnType<typeof generateVisualAsset>>
          >();

          if (calls.length >= 2) {
            const seenBatchKeys = new Set<string>();
            const seenImageSavePaths = new Set<string>();
            const parallelTasks: Array<() => Promise<void>> = [];
            for (const c of calls) {
              const dedupKey = `${c.name}::${c.arguments || "{}"}`;
              if (seenBatchKeys.has(dedupKey)) continue;
              let cArgs: Record<string, unknown> = {};
              try {
                cArgs = c.arguments ? JSON.parse(c.arguments) : {};
              } catch {
                cArgs = {};
              }
              if (c.name === "web_search") {
                const q = String(cArgs.query ?? "").trim();
                const maxResults =
                  typeof cArgs.max_results === "number" ? cArgs.max_results : 8;
                const rawSrc = String(cArgs.source ?? "all").toLowerCase().trim();
                const vSrc: VaneSearchSource =
                  rawSrc === "web" ||
                  rawSrc === "social" ||
                  rawSrc === "academic" ||
                  rawSrc === "discussions" ||
                  rawSrc === "code" ||
                  rawSrc === "news"
                    ? rawSrc
                    : "all";
                seenBatchKeys.add(dedupKey);
                parallelTasks.push(async () => {
                  preExecutedWebSearch.set(c.id, await runWebSearch(q, maxResults, vSrc));
                });
              } else if (c.name === "scrape_url") {
                const targetUrl = String(cArgs.url ?? "").trim();
                const rawMode = String(cArgs.mode ?? "markdown");
                const mode: "markdown" | "links" | "raw" | "structured" =
                  rawMode === "links" || rawMode === "raw" || rawMode === "structured"
                    ? rawMode
                    : "markdown";
                seenBatchKeys.add(dedupKey);
                parallelTasks.push(async () => {
                  preExecutedScrapeUrl.set(c.id, await scrapeWebUrl(targetUrl, mode));
                });
              } else if (c.name === "generate_image" && canUseLocalFs) {
                const imgPrompt = String(cArgs.prompt ?? "").trim();
                const imgSavePath = typeof cArgs.save_path === "string" ? cArgs.save_path.trim() : "";
                const resolvedSaveKey = imgSavePath
                  ? resolveLocalPath(imgSavePath, currentLocalCwd).toLowerCase()
                  : `auto_${c.id}`;
                if (imgPrompt && !seenImageSavePaths.has(resolvedSaveKey)) {
                  seenImageSavePaths.add(resolvedSaveKey);
                  seenBatchKeys.add(dedupKey);
                  const aspectRatio =
                    cArgs.aspect_ratio === "16:9" ||
                    cArgs.aspect_ratio === "4:3" ||
                    cArgs.aspect_ratio === "1:1" ||
                    cArgs.aspect_ratio === "3:4" ||
                    cArgs.aspect_ratio === "9:16"
                      ? cArgs.aspect_ratio
                      : "16:9";
                  const style =
                    cArgs.style === "editorial" ||
                    cArgs.style === "monochrome" ||
                    cArgs.style === "minimal" ||
                    cArgs.style === "photorealistic" ||
                    cArgs.style === "illustration"
                      ? cArgs.style
                      : undefined;
                  const embedDataUrl = Boolean(cArgs.embed_data_url);
                  parallelTasks.push(async () => {
                    preExecutedGenerateImage.set(
                      c.id,
                      await generateVisualAsset({
                        prompt: imgPrompt,
                        cwd: currentLocalCwd,
                        savePath: imgSavePath || undefined,
                        aspectRatio,
                        style,
                        embedDataUrl,
                      })
                    );
                  });
                }
              } else if (mcpBindingMap.has(c.name) && READONLY_MCP_TOOL_RE.test(c.name)) {
                const binding = mcpBindingMap.get(c.name)!;
                seenBatchKeys.add(dedupKey);
                parallelTasks.push(async () => {
                  preExecutedMcp.set(
                    c.id,
                    await callMcpServerTool(
                      binding.server,
                      binding.tool.name,
                      cArgs,
                      binding.tool.inputSchema
                    )
                  );
                });
              }
            }
            if (parallelTasks.length >= 2) {
              const CONCURRENCY = 6;
              for (let i = 0; i < parallelTasks.length; i += CONCURRENCY) {
                if (request.signal.aborted) break;
                await Promise.all(parallelTasks.slice(i, i + CONCURRENCY).map((fn) => fn()));
              }
            }
          }

          for (const call of calls) {
            if (ACTION_GUARD_TOOLS.has(call.name)) {
              hadActionToolCall = true;
            }
            let args: Record<string, unknown> = {};
            try {
              args = call.arguments ? JSON.parse(call.arguments) : {};
            } catch {
              args = {};
            }

            const resolvedLoopPath =
              canUseLocalFs && typeof args.path === "string" && args.path.trim()
                ? resolveLocalPath(args.path, currentLocalCwd)
                : typeof args.path === "string"
                  ? args.path
                  : undefined;
            const loopCheck = loopBreaker.checkAndRecord(
              call.name,
              call.arguments || "{}",
              resolvedLoopPath
            );
            if (!loopCheck.allowed) {
              blockedCallsInStep += 1;
              send("tool_call", {
                name: call.name,
                path: typeof args.path === "string" ? args.path : "blocked by loop breaker",
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify({
                  blocked: true,
                  reason: loopCheck.reason,
                  error: loopCheck.message,
                }),
              });
              continue;
            }

            trackAutoToolStart(call.name, args);

            if (call.name === "ask_user") {
              const rawQs = Array.isArray(args.questions) ? args.questions : [];
              const normalizedQs: UserQuestionSpec[] = rawQs
                .slice(0, 4)
                .map((q) => {
                  const rec = (q && typeof q === "object" ? q : {}) as Record<string, unknown>;
                  const question = String(rec.question ?? "").trim();
                  const options = Array.isArray(rec.options)
                    ? rec.options
                        .map((o) => String(o ?? "").trim())
                        .filter((o) => o.length > 0 && !/^other\b/i.test(o))
                        .slice(0, 6)
                    : [];
                  const isMultiSelect = Boolean(rec.is_multi_select ?? rec.isMultiSelect);
                  return { question, options, isMultiSelect };
                })
                .filter((q) => q.question.length > 0 && q.options.length >= 2);

              if (normalizedQs.length > 0) {
                const existingIdx = collectedToolItems.findIndex((i) => i.kind === "ask_user");
                const qItem: UserQuestionItem = {
                  id: `ask_${call.id}`,
                  kind: "ask_user",
                  questions: normalizedQs,
                  status: "pending",
                };
                if (existingIdx >= 0) collectedToolItems[existingIdx] = qItem;
                else collectedToolItems.push(qItem);
                send("tool_call", {
                  name: "ask_user",
                  path: normalizedQs[0].question.slice(0, 52),
                });
                send("ask_user", qItem);
                emittedInteractiveAskUser = true;
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: true,
                    displayedInteractiveQuestionDock: true,
                    instruction:
                      "Interactive clickable question dock is now shown above the user's chat input. Give at most 1 short sentence if helpful, then stop and wait for the user to click an option.",
                  }),
                });
              } else {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error: "Provide 1-4 questions each with at least 2 options.",
                  }),
                });
              }
            } else if (call.name === "update_plan") {
              const rawSteps = Array.isArray(args.steps) ? args.steps : [];
              const normalizedSteps: PlanStep[] = rawSteps
                .slice(0, 12)
                .map((s) => {
                  const rec = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
                  const title = String(rec.title ?? "").trim();
                  const st = String(rec.status ?? "pending");
                  const status: PlanStep["status"] = isPlanMode
                    ? "pending"
                    : st === "done" || st === "in_progress" || st === "failed"
                      ? st
                      : "pending";
                  return { title, status };
                })
                .filter((s) => s.title.length > 0);

              if (normalizedSteps.length > 0) {
                hasManualPlan = true;
                currentPlanSteps = normalizedSteps;
                syncPlanToClient(true);
              }

              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify({ ok: true, count: normalizedSteps.length }),
              });
            } else if (call.name === "deep_research") {
              const manualScrapeCount = toolsUsed.filter((t) => t === "scrape_url").length;
              if (manualScrapeCount >= 6 && !args.force) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: true,
                    skippedRedundant: true,
                    message: `You already scraped and verified ${manualScrapeCount} web pages directly in this turn. Synthesize your verified findings now without duplicating deep_research.`,
                  }),
                });
                continue;
              }
              const topic = String(args.topic ?? message).trim();
              const angles = Array.isArray(args.angles)
                ? args.angles.map((a) => String(a ?? "").trim()).filter(Boolean)
                : undefined;
              const rawMode = String(args.mode ?? "").toLowerCase();
              const vaneMode: VaneOptimizationMode | undefined =
                rawMode === "speed" || rawMode === "balanced" || rawMode === "quality"
                  ? rawMode
                  : undefined;
              const validFocus = new Set(["web", "social", "academic", "discussions", "code", "news"]);
              const focusSources = Array.isArray(args.sources)
                ? (args.sources
                    .map((s) => String(s ?? "").toLowerCase().trim())
                    .filter((s) => validFocus.has(s)) as VaneFocusSource[])
                : undefined;
              const maxSources =
                typeof args.max_sources === "number" ? args.max_sources : undefined;
              const depth: 1 | 2 | undefined =
                args.depth === 1 ? 1 : args.depth === 2 ? 2 : undefined;
              const includeLocalDocs = Boolean(args.include_local);
              send("tool_call", {
                name: "deep_research",
                path: topic.slice(0, 64),
              });
              const dr = await runDeepResearch(topic, {
                mode: vaneMode,
                focusSources: focusSources && focusSources.length > 0 ? focusSources : undefined,
                angles,
                maxSources,
                depth,
                localCwd: canUseLocalFs ? currentLocalCwd : undefined,
                includeLocalDocs,
              });
              toolsUsed.push("deep_research");
              if (dr.ok && dr.sources.length > 0) {
                hadDeepResearch = true;
                const researchItem: ResearchSourcesItem = {
                  id: `research_${call.id}`,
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
              }
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(
                  dr.ok
                    ? {
                        ok: true,
                        mode: dr.mode,
                        focusSources: dr.focusSources,
                        sourceCount: dr.sources.length,
                        queriesRun: dr.queriesRun,
                        instruction:
                          "Synthesize a thorough Bitter Vane Deep Research report citing these sources inline with clickable single-bracket markdown links like `[domain](url)` (never `[[1]](url)` and never bare unopened domain lists).",
                        evidence: dr.evidenceBlock,
                      }
                    : { ok: false, error: dr.error || "Deep research returned no sources." }
                ),
              });
            } else if (call.name === "schedule_automation") {
              const name = String(args.name ?? "Scheduled Routine").trim();
              const prompt = String(args.prompt ?? "").trim();
              const intervalMinutes = Number(args.interval_minutes ?? 60);
              if (!prompt) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({ ok: false, error: "prompt is required" }),
                });
              } else {
                const created = createAutomation({
                  name,
                  prompt,
                  intervalMinutes,
                  workspaceCwd: canUseLocalFs ? currentLocalCwd : undefined,
                });
                toolsUsed.push("schedule_automation");
                send("tool_call", {
                  name: "schedule_automation",
                  path: `${created.name} (every ${created.intervalMinutes}m)`,
                });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: true,
                    automation: created,
                    message:
                      "Scheduled routine created and saved. The user can inspect, run now, pause, or delete it anytime from the Automations tab in the left sidebar.",
                  }),
                });
              }
            } else if (call.name === "web_search") {
              const query = String(args.query ?? "").trim();
              const maxResults =
                typeof args.max_results === "number" ? args.max_results : 8;
              const rawSource = String(args.source ?? "all").toLowerCase().trim();
              const vaneSource: VaneSearchSource =
                rawSource === "web" ||
                rawSource === "social" ||
                rawSource === "academic" ||
                rawSource === "discussions" ||
                rawSource === "code" ||
                rawSource === "news"
                  ? rawSource
                  : "all";
              const searchRes =
                preExecutedWebSearch.get(call.id) ??
                (await runWebSearch(query, maxResults, vaneSource));
              send("tool_call", {
                name: "web_search",
                path: vaneSource !== "all" ? `[${vaneSource}] ${query}` : query,
                count: searchRes.results.length,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(searchRes),
              });
            } else if (call.name === "scrape_url") {
              const targetUrl = String(args.url ?? "").trim();
              const rawMode = String(args.mode ?? "markdown");
              const mode: "markdown" | "links" | "raw" | "structured" =
                rawMode === "links" || rawMode === "raw" || rawMode === "structured"
                  ? rawMode
                  : "markdown";
              const scrapeRes =
                preExecutedScrapeUrl.get(call.id) ??
                (await scrapeWebUrl(targetUrl, mode));
              send("tool_call", {
                name: "scrape_url",
                path: scrapeRes.url || targetUrl,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(scrapeRes),
              });
            } else if (call.name === "reverse_image_search") {
              const imageUrl = String(args.image_url ?? "").trim();
              const rawLocalPath = String(args.local_path ?? "").trim();
              const maxResults =
                typeof args.max_results === "number" ? args.max_results : 10;
              let resolvedLocalPath: string | undefined;
              if (rawLocalPath && canUseLocalFs) {
                try {
                  resolvedLocalPath = resolveLocalPath(rawLocalPath, currentLocalCwd);
                } catch {
                  resolvedLocalPath = undefined;
                }
              }
              const attachedImage =
                !imageUrl && !resolvedLocalPath
                  ? attachments.find((a) => a.kind === "image" && typeof a.dataUrl === "string")
                  : undefined;
              const imgSearchRes = await reverseImageSearch({
                imageUrl: imageUrl || undefined,
                localImagePath: resolvedLocalPath,
                imageDataUrl: attachedImage?.dataUrl,
                maxResults,
              });
              toolsUsed.push("reverse_image_search");
              send("tool_call", {
                name: "reverse_image_search",
                path: imageUrl || rawLocalPath || attachedImage?.name || "attached image",
                count: imgSearchRes.matches.length,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(imgSearchRes),
              });
            } else if (call.name === "convert_pdf_to_editable_pptx") {
              const rawInput = String(args.input_pdf ?? "").trim();
              const rawOutput = String(args.output_pptx ?? "").trim();
              if (!canUseLocalFs) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error: "Local desktop mode is required to convert local PDF files to PPTX.",
                  }),
                });
              } else {
                const resolvedIn = resolveLocalPath(rawInput, currentLocalCwd);
                const resolvedOut = resolveLocalPath(
                  rawOutput.endsWith(".pptx") ? rawOutput : `${rawOutput}.pptx`,
                  currentLocalCwd
                );
                const maxPages =
                  typeof args.max_pages === "number" ? args.max_pages : 30;
                const cleanWatermark =
                  typeof args.clean_watermark === "boolean" ? args.clean_watermark : true;
                const convRes = convertPdfToVisualEditablePptx(resolvedIn, resolvedOut, {
                  maxPages,
                  cleanCornerWatermark: cleanWatermark,
                });
                toolsUsed.push("convert_pdf_to_editable_pptx");
                send("tool_call", {
                  name: "convert_pdf_to_editable_pptx",
                  path: convRes.outputPptx || resolvedOut,
                  count: convRes.slidesCount,
                });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify(convRes),
                });
              }
            } else if (call.name === "inspect_image") {
              const rawPath = String(args.path ?? "").trim();
              const question =
                String(args.question ?? "").trim() ||
                "Describe everything visible in this image in detail, including any text, logos, colors, layout, or errors.";
              if (!canUseLocalFs) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    error: "Local filesystem mode is required to read local image files.",
                  }),
                });
              } else {
                const imgRes = readLocalImageAsDataUrl(rawPath, currentLocalCwd);
                send("tool_call", {
                  name: "inspect_image",
                  path: imgRes.resolvedPath,
                });
                if (imgRes.error || !imgRes.dataUrl) {
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      path: imgRes.resolvedPath,
                      error: imgRes.error || "Failed to load image",
                    }),
                  });
                } else {
                  // Also display the local image directly inside the chat UI when reasonable size
                  if (imgRes.dataUrl.length <= 2_500_000) {
                    const previewItem: ImagePreviewItem = {
                      id: `img_${call.id}`,
                      kind: "image_preview",
                      title: imgRes.resolvedPath.split(/[\\/]/).pop() || rawPath,
                      subtitle: imgRes.resolvedPath,
                      dataUrl: imgRes.dataUrl,
                    };
                    collectedToolItems.push(previewItem);
                    send("image_preview", previewItem);
                  }
                  // Analyze the local image with the verified Vision model chain
                  const visionCandidates = resolveVisionModelChain(effectivePreset, liveIds);
                  let visualAnalysis = "";
                  let visionErr = "";
                  for (const vModel of visionCandidates) {
                    try {
                      const { client: visionClient, upstreamModel: visionUpstreamModel } =
                        getClientForModel(vModel);
                      const vResp = await visionClient.chat.completions.create(
                        {
                          model: visionUpstreamModel,
                          max_tokens: 900,
                          messages: [
                            {
                              role: "user",
                              content: [
                                { type: "text", text: question },
                                {
                                  type: "image_url",
                                  image_url: { url: imgRes.dataUrl },
                                },
                              ],
                            },
                          ],
                        },
                        { signal: request.signal }
                      );
                      const textOut = vResp.choices?.[0]?.message?.content?.trim() || "";
                      if (textOut) {
                        visualAnalysis = textOut;
                        break;
                      }
                    } catch (ve) {
                      visionErr = ve instanceof Error ? ve.message : "Vision request failed";
                    }
                  }
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify(
                      visualAnalysis
                        ? {
                            path: imgRes.resolvedPath,
                            mimeType: imgRes.mimeType,
                            size: imgRes.size,
                            analysis: visualAnalysis,
                          }
                        : {
                            path: imgRes.resolvedPath,
                            error: visionErr || "No vision model available to analyze image",
                          }
                    ),
                  });
                }
              }
            } else if (call.name === "inspect_video") {
              const rawPath = String(args.path ?? "").trim();
              const question =
                String(args.question ?? "").trim() ||
                "Describe the chronological sequence of events, UI states, text, animations, or issues visible across these video keyframes in detail.";
              const maxFrames = typeof args.max_frames === "number" ? args.max_frames : 6;
              if (!canUseLocalFs) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error: "Local desktop mode is required to inspect local video files.",
                  }),
                });
              } else {
                const resolvedVideo = resolveLocalPath(rawPath, currentLocalCwd);
                const vRes = extractVideoKeyframes(resolvedVideo, { maxFrames });
                toolsUsed.push("inspect_video");
                send("tool_call", {
                  name: "inspect_video",
                  path: resolvedVideo,
                  count: vRes.frames.length,
                });
                if (!vRes.ok || vRes.frames.length === 0) {
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      ok: false,
                      path: resolvedVideo,
                      error: vRes.error || "Failed to extract frames from video",
                    }),
                  });
                } else {
                  const tsSummary = vRes.frames
                    .map((f) => `Frame ${f.index} (${f.timestampLabel})`)
                    .join(", ");
                  const visionCandidates = resolveVisionModelChain(effectivePreset, liveIds);
                  let visualAnalysis = "";
                  let visionErr = "";
                  for (const vModel of visionCandidates) {
                    try {
                      const { client: visionClient, upstreamModel: visionUpstreamModel } =
                        getClientForModel(vModel);
                      const vResp = await visionClient.chat.completions.create(
                        {
                          model: visionUpstreamModel,
                          max_tokens: 1100,
                          messages: [
                            {
                              role: "user",
                              content: [
                                {
                                  type: "text",
                                  text: `${question}\n\nVideo metadata: ${vRes.width ?? "?"}x${vRes.height ?? "?"}, duration ${vRes.durationSec ?? 0}s, ${vRes.fps ?? 0} fps. Chronological frames attached: ${tsSummary}.`,
                                },
                                ...vRes.frames.map((fr) => ({
                                  type: "image_url" as const,
                                  image_url: { url: fr.dataUrl },
                                })),
                              ],
                            },
                          ],
                        },
                        { signal: request.signal }
                      );
                      const textOut = vResp.choices?.[0]?.message?.content?.trim() || "";
                      if (textOut) {
                        visualAnalysis = textOut;
                        break;
                      }
                    } catch (ve) {
                      visionErr = ve instanceof Error ? ve.message : "Vision request failed";
                    }
                  }
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify(
                      visualAnalysis
                        ? {
                            ok: true,
                            path: resolvedVideo,
                            durationSec: vRes.durationSec,
                            fps: vRes.fps,
                            resolution: `${vRes.width ?? "?"}x${vRes.height ?? "?"}`,
                            framesSampled: vRes.frames.map((f) => f.timestampLabel),
                            analysis: visualAnalysis,
                          }
                        : {
                            ok: false,
                            path: resolvedVideo,
                            error: visionErr || "No vision model available to analyze video frames",
                          }
                    ),
                  });
                }
              }
            } else if (call.name === "preview_web") {
              const rawTarget = String(args.target ?? "").trim();
              const fullPage = Boolean(args.full_page);
              const desktopOnly = Boolean(args.desktop_only);
              const waitMs = typeof args.wait_ms === "number" ? args.wait_ms : 650;
              const rawInteractions = Array.isArray(args.interactions) ? args.interactions : [];
              const interactions = rawInteractions
                .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === "object"))
                .map((it) => ({
                  action: (it.action === "click" || it.action === "press" || it.action === "type" || it.action === "wait"
                    ? it.action
                    : "wait") as "click" | "press" | "type" | "wait",
                  ...(typeof it.selector === "string" ? { selector: it.selector } : {}),
                  ...(typeof it.key === "string" ? { key: it.key } : {}),
                  ...(typeof it.text === "string" ? { text: it.text } : {}),
                  ...(typeof it.wait_ms === "number" ? { waitMs: it.wait_ms } : {}),
                }));
              if (!canUseLocalFs) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error: "Local desktop mode is required to render headless browser previews.",
                  }),
                });
              } else {
                const viewports = desktopOnly
                  ? [{ name: "desktop", width: 1440, height: 900, mobile: false }]
                  : [
                      { name: "desktop", width: 1440, height: 900, mobile: false },
                      { name: "mobile", width: 390, height: 844, mobile: true },
                    ];
                const previewRes = await previewWebPage({
                  target: rawTarget,
                  cwd: currentLocalCwd,
                  viewports,
                  fullPage,
                  waitMs,
                  ...(interactions.length > 0 ? { interactions } : {}),
                });
                toolsUsed.push("preview_web");
                send("tool_call", {
                  name: "preview_web",
                  path: previewRes.targetUrl,
                  count: previewRes.viewports.length,
                });
                if (!previewRes.ok) {
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      ok: false,
                      targetUrl: previewRes.targetUrl,
                      error: previewRes.error || "Preview failed",
                    }),
                  });
                } else {
                  const isDirectAntigravityVision = (modelUsed || "").startsWith("antigravity::");
                  for (const vp of previewRes.viewports) {
                    const previewItem: ImagePreviewItem = {
                      id: `web_${call.id}_${vp.name}`,
                      kind: "image_preview",
                      title: `${vp.name} (${vp.width}x${vp.height})`,
                      subtitle: vp.screenshotPath,
                      dataUrl: vp.dataUrl,
                      width: vp.width,
                      height: vp.height,
                    };
                    collectedToolItems.push(previewItem);
                    send("image_preview", previewItem);
                    if (isDirectAntigravityVision && vp.dataUrl) {
                      turnDirectVisionImages.push({
                        label: `web_preview_${vp.name}_${vp.width}x${vp.height}`,
                        dataUrl: vp.dataUrl,
                      });
                    }
                  }

                  let visualCritique = "";
                  if (isDirectAntigravityVision) {
                    visualCritique =
                      "Rendered desktop/mobile screenshots are attached directly to this turn. Inspect visual hierarchy, alignment, contrast, and typography directly, then apply fixes via batch edit_file(path, edits=[...]) if any issues remain.";
                  } else if (previewRes.viewports.length > 0) {
                    const visionCandidates = resolveVisionModelChain(effectivePreset, liveIds);
                    for (const vModel of visionCandidates) {
                      try {
                        const { client: visionClient, upstreamModel: visionUpstreamModel } =
                          getClientForModel(vModel);
                        const vResp = await visionClient.chat.completions.create(
                          {
                            model: visionUpstreamModel,
                            max_tokens: 700,
                            messages: [
                              {
                                role: "user",
                                content: [
                                  {
                                    type: "text",
                                    text: "Critique these rendered desktop/mobile screenshots concisely: call out any visual defects (clipped text, overflow, weak contrast, empty wireframe boxes, poor hierarchy, awkward spacing) with exact actionable CSS fixes.",
                                  },
                                  ...previewRes.viewports.map((vp) => ({
                                    type: "image_url" as const,
                                    image_url: { url: vp.dataUrl },
                                  })),
                                ],
                              },
                            ],
                          },
                          { signal: request.signal }
                        );
                        const txt = vResp.choices?.[0]?.message?.content?.trim() || "";
                        if (txt) {
                          visualCritique = txt;
                          break;
                        }
                      } catch {
                        // Try next vision candidate
                      }
                    }
                  }

                  const previewIsClean =
                    previewRes.consoleErrors.length === 0 &&
                    previewRes.pageErrors.length === 0 &&
                    previewRes.viewports.every((vp) => vp.horizontalOverflowPx === 0 && vp.brokenImgCount === 0) &&
                    (!previewRes.interactionAudit || previewRes.interactionAudit.anyStateChanged);
                  const prevCleanCount = previewIsClean
                    ? (cleanPreviewCounts.get(previewRes.targetUrl) ?? 0) + 1
                    : 0;
                  cleanPreviewCounts.set(previewRes.targetUrl, prevCleanCount);
                  const repeatPreviewNudge =
                    prevCleanCount >= 2
                      ? `Verification already passed cleanly ${prevCleanCount} times on ${previewRes.targetUrl} with 0 errors and 0 overflow. Stop calling preview_web again and present your concise final summary now.`
                      : undefined;

                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      ok: true,
                      targetUrl: previewRes.targetUrl,
                      browserUsed: previewRes.browserUsed,
                      elapsedMs: previewRes.elapsedMs,
                      summary: previewRes.summary,
                      consoleErrors: previewRes.consoleErrors,
                      pageErrors: previewRes.pageErrors,
                      viewports: previewRes.viewports.map((vp) => ({
                        name: vp.name,
                        size: `${vp.width}x${vp.height}`,
                        screenshotPath: vp.screenshotPath,
                        scrollWidth: vp.scrollWidth,
                        clientWidth: vp.clientWidth,
                        scrollHeight: vp.scrollHeight,
                        horizontalOverflowPx: vp.horizontalOverflowPx,
                        overflowingElements: vp.overflowingElements,
                        imgCount: vp.imgCount,
                        brokenImgCount: vp.brokenImgCount,
                        svgCount: vp.svgCount,
                        fontsLoaded: vp.fontsLoaded,
                        h1Text: vp.h1Text,
                      })),
                      ...(previewRes.interactionAudit
                        ? { interactionAudit: previewRes.interactionAudit }
                        : {}),
                      ...(repeatPreviewNudge ? { nextStepHint: repeatPreviewNudge } : {}),
                      ...(visualCritique ? { visualCritique } : {}),
                    }),
                  });
                }
              }
            } else if (call.name === "generate_image") {
              const prompt = String(args.prompt ?? "").trim();
              const savePath = typeof args.save_path === "string" ? args.save_path : undefined;
              const aspectRatio =
                args.aspect_ratio === "16:9" ||
                args.aspect_ratio === "4:3" ||
                args.aspect_ratio === "1:1" ||
                args.aspect_ratio === "3:4" ||
                args.aspect_ratio === "9:16"
                  ? args.aspect_ratio
                  : "16:9";
              const style =
                args.style === "editorial" ||
                args.style === "monochrome" ||
                args.style === "minimal" ||
                args.style === "photorealistic" ||
                args.style === "illustration"
                  ? args.style
                  : undefined;
              const embedDataUrl = Boolean(args.embed_data_url);
              if (!canUseLocalFs) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error: "Local desktop mode is required to generate and save visual assets.",
                  }),
                });
              } else {
                const imgOut =
                  preExecutedGenerateImage.get(call.id) ??
                  (await generateVisualAsset({
                    prompt,
                    cwd: currentLocalCwd,
                    savePath,
                    aspectRatio,
                    style,
                    embedDataUrl,
                  }));
                toolsUsed.push("generate_image");
                send("tool_call", {
                  name: "generate_image",
                  path: imgOut.savedPath || savePath || prompt.slice(0, 60),
                });
                if (imgOut.ok && imgOut.savedPath) {
                  try {
                    const previewDataUrl =
                      imgOut.dataUrl ||
                      `data:${imgOut.mimeType || "image/jpeg"};base64,${fs.readFileSync(imgOut.savedPath).toString("base64")}`;
                    if (previewDataUrl.length < 1_400_000) {
                      const previewItem: ImagePreviewItem = {
                        id: `gen_${call.id}`,
                        kind: "image_preview",
                        title: imgOut.relativePath || path.basename(imgOut.savedPath),
                        subtitle: `${imgOut.provider}${imgOut.attribution ? ` · ${imgOut.attribution}` : ""}`,
                        dataUrl: previewDataUrl,
                      };
                      collectedToolItems.push(previewItem);
                      send("image_preview", previewItem);
                    }
                  } catch {
                    // Skip preview emit on huge image
                  }
                }
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify(imgOut),
                });
              }
            } else if (call.name === "manage_dev_server") {
              const action = String(args.action ?? "list");
              if (!canUseLocalFs) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error: "Local desktop mode is required to manage background dev servers.",
                  }),
                });
              } else {
                toolsUsed.push("manage_dev_server");
                if (action === "start") {
                  const cmd = String(args.command ?? "").trim();
                  const port = typeof args.port === "number" ? args.port : undefined;
                  const readyUrl = typeof args.ready_url === "string" ? args.ready_url : undefined;
                  const waitMs = typeof args.wait_ms === "number" ? args.wait_ms : 14_000;
                  const startRes = await startDevServer({
                    command: cmd,
                    cwd: currentLocalCwd,
                    port,
                    readyUrl,
                    waitMs,
                  });
                  send("tool_call", {
                    name: "manage_dev_server",
                    path: startRes.url || cmd,
                  });
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify(startRes),
                  });
                } else if (action === "list") {
                  const servers = listDevServers();
                  send("tool_call", { name: "manage_dev_server", count: servers.length });
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({ ok: true, servers }),
                  });
                } else if (action === "logs" || action === "status") {
                  const serverId = String(args.server_id ?? "").trim();
                  const tailLines = typeof args.tail_lines === "number" ? args.tail_lines : 50;
                  const logRes = getDevServerLogs(serverId, tailLines);
                  send("tool_call", { name: "manage_dev_server", path: serverId });
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify(logRes),
                  });
                } else if (action === "stop") {
                  const serverId = String(args.server_id ?? "").trim();
                  const stopRes = stopDevServer(serverId);
                  send("tool_call", { name: "manage_dev_server", path: serverId });
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify(stopRes),
                  });
                } else {
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({ ok: false, error: `Unknown manage_dev_server action: ${action}` }),
                  });
                }
              }
            } else if (call.name === "list_files") {
              if (canUseLocalFs) {
                const rawDir = typeof args.path === "string" ? args.path : undefined;
                const listed = listLocalEntries(rawDir, currentLocalCwd);
                send("tool_call", {
                  name: "list_files",
                  path: listed.resolvedDir,
                  count: listed.entries.length,
                });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: listed.error
                    ? `Error: ${listed.error}`
                    : JSON.stringify({
                        directory: listed.resolvedDir,
                        entries: listed.entries,
                      }),
                });
              } else {
                const list = Array.from(fileMap.keys());
                send("tool_call", { name: "list_files", count: list.length });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({ files: list }),
                });
              }
            } else if (call.name === "read_file") {
              const rawPath = String(
                args.path ?? args.filePath ?? args.file_path ?? args.filename ?? args.Path ?? ""
              ).trim();
              const startLine =
                typeof args.start_line === "number" ? args.start_line : undefined;
              const endLine =
                typeof args.end_line === "number" ? args.end_line : undefined;
              let resultText = "";
              if (canUseLocalFs) {
                const readRes = readLocalFile(rawPath, currentLocalCwd);
                if (!readRes.error) {
                  fileTimeTracker.recordRead(readRes.resolvedPath);
                }
                resultText = readRes.error
                  ? `Error (${readRes.resolvedPath}): ${readRes.error}`
                  : formatFileWithLineNumbers(readRes.content ?? "", startLine, endLine);
              } else {
                try {
                  const norm = normalizeWorkspacePath(rawPath);
                  const content = fileMap.get(norm);
                  resultText =
                    content !== undefined
                      ? formatFileWithLineNumbers(content, startLine, endLine)
                      : `File not found: ${norm}`;
                } catch {
                  resultText = "Invalid file path";
                }
              }
              send("tool_call", { name: "read_file", path: rawPath });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: resultText,
              });
            } else if (call.name === "search_code") {
              const q = String(args.query ?? "").trim();
              if (!canUseLocalFs) {
                const hits = Array.from(fileMap.entries())
                  .filter(([, content]) => content.toLowerCase().includes(q.toLowerCase()))
                  .map(([p]) => p);
                send("tool_call", { name: "search_code", path: q, count: hits.length });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({ query: q, matchingFiles: hits }),
                });
              } else {
                const res = searchCodeInWorkspace(currentLocalCwd, q, {
                  subpath: typeof args.path === "string" ? args.path : undefined,
                  extension: typeof args.extension === "string" ? args.extension : undefined,
                  regex: Boolean(args.regex),
                });
                send("tool_call", {
                  name: "search_code",
                  path: q,
                  count: res.matches.length,
                });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify(res),
                });
              }
            } else if (call.name === "find_symbol") {
              const sym = String(args.symbol ?? "").trim();
              const res = canUseLocalFs
                ? findSymbolInWorkspace(
                    currentLocalCwd,
                    sym,
                    typeof args.path === "string" ? args.path : undefined
                  )
                : { symbol: sym, definitions: [], references: [], filesScanned: 0, error: "Requires local desktop mode" };
              send("tool_call", {
                name: "find_symbol",
                path: sym,
                count: res.definitions.length + res.references.length,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(res),
              });
            } else if (call.name === "get_dependency_graph") {
              const focusFile =
                typeof args.focus_file === "string" ? args.focus_file : undefined;
              const res = canUseLocalFs
                ? buildDependencyGraph(currentLocalCwd, focusFile)
                : { root: "", totalFiles: 0, totalEdges: 0, topHubs: [], circularDeps: [] };
              send("tool_call", {
                name: "get_dependency_graph",
                path: focusFile || `${res.totalFiles} files`,
                count: res.totalEdges,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(res),
              });
            } else if (call.name === "git_inspect") {
              const rawMode = String(args.mode ?? "status");
              const mode: "status" | "diff" | "staged" | "log" | "blame" =
                rawMode === "diff" ||
                rawMode === "staged" ||
                rawMode === "log" ||
                rawMode === "blame"
                  ? rawMode
                  : "status";
              const target = typeof args.target === "string" ? args.target : undefined;
              const res = canUseLocalFs
                ? await runGitInspect(currentLocalCwd, mode, target)
                : { ok: false, command: `git ${mode}`, output: "Requires local desktop mode", exitCode: 1 };
              send("tool_call", {
                name: "git_inspect",
                path: target ? `git ${mode} ${target}` : `git ${mode}`,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(res),
              });
            } else if (call.name === "git_action") {
              const rawAction = String(args.action ?? "stage");
              const action: "stage" | "unstage" | "commit" | "branch" =
                rawAction === "unstage" || rawAction === "commit" || rawAction === "branch"
                  ? rawAction
                  : "stage";

              if (!canUseLocalFs) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    command: `git ${action}`,
                    output: "Requires local desktop mode",
                    exitCode: 1,
                  }),
                });
              } else if (action === "commit" || action === "branch") {
                // Safety gate: require explicit user Run/Deny approval before committing or creating branches
                let approvalCmd = "";
                let validationError = "";
                if (action === "commit") {
                  const msg = String(args.message ?? "").trim().replace(/"/g, "'");
                  if (!msg) {
                    validationError = "Commit message is required for git_action(commit).";
                  } else {
                    approvalCmd = `git commit -m "${msg}"`;
                  }
                } else {
                  const branch = String(args.branch_name ?? "")
                    .trim()
                    .replace(/[^a-zA-Z0-9._/-]/g, "");
                  if (!branch) {
                    validationError = "Valid branch_name is required for git_action(branch).";
                  } else {
                    approvalCmd = `git checkout -b ${branch}`;
                  }
                }

                if (validationError) {
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({ ok: false, error: validationError }),
                  });
                } else {
                  const cmdReq: CommandRequest = {
                    id: call.id,
                    kind: "run_command",
                    command: approvalCmd,
                    allowed: true,
                    reason:
                      action === "commit"
                        ? "Git commit requires your confirmation before modifying repository history."
                        : "Creating a new Git branch requires your confirmation.",
                    status: "pending",
                  };
                  collectedToolItems.push(cmdReq);
                  send("tool_call", { name: "git_action", path: `${approvalCmd} (awaiting approval)` });
                  send("command_request", { ...cmdReq, cwd: currentLocalCwd });
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      ok: true,
                      status: "awaiting_user_approval",
                      command: approvalCmd,
                      message:
                        "Presented an interactive Run / Deny approval card to the user. Wait for them to approve or deny.",
                    }),
                  });
                }
              } else {
                const res = await runGitAction(currentLocalCwd, action, {
                  files: Array.isArray(args.files) ? args.files.map(String) : undefined,
                  message: typeof args.message === "string" ? args.message : undefined,
                  branchName: typeof args.branch_name === "string" ? args.branch_name : undefined,
                });
                send("tool_call", { name: "git_action", path: res.command });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify(res),
                });
              }
            } else if (call.name === "run_verification") {
              const rawKind = String(args.kind ?? "auto");
              const kind: "auto" | "typecheck" | "lint" | "test" | "build" =
                rawKind === "typecheck" ||
                rawKind === "lint" ||
                rawKind === "test" ||
                rawKind === "build"
                  ? rawKind
                  : "auto";
              const res = canUseLocalFs
                ? await runProjectVerification(currentLocalCwd, kind)
                : { ok: false, command: kind, exitCode: 1, output: "Requires local desktop mode" };
              const verReq: CommandRequest = {
                id: call.id,
                kind: "run_command",
                command: res.command || `verify:${kind}`,
                allowed: true,
                output: res.output,
                exitCode: res.exitCode,
                status: "executed",
              };
              collectedToolItems.push(verReq);
              hadVerification = true;
              toolsUsed.push("run_verification");
              send("tool_call", { name: "run_verification", path: res.command || kind });
              send("command_request", { ...verReq, cwd: currentLocalCwd });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(res),
              });
            } else if (call.name === "list_checkpoints") {
              send("tool_call", { name: "list_checkpoints", path: currentLocalCwd });
              const checkpoints = canUseLocalFs
                ? await listWorkspaceCheckpoints(currentLocalCwd)
                : [];
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify({
                  ok: canUseLocalFs,
                  cwd: currentLocalCwd,
                  checkpoints,
                }),
              });
            } else if (call.name === "rollback_checkpoint") {
              const requestedCpId =
                typeof args.checkpoint_id === "string" && args.checkpoint_id.trim()
                  ? args.checkpoint_id.trim()
                  : undefined;
              send("tool_call", {
                name: "rollback_checkpoint",
                path: requestedCpId || "latest",
              });
              try {
                if (!canUseLocalFs) {
                  throw new Error("Checkpoints require local workspace mode.");
                }
                const rb = await rollbackToCheckpoint({
                  cwd: currentLocalCwd,
                  checkpointId: requestedCpId,
                });
                toolsUsed.push("rollback_checkpoint");
                hadVerification = true;
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({ ok: true, ...rb }),
                });
              } catch (rbErr) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error: rbErr instanceof Error ? rbErr.message : String(rbErr),
                  }),
                });
              }
            } else if (call.name === "edit_file") {
              const rawPath = String(
                args.path ?? args.filePath ?? args.file_path ?? args.filename ?? args.Path ?? ""
              ).trim();
              const rawEdits = Array.isArray(args.edits) ? args.edits : null;
              const target = String(args.target ?? "");
              const replacement = String(args.replacement ?? "");
              const replaceAll = Boolean(args.replace_all);
              if (!canUseLocalFs) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({ applied: false, error: "Use write_file in cloud workspace mode." }),
                });
              } else {
                const resolvedEditPath = resolveLocalPath(rawPath, currentLocalCwd);
                const freshness = fileTimeTracker.checkFreshness(resolvedEditPath);
                if (!freshness.fresh) {
                  send("tool_call", { name: "edit_file", path: resolvedEditPath });
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      applied: false,
                      stale: true,
                      path: resolvedEditPath,
                      error: freshness.reason,
                    }),
                  });
                  continue;
                }
                await recordFileCheckpointSnapshot({
                  checkpointId: turnCheckpointId,
                  cwd: currentLocalCwd,
                  targetPath: resolvedEditPath,
                  label: "Auto snapshot before edit_file",
                });
                const editRes =
                  rawEdits && rawEdits.length > 0
                    ? editLocalFileBatch(
                        rawPath,
                        rawEdits.map((item: unknown) => {
                          const rec = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
                          return {
                            target: String(rec.target ?? ""),
                            replacement: String(rec.replacement ?? ""),
                            replaceAll: Boolean(rec.replace_all),
                          };
                        }),
                        currentLocalCwd
                      )
                    : editLocalFileSurgical(
                        rawPath,
                        target,
                        replacement,
                        currentLocalCwd,
                        replaceAll
                      );
                if (editRes.ok) {
                  cleanPreviewCounts.clear();
                  fileTimeTracker.recordWrite(editRes.resolvedPath);
                  const proposal: FileProposal = {
                    id: call.id,
                    kind: "write_file",
                    path: editRes.resolvedPath,
                    originalContent: editRes.originalContent,
                    proposedContent: editRes.proposedContent,
                    status: "applied",
                  };
                  collectedToolItems.push(proposal);
                  hadFileEdits = true;
                  toolsUsed.push("edit_file");
                  send("tool_call", { name: "edit_file", path: editRes.resolvedPath });
                  send("proposal", proposal);
                } else {
                  send("tool_call", { name: "edit_file", path: editRes.resolvedPath });
                }
                const editQualityWarnings = editRes.ok
                  ? scanProposedCodeQuality(editRes.resolvedPath, editRes.proposedContent)
                  : [];
                const editDiagnostics = editRes.ok
                  ? await getFileDiagnostics(editRes.resolvedPath, currentLocalCwd)
                  : null;
                const editReflection = strategyTracker.record(
                  "edit_file",
                  editRes.resolvedPath,
                  editRes.ok,
                  editRes.error
                );
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify(
                    editRes.ok
                      ? {
                          applied: true,
                          path: editRes.resolvedPath,
                          replacementsCount: editRes.replacementsCount,
                          ...(editRes.matchStrategy ? { matchStrategy: editRes.matchStrategy } : {}),
                          ...(editQualityWarnings.length > 0
                            ? { qualityWarnings: editQualityWarnings }
                            : {}),
                          ...(editDiagnostics && editDiagnostics.diagnostics.length > 0
                            ? {
                                diagnostics: editDiagnostics.diagnostics,
                                diagnosticsSummary: editDiagnostics.summary,
                              }
                            : {}),
                        }
                      : {
                          applied: false,
                          path: editRes.resolvedPath,
                          error: editRes.error,
                        }
                  ),
                });
                if (editReflection) {
                  chatMessages.push({ role: "system", content: editReflection });
                }
              }
            } else if (call.name === "write_file") {
              const rawPath = String(
                args.path ?? args.filePath ?? args.file_path ?? args.filename ?? args.Path ?? ""
              ).trim();
              const proposedContent = String(args.content ?? args.Content ?? "");
              let finalPath = rawPath;
              let originalContent = "";
              let writeError: string | null = null;

              const normalizedWriteCheck = rawPath.replace(/\\/g, "/").toLowerCase();
              const isAntigravityBrainArtifact =
                /\/\.gemini\/[^/]+\/brain\//i.test(normalizedWriteCheck) ||
                (/(?:^|\/)(?:implementation_plan|walkthrough)\.md$/i.test(normalizedWriteCheck) &&
                  !/\b(implementation_plan|walkthrough)\b/i.test(message));

              if (!rawPath) {
                writeError =
                  "Missing file path: pass a concrete filename in 'path' (e.g. 'script.lua'), not an empty string or folder.";
              } else if (isAntigravityBrainArtifact) {
                writeError = `BLOCKED: Do NOT write Antigravity brain artifacts (${rawPath}). Directly create the actual requested project files inside the active workspace (${currentLocalCwd}) NOW.`;
              } else if (canUseLocalFs) {
                finalPath = resolveLocalPath(rawPath, currentLocalCwd);
                let isExistingDir = false;
                try {
                  isExistingDir = fs.existsSync(finalPath) && fs.statSync(finalPath).isDirectory();
                } catch {
                  isExistingDir = false;
                }
                if (isExistingDir) {
                  writeError = `Path '${finalPath}' is a directory, not a file. Specify a concrete filename inside it (e.g. '${path.join(finalPath, "script.lua")}').`;
                } else {
                  const existing = readLocalFile(finalPath, currentLocalCwd);
                  originalContent = existing.content ?? "";
                  const isScaffoldBoilerplate =
                    /Get started by editing|nextjs\.org\/docs|create-next-app|Vite \+ React|Edit <code>src\/App/i.test(
                      originalContent
                    );
                  const overwriteCheck = isScaffoldBoilerplate
                    ? { allowed: true }
                    : validateDestructiveOverwrite({
                        targetPath: finalPath,
                        existingContent: originalContent,
                        proposedContent,
                      });
                  if (!overwriteCheck.allowed) {
                    writeError =
                      overwriteCheck.reason ??
                      "Destructive overwrite blocked; use edit_file for existing files.";
                  } else {
                    await recordFileCheckpointSnapshot({
                      checkpointId: turnCheckpointId,
                      cwd: currentLocalCwd,
                      targetPath: finalPath,
                      label: "Auto snapshot before write_file",
                    });
                    try {
                      finalPath = writeLocalFile(finalPath, proposedContent, currentLocalCwd);
                    } catch (err) {
                      writeError = err instanceof Error ? err.message : "Gagal menulis file lokal";
                    }
                  }
                }
              } else {
                try {
                  finalPath = normalizeWorkspacePath(rawPath);
                  originalContent = fileMap.get(finalPath) ?? "";
                  const overwriteCheck = validateDestructiveOverwrite({
                    targetPath: finalPath,
                    existingContent: originalContent,
                    proposedContent,
                  });
                  if (!overwriteCheck.allowed) {
                    writeError =
                      overwriteCheck.reason ??
                      "Destructive overwrite blocked; use edit_file for existing files.";
                  } else {
                    await persistWorkspaceFile(
                      auth.db,
                      auth.userId,
                      activeWorkspaceId,
                      finalPath,
                      proposedContent
                    );
                    fileMap.set(finalPath, proposedContent);
                  }
                } catch (err) {
                  writeError = err instanceof Error ? err.message : "Gagal menyimpan file";
                }
              }

              const proposal: FileProposal = {
                id: call.id,
                kind: "write_file",
                path: finalPath,
                originalContent,
                proposedContent,
                status: writeError ? "rejected" : "applied",
              };
              if (!writeError) {
                cleanPreviewCounts.clear();
                hadFileEdits = true;
                toolsUsed.push("write_file");
                if (canUseLocalFs) {
                  fileTimeTracker.recordWrite(finalPath);
                }
              }
              collectedToolItems.push(proposal);
              send("tool_call", { name: "write_file", path: finalPath });
              send("proposal", proposal);
              const writeQualityWarnings = !writeError
                ? scanProposedCodeQuality(finalPath, proposedContent)
                : [];
              const writeDiagnostics =
                !writeError && canUseLocalFs
                  ? await getFileDiagnostics(finalPath, currentLocalCwd)
                  : null;
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(
                  writeError
                    ? { applied: false, path: finalPath, error: writeError }
                    : {
                        applied: true,
                        path: finalPath,
                        ...(writeQualityWarnings.length > 0
                          ? { qualityWarnings: writeQualityWarnings }
                          : {}),
                        ...(writeDiagnostics && writeDiagnostics.diagnostics.length > 0
                          ? {
                              diagnostics: writeDiagnostics.diagnostics,
                              diagnosticsSummary: writeDiagnostics.summary,
                            }
                          : {}),
                      }
                ),
              });
            } else if (call.name === "run_command") {
              const command = String(args.command ?? "");
              const safeCommand = redactSecrets(command, knownSecrets);
              const check = isLocalMode
                ? evaluateLocalCommandPolicy(command)
                : evaluateCommandPolicy(command);

              if (!check.allowed) {
                const blockedReq: CommandRequest = {
                  id: call.id,
                  kind: "run_command",
                  command: safeCommand,
                  allowed: false,
                  reason: check.reason,
                  output: check.reason ?? "Command blocked.",
                  exitCode: 126,
                  status: "denied",
                };
                collectedToolItems.push(blockedReq);
                send("command_request", blockedReq);
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    executed: false,
                    blocked: true,
                    reason: check.reason,
                  }),
                });
              } else {
                let output = "";
                let exitCode = 0;

                if (canUseLocalFs) {
                  const explicitTimeoutMs =
                    typeof args.timeout_ms === "number" ? args.timeout_ms : undefined;
                  const res = await executeLocalShellCommand(command, currentLocalCwd, {
                    timeoutMs: explicitTimeoutMs,
                  });
                  output = res.output;
                  exitCode = res.exitCode;
                  currentLocalCwd = res.cwd;
                } else {
                  const filesList = Array.from(fileMap.entries()).map(([p, c]) => ({
                    path: p,
                    content: c,
                  }));
                  const res = executeWorkspaceCommand(workspaceName, command, filesList);
                  output = res.output;
                  exitCode = res.exitCode;
                }

                const safeOutput = redactSecrets(output, knownSecrets);
                const executedReq: CommandRequest = {
                  id: call.id,
                  kind: "run_command",
                  command: safeCommand,
                  allowed: true,
                  output: safeOutput,
                  exitCode,
                  status: "executed",
                };
                collectedToolItems.push(executedReq);
                if (
                  exitCode === 0 &&
                  /\b(npm test|npm run test|npx\b.*tsc|npm run lint|vitest|jest|pytest|cargo (?:check|test)|go test)\b/i.test(
                    command
                  )
                ) {
                  hadVerification = true;
                }
                send("tool_call", { name: "run_command", path: safeCommand });
                send("command_request", {
                  ...executedReq,
                  cwd: canUseLocalFs ? currentLocalCwd : undefined,
                });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    executed: true,
                    command: safeCommand,
                    exitCode,
                    cwd: canUseLocalFs ? currentLocalCwd : undefined,
                    output: safeOutput,
                  }),
                });
              }
            } else if (call.name === "capture_screenshot") {
              const targetApp =
                typeof args.app === "string" && args.app.trim() ? args.app.trim() : undefined;
              const question =
                String(args.question ?? "").trim() ||
                "Describe everything currently visible in this screenshot, including active app, text, errors, code, and UI layout.";
              send("tool_call", {
                name: "capture_screenshot",
                path: targetApp ? `Window: ${targetApp}` : "Desktop Screen",
              });
              const snap =
                controlDeviceAuthorized || process.platform === "win32"
                  ? await captureWindowViaWorker({
                      targetApp,
                      annotateGrid: isActiveDesktopContext,
                    })
                  : await captureDesktopSnapshot({
                      includeScreenshot: true,
                      recordInHistory: true,
                      targetApp,
                      annotateGrid: isActiveDesktopContext,
                    });
              if (!snap.screenshotDataUrl) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    activeApp: snap.activeApp,
                    activeTitle: snap.activeTitle,
                    openWindows: snap.openWindows,
                    error:
                      snap.error ||
                      "Could not capture visual screenshot (screen may be locked).",
                  }),
                });
              } else {
                // Immediately display & persist the clean screenshot photo directly inside chat
                const previewItem: ImagePreviewItem = {
                  id: `shot_${call.id}`,
                  kind: "image_preview",
                  title:
                    snap.capturedTarget === "window"
                      ? `${snap.activeApp} window`
                      : "Desktop screenshot",
                  subtitle: snap.activeTitle || undefined,
                  dataUrl: snap.screenshotDataUrl,
                  width: snap.width,
                  height: snap.height,
                  capturedAt: snap.capturedAt,
                };
                collectedToolItems.push(previewItem);
                send("image_preview", previewItem);

                const visionImageUrl = snap.annotatedDataUrl || snap.screenshotDataUrl;
                const visionPrompt = isActiveDesktopContext
                  ? `${question}\n\n[BITTER COORDINATE GRID]\nReply ONLY in 4-8 crisp bullet lines (<=120 words): 1 line for current app/screen state, then exact clickable targets as '- <Label>: x_pct=<0-100>, y_pct=<0-100>' using the red dashed X (0-100 top) and cyan dashed Y (0-100 left) grid. Do NOT output raw pixel numbers and write NO essays.`
                  : question;

                // Fast path: Antigravity ACP models have native multimodal vision — attach screenshot
                // directly into the next turn instead of burning 4-12s on a separate Vision LLM sub-call!
                const isDirectAntigravityVision = Boolean(
                  (modelUsed || "").startsWith("antigravity::") && visionImageUrl
                );

                let visualAnalysis = "";
                let visionErr = "";
                if (isDirectAntigravityVision && visionImageUrl) {
                  turnDirectVisionImages.push({
                    label: snap.capturedTarget || snap.activeApp || "desktop",
                    dataUrl: visionImageUrl,
                  });
                  visualAnalysis =
                    "Screenshot image with 0-100% red X / cyan Y coordinate grid is attached directly to this turn. Inspect it directly and proceed immediately.";
                } else {
                  const visionCandidates = resolveVisionModelChain(effectivePreset, liveIds);
                  for (const vModel of visionCandidates) {
                    try {
                      const { client: visionClient, upstreamModel: visionUpstreamModel } =
                        getClientForModel(vModel);
                      const vResp = await visionClient.chat.completions.create(
                        {
                          model: visionUpstreamModel,
                          max_tokens: isActiveDesktopContext ? 280 : 900,
                          messages: [
                            {
                              role: "user",
                              content: [
                                { type: "text", text: visionPrompt },
                                {
                                  type: "image_url",
                                  image_url: { url: visionImageUrl },
                                },
                              ],
                            },
                          ],
                        },
                        { signal: request.signal }
                      );
                      const textOut = vResp.choices?.[0]?.message?.content?.trim() || "";
                      if (textOut) {
                        visualAnalysis = textOut;
                        break;
                      }
                    } catch (ve) {
                      visionErr = ve instanceof Error ? ve.message : "Vision request failed";
                    }
                  }
                }
                const downscaled =
                  Boolean(snap.originalWidth && snap.width && snap.originalWidth !== snap.width) ||
                  Boolean(snap.originalHeight && snap.height && snap.originalHeight !== snap.height);
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    displayedInChat: true,
                    capturedTarget: snap.capturedTarget,
                    capturedAt: snap.capturedAt,
                    activeApp: snap.activeApp,
                    activeTitle: snap.activeTitle,
                    dimensions:
                      snap.width && snap.height ? `${snap.width}x${snap.height}` : undefined,
                    screenshotImageSize:
                      snap.width && snap.height ? `${snap.width}x${snap.height}` : undefined,
                    ...(snap.originalWidth && snap.originalHeight
                      ? { realWindowSize: `${snap.originalWidth}x${snap.originalHeight}` }
                      : {}),
                    ...(downscaled
                      ? {
                          coordinateWarning: `IMPORTANT: This screenshot was downscaled from ${snap.originalWidth}x${snap.originalHeight} to ${snap.width}x${snap.height}. ALWAYS use x_pct (0-100) and y_pct (0-100) in control_app(action='mouse_click' | 'mouse_move' | 'mouse_drag') — NEVER pass raw x/y pixels from the resized image!`,
                        }
                      : {}),
                    openWindows: snap.openWindows.slice(0, 8),
                    ...(visualAnalysis
                      ? { analysis: visualAnalysis }
                      : { error: visionErr || "No vision model available" }),
                  }),
                });
              }
            } else if (call.name === "compare_screenshots") {
              const targetApp =
                typeof args.target_app === "string" && args.target_app.trim()
                  ? args.target_app.trim()
                  : undefined;
              const beforePath =
                typeof args.before_path === "string" && args.before_path.trim()
                  ? args.before_path.trim()
                  : undefined;
              const afterPath =
                typeof args.after_path === "string" && args.after_path.trim()
                  ? args.after_path.trim()
                  : undefined;
              const question =
                String(args.question ?? "").trim() ||
                "Compare the Before and After screenshots and describe all visual, layout, text, and styling differences concisely.";

              send("tool_call", {
                name: "compare_screenshots",
                path: targetApp ? `Visual diff: ${targetApp}` : "Before vs After",
              });

              let beforeUrl = "";
              let beforeLabel = "Previous capture";
              if (beforePath && canUseLocalFs) {
                const imgA = readLocalImageAsDataUrl(beforePath, currentLocalCwd);
                if (imgA.dataUrl) {
                  beforeUrl = imgA.dataUrl;
                  beforeLabel = imgA.resolvedPath.split(/[\\/]/).pop() || beforePath;
                }
              } else {
                const prevShot = [...collectedToolItems]
                  .reverse()
                  .find((t): t is ImagePreviewItem => t.kind === "image_preview");
                if (prevShot?.dataUrl) {
                  beforeUrl = prevShot.dataUrl;
                  beforeLabel = prevShot.title;
                } else {
                  const monState = getMonitorSnapshotState();
                  if (monState.latestVisualSnapshot?.screenshotDataUrl) {
                    beforeUrl = monState.latestVisualSnapshot.screenshotDataUrl;
                    beforeLabel =
                      monState.latestVisualSnapshot.activeApp || "Earlier monitor snapshot";
                  }
                }
              }

              let afterUrl = "";
              let afterLabel = targetApp ? `${targetApp} (live)` : "Current capture";
              if (afterPath && canUseLocalFs) {
                const imgB = readLocalImageAsDataUrl(afterPath, currentLocalCwd);
                if (imgB.dataUrl) {
                  afterUrl = imgB.dataUrl;
                  afterLabel = imgB.resolvedPath.split(/[\\/]/).pop() || afterPath;
                }
              } else {
                const snap = await captureDesktopSnapshot({
                  includeScreenshot: true,
                  recordInHistory: true,
                  targetApp,
                });
                if (snap.screenshotDataUrl) {
                  afterUrl = snap.screenshotDataUrl;
                  afterLabel =
                    snap.capturedTarget === "window"
                      ? `${snap.activeApp} (live)`
                      : "Desktop (live)";
                }
              }

              if (!beforeUrl || !afterUrl) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error: !beforeUrl
                      ? "No previous screenshot found to compare against. Capture a baseline screenshot first or pass before_path."
                      : "Could not capture the After screenshot.",
                  }),
                });
              } else {
                const diffItem: VisualDiffItem = {
                  id: `vdiff_${call.id}`,
                  kind: "visual_diff",
                  title: targetApp ? `Visual Diff · ${targetApp}` : "Visual Diff · Before vs After",
                  beforeLabel,
                  afterLabel,
                  beforeDataUrl: beforeUrl,
                  afterDataUrl: afterUrl,
                  capturedAt: new Date().toISOString(),
                };
                collectedToolItems.push(diffItem);
                send("visual_diff", diffItem);

                const visionCandidates = resolveVisionModelChain(effectivePreset, liveIds);
                let diffAnalysis = "";
                for (const vModel of visionCandidates) {
                  try {
                    const { client: visionClient, upstreamModel: visionUpstreamModel } =
                      getClientForModel(vModel);
                    const vResp = await visionClient.chat.completions.create(
                      {
                        model: visionUpstreamModel,
                        max_tokens: 900,
                        messages: [
                          {
                            role: "user",
                            content: [
                              {
                                type: "text",
                                text: `Image 1 is BEFORE (${beforeLabel}). Image 2 is AFTER (${afterLabel}). ${question}`,
                              },
                              { type: "image_url", image_url: { url: beforeUrl } },
                              { type: "image_url", image_url: { url: afterUrl } },
                            ],
                          },
                        ],
                      },
                      { signal: request.signal }
                    );
                    const out = vResp.choices?.[0]?.message?.content?.trim() || "";
                    if (out) {
                      diffAnalysis = out;
                      break;
                    }
                  } catch {
                    // Try next vision model
                  }
                }

                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    displayedInteractiveVisualDiff: true,
                    beforeLabel,
                    afterLabel,
                    analysis:
                      diffAnalysis ||
                      "Interactive Before/After visual diff slider and pixel-diff map displayed in chat.",
                  }),
                });
              }
            } else if (call.name === "inspect_app_ui") {
              if (!controlDeviceAuthorized) {
                send("tool_call", {
                  name: "inspect_app_ui",
                  path: "Locked (requires /control-device)",
                });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    blocked: true,
                    error:
                      "UI & device inspection is strictly locked outside /control-device. Instruct the user to invoke `/control-device <instruction>` first.",
                  }),
                });
              } else {
                const targetApp = String(args.app ?? "").trim();
                const search =
                  typeof args.search === "string" && args.search.trim()
                    ? args.search.trim()
                    : undefined;
                const tabMatch =
                  typeof args.tab_match === "string" && args.tab_match.trim()
                    ? args.tab_match.trim()
                    : undefined;
                const uiGuard = computerUseGuard.checkAndRecord(
                  "inspect_app_ui",
                  {
                    targetApp,
                    search,
                    tabMatch,
                  },
                  { readOnly: true }
                );
                if (!uiGuard.allowed) {
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      ok: false,
                      blockedByGuard: true,
                      error: uiGuard.reason,
                    }),
                  });
                } else {
                  send("tool_call", {
                    name: "inspect_app_ui",
                    path: search ? `${targetApp} (${search})` : targetApp || "Active app",
                  });
                  const uiRes = await inspectAppUi(targetApp, search, 45, tabMatch);
                  // Use compact text summary when CDP DOM snapshot is available (~70% fewer tokens!)
                  const leanUiPayload =
                    uiRes.ok && uiRes.summary
                      ? {
                          ok: true,
                          method: uiRes.method,
                          app: uiRes.app,
                          url: uiRes.url,
                          title: uiRes.title,
                          totalMatched: uiRes.totalMatched,
                          elementsSummary: uiRes.summary,
                        }
                      : uiRes;
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify(leanUiPayload),
                  });
                }
              }
            } else if (call.name === "control_app") {
              const monSettings = readMonitorSettings();
              const rawAction = String(args.action ?? "media");
              const allowedActions = new Set<ControlAppParams["action"]>([
                "list_apps",
                "list_tabs",
                "enable_browser_cdp",
                "search_youtube",
                "navigate_url",
                "click_element",
                "click_xy",
                "mouse_position",
                "mouse_move",
                "mouse_click",
                "mouse_drag",
                "mouse_sequence",
                "type_text",
                "press_key",
                "media",
                "scroll",
                "window",
                "launch",
                "batch",
                "eval_js",
                "whatsapp_send",
                "google_forms_build",
                "check_page_health",
                "extract_page",
              ]);
              const action: ControlAppParams["action"] = allowedActions.has(
                rawAction as ControlAppParams["action"]
              )
                ? (rawAction as ControlAppParams["action"])
                : "media";

              const rawSteps = Array.isArray(args.steps) ? args.steps : undefined;
              const normalizedBatchSteps: ControlAppParams["steps"] = rawSteps
                ? rawSteps
                    .slice(0, 30)
                    .map((item) => {
                      const rec = (item && typeof item === "object" ? item : {}) as Record<
                        string,
                        unknown
                      >;
                      const rawStepAct = String(rec.action ?? "click");
                      const stepAct: NonNullable<ControlAppParams["steps"]>[number]["action"] =
                        rawStepAct === "click" ||
                        rawStepAct === "type" ||
                        rawStepAct === "press_key" ||
                        rawStepAct === "scroll" ||
                        rawStepAct === "wait" ||
                        rawStepAct === "eval_js" ||
                        rawStepAct === "navigate"
                          ? rawStepAct
                          : "click";
                      return {
                        action: stepAct,
                        elementName:
                          typeof rec.element_name === "string"
                            ? rec.element_name.trim()
                            : typeof rec.elementName === "string"
                              ? rec.elementName.trim()
                              : undefined,
                        selector:
                          typeof rec.selector === "string" ? rec.selector.trim() : undefined,
                        text: typeof rec.text === "string" ? rec.text : undefined,
                        clearFirst:
                          typeof rec.clear_first === "boolean"
                            ? rec.clear_first
                            : typeof rec.clearFirst === "boolean"
                              ? rec.clearFirst
                              : undefined,
                        pressEnter: Boolean(rec.press_enter ?? rec.pressEnter),
                        keys: typeof rec.keys === "string" ? rec.keys.trim() : undefined,
                        direction:
                          rec.direction === "up" ? ("up" as const) : ("down" as const),
                        amount: typeof rec.amount === "number" ? rec.amount : undefined,
                        waitMs:
                          typeof rec.wait_ms === "number"
                            ? rec.wait_ms
                            : typeof rec.waitMs === "number"
                              ? rec.waitMs
                              : undefined,
                        script: typeof rec.script === "string" ? rec.script : undefined,
                        url: typeof rec.url === "string" ? rec.url.trim() : undefined,
                      };
                    })
                : undefined;

              const rawMouseSteps = Array.isArray(args.mouse_steps)
                ? args.mouse_steps
                : Array.isArray(args.mouseSteps)
                  ? args.mouseSteps
                  : undefined;
              const normalizedMouseSteps: ControlAppParams["mouseSteps"] = rawMouseSteps
                ? rawMouseSteps.slice(0, 12).map((item) => {
                    const rec = (item && typeof item === "object" ? item : {}) as Record<
                      string,
                      unknown
                    >;
                    const rawStepAct = String(rec.action ?? "move");
                    const stepAct: MouseSequenceStep["action"] =
                      rawStepAct === "move" ||
                      rawStepAct === "click" ||
                      rawStepAct === "drag" ||
                      rawStepAct === "scroll" ||
                      rawStepAct === "wait" ||
                      rawStepAct === "type" ||
                      rawStepAct === "press_key"
                        ? rawStepAct
                        : "move";
                    const rawBtn = String(rec.button ?? "");
                    const stepBtn: MouseSequenceStep["button"] =
                      rawBtn === "right" ||
                      rawBtn === "double" ||
                      rawBtn === "triple" ||
                      rawBtn === "middle" ||
                      rawBtn === "left"
                        ? rawBtn
                        : undefined;
                    const rawDir = String(rec.direction ?? "");
                    const stepDir: MouseSequenceStep["direction"] =
                      rawDir === "up" ||
                      rawDir === "down" ||
                      rawDir === "left" ||
                      rawDir === "right"
                        ? rawDir
                        : undefined;
                    return {
                      action: stepAct,
                      x: typeof rec.x === "number" ? rec.x : undefined,
                      y: typeof rec.y === "number" ? rec.y : undefined,
                      xPct:
                        typeof rec.x_pct === "number"
                          ? rec.x_pct
                          : typeof rec.xPct === "number"
                            ? rec.xPct
                            : undefined,
                      yPct:
                        typeof rec.y_pct === "number"
                          ? rec.y_pct
                          : typeof rec.yPct === "number"
                            ? rec.yPct
                            : undefined,
                      fromX:
                        typeof rec.from_x === "number"
                          ? rec.from_x
                          : typeof rec.fromX === "number"
                            ? rec.fromX
                            : undefined,
                      fromY:
                        typeof rec.from_y === "number"
                          ? rec.from_y
                          : typeof rec.fromY === "number"
                            ? rec.fromY
                            : undefined,
                      fromXPct:
                        typeof rec.from_x_pct === "number"
                          ? rec.from_x_pct
                          : typeof rec.fromXPct === "number"
                            ? rec.fromXPct
                            : undefined,
                      fromYPct:
                        typeof rec.from_y_pct === "number"
                          ? rec.from_y_pct
                          : typeof rec.fromYPct === "number"
                            ? rec.fromYPct
                            : undefined,
                      toX:
                        typeof rec.to_x === "number"
                          ? rec.to_x
                          : typeof rec.toX === "number"
                            ? rec.toX
                            : undefined,
                      toY:
                        typeof rec.to_y === "number"
                          ? rec.to_y
                          : typeof rec.toY === "number"
                            ? rec.toY
                            : undefined,
                      toXPct:
                        typeof rec.to_x_pct === "number"
                          ? rec.to_x_pct
                          : typeof rec.toXPct === "number"
                            ? rec.toXPct
                            : undefined,
                      toYPct:
                        typeof rec.to_y_pct === "number"
                          ? rec.to_y_pct
                          : typeof rec.toYPct === "number"
                            ? rec.toYPct
                            : undefined,
                      button: stepBtn,
                      direction: stepDir,
                      scrollAmount:
                        typeof rec.scroll_amount === "number"
                          ? rec.scroll_amount
                          : typeof rec.scrollAmount === "number"
                            ? rec.scrollAmount
                            : undefined,
                      durationMs:
                        typeof rec.duration_ms === "number"
                          ? rec.duration_ms
                          : typeof rec.durationMs === "number"
                            ? rec.durationMs
                            : undefined,
                      waitMs:
                        typeof rec.wait_ms === "number"
                          ? rec.wait_ms
                          : typeof rec.waitMs === "number"
                            ? rec.waitMs
                            : undefined,
                      screen: typeof rec.screen === "boolean" ? rec.screen : undefined,
                      label: typeof rec.label === "string" ? rec.label.trim() : undefined,
                      text: typeof rec.text === "string" ? rec.text : undefined,
                      clearFirst:
                        typeof rec.clear_first === "boolean"
                          ? rec.clear_first
                          : typeof rec.clearFirst === "boolean"
                            ? rec.clearFirst
                            : undefined,
                      pressEnter:
                        typeof rec.press_enter === "boolean"
                          ? rec.press_enter
                          : typeof rec.pressEnter === "boolean"
                            ? rec.pressEnter
                            : undefined,
                      keys: typeof rec.keys === "string" ? rec.keys.trim() : undefined,
                    };
                  })
                : undefined;

              const ctrlParams: ControlAppParams = {
                app: typeof args.app === "string" ? args.app.trim() : undefined,
                action,
                search: typeof args.search === "string" ? args.search.trim() : undefined,
                url: typeof args.url === "string" ? args.url.trim() : undefined,
                openNewTab: Boolean(args.open_new_tab),
                query: typeof args.query === "string" ? args.query.trim() : undefined,
                autoplay: Boolean(args.autoplay),
                tabMatch: typeof args.tab_match === "string" ? args.tab_match.trim() : undefined,
                elementName:
                  typeof args.element_name === "string" ? args.element_name.trim() : undefined,
                selector: typeof args.selector === "string" ? args.selector.trim() : undefined,
                clearFirst:
                  typeof args.clear_first === "boolean" ? args.clear_first : undefined,
                screen: typeof args.screen === "boolean" ? args.screen : undefined,
                x: typeof args.x === "number" ? args.x : undefined,
                y: typeof args.y === "number" ? args.y : undefined,
                xPct: typeof args.x_pct === "number" ? args.x_pct : undefined,
                yPct: typeof args.y_pct === "number" ? args.y_pct : undefined,
                fromX: typeof args.from_x === "number" ? args.from_x : undefined,
                fromY: typeof args.from_y === "number" ? args.from_y : undefined,
                fromXPct: typeof args.from_x_pct === "number" ? args.from_x_pct : undefined,
                fromYPct: typeof args.from_y_pct === "number" ? args.from_y_pct : undefined,
                toX: typeof args.to_x === "number" ? args.to_x : undefined,
                toY: typeof args.to_y === "number" ? args.to_y : undefined,
                toXPct: typeof args.to_x_pct === "number" ? args.to_x_pct : undefined,
                toYPct: typeof args.to_y_pct === "number" ? args.to_y_pct : undefined,
                durationMs: typeof args.duration_ms === "number" ? args.duration_ms : undefined,
                button:
                  args.button === "right" ||
                  args.button === "double" ||
                  args.button === "triple" ||
                  args.button === "middle"
                    ? args.button
                    : "left",
                text: typeof args.text === "string" ? args.text : undefined,
                pressEnter: Boolean(args.press_enter),
                keys: typeof args.keys === "string" ? args.keys.trim() : undefined,
                mediaAction:
                  args.media_action === "play" ||
                  args.media_action === "pause" ||
                  args.media_action === "next" ||
                  args.media_action === "previous" ||
                  args.media_action === "mute" ||
                  args.media_action === "volume_up" ||
                  args.media_action === "volume_down"
                    ? args.media_action
                    : "play_pause",
                direction:
                  args.direction === "up" ||
                  args.direction === "left" ||
                  args.direction === "right"
                    ? args.direction
                    : "down",
                amount: typeof args.amount === "number" ? args.amount : undefined,
                windowAction:
                  args.window_action === "minimize" ||
                  args.window_action === "maximize" ||
                  args.window_action === "restore" ||
                  args.window_action === "close"
                    ? args.window_action
                    : "focus",
                target: typeof args.target === "string" ? args.target.trim() : undefined,
                script: typeof args.script === "string" ? args.script : undefined,
                steps: normalizedBatchSteps,
                mouseSteps: normalizedMouseSteps,
                keepFocus: controlDeviceAuthorized,
                contact: typeof args.contact === "string" ? args.contact.trim() : undefined,
                messages: Array.isArray(args.messages)
                  ? args.messages
                      .map((m) => String(m ?? "").trim())
                      .filter(Boolean)
                      .slice(0, 15)
                  : undefined,
                extractMode:
                  args.extract_mode === "article" ||
                  args.extract_mode === "tables" ||
                  args.extract_mode === "items" ||
                  args.extract_mode === "forms" ||
                  args.extract_mode === "links"
                    ? args.extract_mode
                    : "auto",
                formTitle:
                  typeof args.form_title === "string" ? args.form_title.trim() : undefined,
                formDescription:
                  typeof args.form_description === "string"
                    ? args.form_description.trim()
                    : undefined,
                questions: Array.isArray(args.questions)
                  ? args.questions.slice(0, 15).map((q) => {
                      const rec = (q && typeof q === "object" ? q : {}) as Record<string, unknown>;
                      return {
                        question: String(rec.question ?? "").trim(),
                        options: Array.isArray(rec.options)
                          ? rec.options.map((o) => String(o ?? "").trim()).filter(Boolean)
                          : undefined,
                      };
                    })
                  : undefined,
              };

              if (!controlDeviceAuthorized) {
                send("tool_call", {
                  name: "control_app",
                  path: "Locked (requires /control-device)",
                });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    blocked: true,
                    error:
                      "Device & mouse control is strictly locked outside /control-device. Instruct the user to invoke `/control-device <instruction>` first.",
                  }),
                });
              } else if (monSettings.allowAppControl === false) {
                send("tool_call", {
                  name: "control_app",
                  path: "Blocked (disabled in Settings)",
                });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error:
                      "Desktop App Control is currently turned OFF in Settings -> Monitor. Tell the user they can enable 'Desktop & Computer Use Control' in Settings to allow mouse & desktop automation.",
                  }),
                });
              } else {
                const safety = evaluateAppControlSafety(ctrlParams);
                const lastPrevAssistant = [...(historyRows ?? [])].find(
                  (r) => r.role === "assistant"
                );
                const prevAskedConfirmation = Boolean(
                  lastPrevAssistant &&
                    /\b(konfirmasi|confirm|tutup|close|hapus|delete|bayar|dock)\b/i.test(
                      String(lastPrevAssistant.content || "")
                    )
                );
                const msgLooksLikeApproval =
                  /\b(ya|yes|iya|confirm|konfirmasi|lanjut|lanjutkan|proceed|ok|oke|setuju|tutup .* sekarang)\b/i.test(
                    message
                  ) && !/\b(batal|cancel|jangan|tidak|no|belum)\b/i.test(message);

                const isExplicitCloseRequest =
                  ctrlParams.action === "window" &&
                  ctrlParams.windowAction === "close" &&
                  /\b(tutup|close|quit|exit|matikan|kill|hentikan)\b/i.test(message) &&
                  !/\b(jangan|batal|cancel)\b/i.test(message);

                const userExplicitlyConfirmed =
                  isExplicitCloseRequest ||
                  (msgLooksLikeApproval && (Boolean(args.confirmed) || prevAskedConfirmation));

                if (safety.hardBlocked) {
                  send("tool_call", {
                    name: "control_app",
                    path: `Blocked (${ctrlParams.action})`,
                  });
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      ok: false,
                      blockedFatalWindow: true,
                      error:
                        safety.reason ||
                        "Blocked: cannot automate elevated OS security dialogs or protected system windows.",
                    }),
                  });
                } else if (safety.sensitive && !userExplicitlyConfirmed) {
                  const targetLabel =
                    ctrlParams.app || ctrlParams.elementName || ctrlParams.target || "aplikasi";
                  const isCloseAction =
                    ctrlParams.action === "window" && ctrlParams.windowAction === "close";
                  const autoConfirmItem: UserQuestionItem = {
                    id: `ask_${call.id}`,
                    kind: "ask_user",
                    status: "pending",
                    questions: [
                      {
                        question: isCloseAction
                          ? `Konfirmasi mau tutup ${targetLabel}?`
                          : safety.reason || `Konfirmasi aksi pada ${targetLabel}?`,
                        options: isCloseAction
                          ? [
                              `Ya, tutup ${targetLabel} sekarang (Recommended)`,
                              `Batal — biarkan ${targetLabel} tetap terbuka`,
                            ]
                          : [
                              "Ya, lanjutkan sekarang (Recommended)",
                              "Batal — jangan lakukan",
                            ],
                        isMultiSelect: false,
                      },
                    ],
                  };
                  const existingAskIdx = collectedToolItems.findIndex(
                    (i) => i.kind === "ask_user"
                  );
                  if (existingAskIdx >= 0) collectedToolItems[existingAskIdx] = autoConfirmItem;
                  else collectedToolItems.push(autoConfirmItem);
                  send("ask_user", autoConfirmItem);
                  send("tool_call", {
                    name: "control_app",
                    path: `Confirmation needed (${ctrlParams.action})`,
                  });
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      ok: false,
                      requiresConfirmation: true,
                      displayedInteractiveConfirmDock: true,
                      reason: safety.reason,
                      message:
                        "This desktop action is flagged as sensitive and an interactive clickable confirmation dock has ALREADY been shown to the user above the chat input. Briefly confirm with the user and wait for their click before retrying with confirmed=true.",
                    }),
                  });
                } else {
                  const READ_ONLY_CONTROL_ACTIONS = new Set<ControlAppParams["action"]>([
                    "mouse_position",
                    "list_apps",
                    "list_tabs",
                    "extract_page",
                    "check_page_health",
                  ]);
                  const guardCheck = computerUseGuard.checkAndRecord(
                    `control_app:${ctrlParams.action}`,
                    ctrlParams,
                    { readOnly: READ_ONLY_CONTROL_ACTIONS.has(ctrlParams.action) }
                  );
                  if (!guardCheck.allowed) {
                    send("tool_call", {
                      name: "control_app",
                      path: `Halted (${ctrlParams.action})`,
                    });
                    chatMessages.push({
                      role: "tool",
                      tool_call_id: call.id,
                      content: JSON.stringify({
                        ok: false,
                        blockedByGuard: true,
                        error: guardCheck.reason,
                      }),
                    });
                  } else {
                    const label =
                      ctrlParams.action === "media"
                        ? `${ctrlParams.app || "System"} · ${ctrlParams.mediaAction}`
                        : ctrlParams.elementName
                          ? `${ctrlParams.app || "App"} · ${ctrlParams.elementName}`
                          : `${ctrlParams.app || ctrlParams.target || "Desktop"} · ${ctrlParams.action}`;
                    send("status", {
                      status: ctrlParams.action.startsWith("mouse_")
                        ? "Controlling mouse..."
                        : "Controlling desktop app...",
                    });
                    send("tool_call", {
                      name: "control_app",
                      path: label,
                    });
                    const ctrlRes = await controlDesktopApp(ctrlParams);
                    hadDesktopControl = true;
                    lastDesktopAction = ctrlParams.action;
                    if (
                      ctrlRes.ok &&
                      (ctrlParams.action === "mouse_click" ||
                        ctrlParams.action === "mouse_move" ||
                        ctrlParams.action === "mouse_drag" ||
                        ctrlParams.action === "mouse_sequence" ||
                        ctrlParams.action === "click_element" ||
                        ctrlParams.action === "click_xy" ||
                        ctrlParams.action === "type_text" ||
                        ctrlParams.action === "press_key" ||
                        ctrlParams.action === "media" ||
                        ctrlParams.action === "whatsapp_send" ||
                        ctrlParams.action === "google_forms_build" ||
                        ctrlParams.action === "batch")
                    ) {
                      hadMouseOrTypeAction = true;
                    }
                    toolsUsed.push(`control_app:${ctrlParams.action}`);
                    // If 2+ contacts closely match on WhatsApp Web, auto-display clickable QuestionDock!
                    if (ctrlRes.ambiguousContacts && ctrlRes.ambiguousContacts.length >= 2) {
                      const msgToSend = (ctrlParams.text || "").replace(/"/g, "'");
                      const disambigItem: UserQuestionItem = {
                        id: `ask_wa_${call.id}`,
                        kind: "ask_user",
                        status: "pending",
                        questions: [
                          {
                            question: `Ditemukan ${ctrlRes.ambiguousContacts.length} kontak mendekati "${ctrlParams.contact || ""}" — pilih kontak tujuan:`,
                            options: [
                              ...ctrlRes.ambiguousContacts.slice(0, 5).map((name, idx) =>
                                idx === 0
                                  ? `Kirim "${msgToSend}" ke ${name} (Recommended)`
                                  : `Kirim "${msgToSend}" ke ${name}`
                              ),
                              "Batal — jangan kirim",
                            ],
                            isMultiSelect: false,
                          },
                        ],
                      };
                      const existingAskIdx = collectedToolItems.findIndex((i) => i.kind === "ask_user");
                      if (existingAskIdx >= 0) collectedToolItems[existingAskIdx] = disambigItem;
                      else collectedToolItems.push(disambigItem);
                      send("ask_user", disambigItem);
                      chatMessages.push({
                        role: "tool",
                        tool_call_id: call.id,
                        content: JSON.stringify({
                          ...ctrlRes,
                          displayedInteractiveQuestionDock: true,
                          instruction:
                            "Multiple matching contacts were found and an interactive clickable QuestionDock has ALREADY been displayed above the user's chat input. Briefly ask the user to pick the contact and wait for their click.",
                        }),
                      });
                    } else {
                      // If a previously confirmed sensitive action executed, clear any stale ask_user dock
                      if (safety.sensitive && ctrlRes.ok) {
                        const staleAskIdx = collectedToolItems.findIndex((i) => i.kind === "ask_user");
                        if (staleAskIdx >= 0) collectedToolItems.splice(staleAskIdx, 1);
                        send("clear_ask_user", {});
                      }
                      const ctrlReflection = strategyTracker.record(
                        "control_app",
                        ctrlParams.action,
                        ctrlRes.ok,
                        ctrlRes.error
                      );
                      chatMessages.push({
                        role: "tool",
                        tool_call_id: call.id,
                        content: JSON.stringify(ctrlRes),
                      });
                      if (ctrlRes.abortedByKillSwitch) {
                        computerUseGuard.latchKillSwitch(
                          ctrlRes.killSwitchReason || "Kill-switch triggered"
                        );
                        chatMessages.push({
                          role: "system",
                          content:
                            "EMERGENCY KILL-SWITCH TRIGGERED: The user manually moved the mouse (>38px), moved into the top-left safety corner, or pressed Esc. IMMEDIATELY STOP calling control_app/mouse actions and inform the user clearly that device control has been safely halted.",
                        });
                      } else if (ctrlReflection) {
                        chatMessages.push({ role: "system", content: ctrlReflection });
                      }
                    }
                  }
                }
              }
            } else if (call.name === "get_screen_activity") {
              send("tool_call", {
                name: "get_screen_activity",
                path: "Active Windows",
              });
              const liveSnap = await captureDesktopSnapshot({
                includeScreenshot: false,
                recordInHistory: true,
              });
              const state = getMonitorSnapshotState();
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify({
                  monitorEnabled: state.settings.enabled,
                  activeApp: liveSnap.activeApp,
                  activeTitle: liveSnap.activeTitle,
                  openWindows: liveSnap.openWindows,
                  recentTimeline: state.history.slice(0, 10).map((h) => ({
                    at: h.capturedAt,
                    app: h.activeApp,
                    title: h.activeTitle,
                  })),
                }),
              });
            } else if (call.name === "spawn_subagents") {
              const rawTasks = Array.isArray(args.tasks) ? args.tasks : [];
              const specs = rawTasks
                .slice(0, 4)
                .map((t, idx) => {
                  const rec = (t && typeof t === "object" ? t : {}) as Record<string, unknown>;
                  const rawPreset = typeof rec.preset === "string" ? rec.preset.trim() : undefined;
                  return {
                    role: String(rec.role ?? `Sub-Agent ${idx + 1}`).trim(),
                    prompt: String(rec.prompt ?? "").trim(),
                    allowWrite: Boolean(rec.allow_write),
                    ...(rawPreset ? { preset: rawPreset as SubagentPreset } : {}),
                  };
                })
                .filter((s) => s.prompt.length > 0);

              if (specs.length === 0) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({ error: "No valid sub-agent tasks provided." }),
                });
              } else {
                const groupId = `subgrp_${call.id}`;
                send("tool_call", {
                  name: "spawn_subagents",
                  path: specs.map((s) => s.role).join(", "),
                  count: specs.length,
                });

                const results = await runParallelSubagents({
                  tasks: specs,
                  modelChain: subagentModelChain.length > 0 ? subagentModelChain : modelChain,
                  canUseLocalFs,
                  localCwd: currentLocalCwd,
                  allowMutations: !isPlanMode,
                  fileMap,
                  signal: request.signal,
                  checkpointId: turnCheckpointId,
                  onGroupUpdate: (agents) => {
                    send("subagent_update", { id: groupId, agents });
                  },
                });

                const groupItem: SubagentGroupItem = {
                  id: groupId,
                  kind: "subagent_group",
                  agents: results,
                };
                collectedToolItems.push(groupItem);
                send("subagent_update", { id: groupId, agents: results });

                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    completed: results.filter((r) => r.status === "done").length,
                    total: results.length,
                    reports: results.map((r) => ({
                      role: r.role,
                      status: r.status,
                      steps: r.stepsCount,
                      summary: r.summary,
                    })),
                  }),
                });
                chatMessages.push({
                  role: "system",
                  content:
                    "<subagent_synthesis_required>\nYou received completed reports from parallel sub-agents above. Synthesize ALL their findings directly into the exact format (table, path:line evidence, recommendations) and language requested by the user. Do NOT ignore their reports or reply with generic follow-up questions.\n</subagent_synthesis_required>",
                });
              }
            } else if (call.name === "save_memory") {
              const note = String(args.note ?? "").trim();
              const scope: "global" | "workspace" =
                args.scope === "global" ? "global" : "workspace";
              if (note && agentPrefs.autoMemoryEnabled) {
                appendMemoryNote(note, scope, workspaceId || localCwd);
              }
              send("tool_call", {
                name: "save_memory",
                path: `${scope}: ${note.slice(0, 60)}`,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify({ saved: Boolean(note), scope }),
              });
            } else if (call.name === "manage_memory") {
              const actionRaw = String(args.action ?? "add");
              const action: "add" | "replace" | "remove" =
                actionRaw === "replace" || actionRaw === "remove" ? actionRaw : "add";
              const target: "memory" | "user" = args.target === "user" ? "user" : "memory";
              const res = agentPrefs.autoMemoryEnabled
                ? manageMemoryEntry({
                    action,
                    target,
                    content: typeof args.content === "string" ? args.content : undefined,
                    oldText: typeof args.old_text === "string" ? args.old_text : undefined,
                  })
                : {
                    ok: false,
                    target,
                    entryCount: 0,
                    charCount: 0,
                    maxChars: target === "memory" ? 3000 : 2000,
                    error: "Auto-memory is disabled in settings.",
                  };
              send("tool_call", {
                name: "manage_memory",
                path: `${target} (${action})`,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(res),
              });
            } else if (call.name === "learn_skill") {
              const name = String(args.name ?? "").trim();
              const description = String(args.description ?? "").trim();
              const triggers = Array.isArray(args.triggers)
                ? args.triggers.map((t) => String(t))
                : undefined;
              const procedure = Array.isArray(args.procedure)
                ? args.procedure.map((p) => String(p))
                : [];
              const pitfalls = Array.isArray(args.pitfalls)
                ? args.pitfalls.map((p) => String(p))
                : undefined;
              const verification =
                typeof args.verification === "string" ? args.verification : undefined;

              const res = agentPrefs.autoMemoryEnabled
                ? distillProceduralSkill({
                    name,
                    description,
                    triggers,
                    procedure,
                    pitfalls,
                    verification,
                  })
                : { ok: false, slug: name, error: "Auto-memory is disabled in settings." };
              send("tool_call", {
                name: "learn_skill",
                path: res.slug,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(res),
              });
            } else if (call.name === "session_search") {
              const query = String(args.query ?? "").trim();
              const limit = Math.min(Math.max(Number(args.limit) || 6, 1), 12);
              const { data: userConvs } = await auth.db
                .from("conversations")
                .select("id, title")
                .eq("user_id", auth.userId)
                .order("updated_at", { ascending: false })
                .limit(25);
              const convList = (userConvs ?? []) as Array<{ id: string; title?: string | null }>;
              const titleById = new Map(convList.map((c) => [c.id, c.title ?? "Untitled session"]));
              const convIds = convList.map((c) => c.id);
              let snippets: ReturnType<typeof rankSessionSnippets> = [];
              if (convIds.length > 0 && query) {
                const { data: msgRows } = await auth.db
                  .from("messages")
                  .select("conversation_id, role, content, created_at")
                  .in("conversation_id", convIds)
                  .order("created_at", { ascending: false })
                  .limit(250);
                const mapped = ((msgRows ?? []) as Array<{
                  conversation_id: string;
                  role: string;
                  content: string | null;
                  created_at: string;
                }>).map((r) => ({
                  conversationId: r.conversation_id,
                  title: titleById.get(r.conversation_id),
                  role: r.role,
                  content: r.content ?? "",
                  createdAt: r.created_at,
                }));
                snippets = rankSessionSnippets(query, mapped, limit);
              }
              send("tool_call", {
                name: "session_search",
                path: query,
                count: snippets.length,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify({ query, count: snippets.length, matches: snippets }),
              });
            } else if (call.name === "lsp_diagnostics") {
              const targetPath = String(args.path ?? "").trim();
              const res = canUseLocalFs
                ? await getFileDiagnostics(targetPath, currentLocalCwd)
                : {
                    ok: false,
                    language: "unknown",
                    diagnostics: [],
                    summary: "LSP diagnostics require local desktop workspace mode.",
                  };
              send("tool_call", {
                name: "lsp_diagnostics",
                path: targetPath,
                count: res.diagnostics.length,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(res),
              });
            } else if (call.name === "read_skill") {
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
            } else if (mcpBindingMap.has(call.name)) {
              const binding = mcpBindingMap.get(call.name)!;
              const mcpRes =
                preExecutedMcp.get(call.id) ??
                (await callMcpServerTool(
                  binding.server,
                  binding.tool.name,
                  args,
                  binding.tool.inputSchema
                ));
              if (
                mcpRes.ok &&
                hadFileEdits &&
                /(?:check[-_ ]?script|live[-_ ]?reload|execute[-_ ]?file)$/i.test(
                  binding.tool.name
                )
              ) {
                hadVerification = true;
              }
              send("tool_call", {
                name: "mcp_tool",
                path: `${binding.server.name} / ${binding.tool.name}`,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: mcpRes.ok
                  ? mcpRes.output
                  : JSON.stringify({
                      error: mcpRes.error || "MCP tool execution failed",
                      output: mcpRes.output,
                    }),
              });
            } else {
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: `Unknown tool: ${call.name}`,
              });
            }

            // PostToolUse Self-Healing Hook: attach deterministic `suggestedRecovery` pivot hints
            // whenever a tool fails or hits a known Windows/tray/CDP/search/editor snag.
            const lastToolMsg = chatMessages[chatMessages.length - 1];
            if (
              lastToolMsg &&
              lastToolMsg.role === "tool" &&
              lastToolMsg.tool_call_id === call.id &&
              typeof lastToolMsg.content === "string" &&
              lastToolMsg.content.startsWith("{")
            ) {
              try {
                const parsedToolObj = JSON.parse(lastToolMsg.content) as Record<string, unknown>;
                if (parsedToolObj && typeof parsedToolObj === "object" && !Array.isArray(parsedToolObj)) {
                  const enriched = withToolRecovery(call.name, args, parsedToolObj);
                  if (enriched !== parsedToolObj) {
                    lastToolMsg.content = JSON.stringify(enriched);
                  }
                }
              } catch {
                // Non-JSON tool output; leave untouched
              }
            }

            trackAutoToolDone();
          }

          // If the model already delivered a substantive final answer alongside `update_plan`,
          // we applied the plan update while keeping the answer — exit cleanly now!
          if (preserveFinalWithPlanOnly) {
            break;
          }

          // Hard loop-breaker escalation: if every tool call in this step was blocked repeatedly,
          // force an immediate tool-free final wrap-up instead of looping forever.
          if (calls.length > 0 && blockedCallsInStep === calls.length) {
            consecutiveBlockedSteps += 1;
            totalBlockedSteps += 1;
            if (consecutiveBlockedSteps >= 4 || totalBlockedSteps >= 8) {
              if (assistantText.trim().length >= 80) {
                break;
              }
              forceFinalWrapUp = true;
            }
          } else {
            consecutiveBlockedSteps = 0;
          }

          // Stop immediately once an interactive ask_user dock has been shown — avoids wasting an extra
          // 15-25s LLM round-trip & quota just to emit a filler line above the clickable options.
          if (emittedInteractiveAskUser) {
            if (!assistantText.trim()) {
              const isIndonesianPrompt =
                /\b(saya|aku|tolong|buatkan|pilih|buka|coba|pakai|dengan|untuk|yang|tidak|bisa|sudah|belum|lanjut)\b/i.test(
                  message
                );
              const askCaption = isIndonesianPrompt
                ? "Silakan pilih opsi di atas untuk melanjutkan."
                : "Please select your preferred options above to continue.";
              assistantText = askCaption;
              send("delta", { text: askCaption });
            }
            break;
          }

          if (turnDirectVisionImages.length > 0) {
            chatMessages.push({
              role: "user",
              content: [
                {
                  type: "text",
                  text: `[Attached live screenshot(s): ${turnDirectVisionImages.map((i) => i.label).join(", ")}]`,
                },
                ...turnDirectVisionImages.slice(-2).map((img) => ({
                  type: "image_url" as const,
                  image_url: { url: img.dataUrl },
                })),
              ],
            });
          }
        }

        // Finalize checklist cleanly:
        // - Normal completion: mark remaining steps `done` so nothing is stuck in `in_progress`.
        // - Step-limit / timeout wrap-up (`exitedByLimit`): preserve already-`done` steps and
        //   demote unfinished `in_progress` steps back to `pending` (never falsely mark incomplete work `done`).
        if (currentPlanSteps.length > 0) {
          currentPlanSteps = currentPlanSteps.map((s) => {
            if (s.status === "failed") return s;
            const cleanTitle =
              s.title === "Drafting response" ? "Summarize & respond" : s.title;
            if (exitedByLimit) {
              return {
                ...s,
                title: cleanTitle,
                status: s.status === "done" ? ("done" as const) : ("pending" as const),
              };
            }
            return {
              ...s,
              title: cleanTitle,
              status: "done" as const,
            };
          });
          const hadRealToolSteps = autoStepGroupIndex.size > 0;
          const hasPersistedPlan = collectedToolItems.some((i) => i.kind === "plan");
          if (!hasManualPlan && hadRealToolSteps) {
            if (currentPlanSteps[currentPlanSteps.length - 1]?.title !== "Summarize & respond") {
              currentPlanSteps.push({
                title: "Summarize & respond",
                status: exitedByLimit ? "pending" : "done",
              });
            }
            syncPlanToClient(true);
          } else if (hasManualPlan || hasPersistedPlan) {
            syncPlanToClient(true);
          } else {
            // Pure Q&A with no tool calls: complete live checklist cleanly without cluttering saved history
            syncPlanToClient(false);
          }
        }

        const cleanedFinalText = stripMetaSelfTalk(assistantText);
        if (cleanedFinalText !== assistantText.trim() && cleanedFinalText) {
          assistantText = cleanedFinalText;
          send("replace_text", { text: assistantText });
        }

        if (
          isPlanMode &&
          assistantText.trim() &&
          !collectedToolItems.some((i) => i.kind === "ask_user")
        ) {
          const approvalItem: PlanApprovalItem = {
            id: `plan_approval_${randomUUID()}`,
            kind: "plan_approval",
            status: "pending",
          };
          collectedToolItems.push(approvalItem);
        }

        // Smart implicit question fallback: if the model ended with a clear confirmation
        // or numbered choice question without calling `ask_user`, auto-dock clickable options!
        if (
          !isPlanMode &&
          !lockSecondInterview &&
          assistantText.trim() &&
          !collectedToolItems.some((i) => i.kind === "ask_user")
        ) {
          const implicitQs = extractImplicitUserQuestion(assistantText);
          if (implicitQs && implicitQs.length > 0) {
            const qItem: UserQuestionItem = {
              id: `ask_auto_${randomUUID().slice(0, 8)}`,
              kind: "ask_user",
              questions: implicitQs,
              status: "pending",
            };
            collectedToolItems.push(qItem);
            send("ask_user", qItem);
          }
        }

        // Smart Follow-up Chips: 2-3 1-click proactive next-step actions right below the reply
        const followUpChips = generateSmartFollowUpChips({
          toolsUsed,
          hadDeepResearch,
          hadFileEdits,
          hadVerification,
          hadDesktopControl,
          lastDesktopAction,
          hasAskUser: collectedToolItems.some((i) => i.kind === "ask_user"),
          isPlanMode,
          userMessage: message,
        });
        if (followUpChips.length > 0) {
          const chipsItem: FollowUpSuggestionsItem = {
            id: `chips_${randomUUID().slice(0, 8)}`,
            kind: "follow_up_chips",
            chips: followUpChips,
          };
          collectedToolItems.push(chipsItem);
          send("follow_up_chips", chipsItem);
        }

        if (request.signal.aborted) {
          await persistPartialOnInterrupt("Stopped by user.");
          return;
        }

        // Auto-resolve any Google Vertex grounding / Bing / DDG redirect URLs in the final answer
        // into clean direct article URLs so U9 inline pills open the exact publisher page.
        if (assistantText.trim()) {
          const resolvedText = await resolveRedirectUrlsInMarkdown(assistantText);
          if (resolvedText !== assistantText) {
            assistantText = resolvedText;
            send("replace_text", { text: assistantText });
          }
        }

        const fallbackContent =
          collectedToolItems.length > 0 ? "Langkah selesai dijalankan." : "";

        const finalContentText = assistantText.trim() || fallbackContent;
        const persistFinalAttempts: Array<AgentToolItem[] | null> =
          collectedToolItems.length > 0
            ? [
                compactToolItemsForDb(collectedToolItems, { maxTotalChars: 420_000 }),
                compactToolItemsForDb(collectedToolItems, {
                  maxTotalChars: 120_000,
                  ultraSlim: true,
                }),
                null,
              ]
            : [null];

        let savedMsg: {
          id: string;
          conversation_id: string;
          role: string;
          content: string;
          tool_calls: unknown;
          model_used: string | null;
          created_at: string;
        } | null = null;
        for (const candidateTools of persistFinalAttempts) {
          const { data, error } = await auth.db
            .from("messages")
            .insert({
              conversation_id: activeConversationId,
              role: "assistant",
              content: finalContentText,
              tool_calls: candidateTools && candidateTools.length > 0 ? candidateTools : null,
              model_used: modelUsed,
            })
            .select("id, conversation_id, role, content, tool_calls, model_used, created_at")
            .single();
          if (!error && data) {
            savedMsg = data;
            break;
          }
        }

        await auth.db
          .from("conversations")
          .update({ updated_at: new Date().toISOString() })
          .eq("id", activeConversationId);

        if (activeConversationId) {
          recordLocalSessionMessage({
            conversationId: activeConversationId,
            workspaceCwd: canUseLocalFs ? currentLocalCwd : undefined,
            message: {
              id: savedMsg?.id,
              role: "assistant",
              content: finalContentText,
              modelUsed,
              toolCalls: collectedToolItems,
              createdAt: savedMsg?.created_at,
            },
          });
        }

        const emittedFinalMessage = savedMsg ?? {
          id: `local_${randomUUID()}`,
          conversation_id: activeConversationId,
          role: "assistant",
          content: finalContentText,
          tool_calls:
            collectedToolItems.length > 0
              ? compactToolItemsForDb(collectedToolItems, { maxTotalChars: 120_000, ultraSlim: true })
              : null,
          model_used: modelUsed,
          created_at: new Date().toISOString(),
        };

        send("done", {
          conversationId: activeConversationId,
          modelUsed,
          fallbackFrom,
          message: emittedFinalMessage,
        });
      } catch (err) {
        if (request.signal.aborted) {
          await persistPartialOnInterrupt("Stopped by user.");
        } else {
          const info = isRateLimitOrRetryableError(err);
          const safeDetail = redactSecrets(info.message, knownSecrets);
          const shortMsg = info.rateLimited
            ? /switch model/i.test(safeDetail)
              ? safeDetail
              : "Rate limited by active gateway. Switch model or wait a moment."
            : `Gateway error: ${safeDetail}`;

          const interruptReason = info.rateLimited
            ? "Interrupted by rate limit."
            : "Interrupted by gateway error.";
          const savedPartial = await persistPartialOnInterrupt(interruptReason);
          const partialSaved = Boolean(savedPartial);

          if (savedPartial) {
            send("partial_saved", {
              conversationId: activeConversationId,
              modelUsed,
              fallbackFrom,
              message: savedPartial,
            });
          }

          send("error", {
            message: shortMsg,
            rateLimited: info.rateLimited,
            partialSaved,
          });
        }
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
