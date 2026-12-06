import "server-only";
import type OpenAI from "openai";
import { randomUUID } from "crypto";
import {
  getClientForModel,
  isRateLimitOrRetryableError,
  markModelTemporarilyUnavailable,
} from "@/lib/llm";
import {
  executeLocalShellCommand,
  formatFileWithLineNumbers,
  listLocalEntries,
  readLocalFile,
  resolveLocalPath,
  writeLocalFile,
} from "@/lib/local-fs";
import {
  compressConversationHistory,
  ToolLoopBreaker,
  validateDestructiveOverwrite,
  type ChatCompressionMessage,
} from "@/lib/bitter-guards";
import {
  extractFallbackToolCalls,
  normalizeToolCalls,
  sanitizeHistoryAssistantText,
} from "@/lib/stream-guard";
import { recordFileCheckpointSnapshot } from "@/lib/checkpoints";
import {
  buildDependencyGraph,
  editLocalFileSurgical,
  findSymbolInWorkspace,
  searchCodeInWorkspace,
} from "@/lib/code-intel";
import { runGitInspect, runProjectVerification } from "@/lib/project-intel";
import { evaluateLocalCommandPolicy } from "@/lib/command-policy";
import { runDeepResearch } from "@/lib/deep-research";
import { scanProposedCodeQuality } from "@/lib/code-quality";
import { runWebSearch, scrapeWebUrl } from "@/lib/web-tools";
import { resolveDesktopFastModelChain, type AvailableModel } from "@/lib/models";
import type { SubagentRunResult } from "@/lib/types";

export type SubagentPreset =
  | "planner"
  | "verifier"
  | "reviewer"
  | "coder"
  | "researcher"
  | "custom";

export interface SubagentTaskSpec {
  role: string;
  prompt: string;
  allowWrite?: boolean;
  preset?: SubagentPreset;
}

export interface AutoSubagentPlanInput {
  message: string;
  enabled: boolean;
  canUseLocalFs: boolean;
  hasWorkspaceFiles: boolean;
  hasImageAttachment?: boolean;
  hasSourceCodeFiles?: boolean;
  isDesktopControlTurn: boolean;
  autoDeepResearch: boolean;
  isPlanMode?: boolean;
}

export interface AutoSubagentPlan {
  reason: "audit_investigate" | "multi_module_build" | "explicit_parallel";
  tasks: SubagentTaskSpec[];
}

const CLI_MODEL_PREFIX_RE = /^(antigravity|gemini-cli|claude-cli|codex-cli)::/i;

/**
 * Prioritizes fast, tool-capable non-CLI API models for parallel sub-agents so they run truly
 * concurrently without contending on single-session CLI daemons (like Antigravity ACP) or
 * draining CLI quotas, falling back cleanly if only CLI models exist.
 */
export function resolveSubagentModelChain(
  liveModels: AvailableModel[],
  fallbackChain: string[]
): string[] {
  const nonCliLive = liveModels.filter(
    (m) => !CLI_MODEL_PREFIX_RE.test(m.id) && m.supportsTools !== false
  );
  const nonCliFallback = fallbackChain.filter((id) => !CLI_MODEL_PREFIX_RE.test(id));
  const fastNonCli = resolveDesktopFastModelChain(nonCliLive, nonCliFallback).filter(
    (id) => !CLI_MODEL_PREFIX_RE.test(id)
  );

  const ordered: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (id: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    ordered.push(id);
  };

  for (const id of fastNonCli) pushUnique(id);
  for (const id of nonCliFallback) pushUnique(id);
  for (const id of fallbackChain) pushUnique(id);
  return ordered;
}

/**
 * Decides whether Bitter AI should auto-spawn lightweight parallel read-only specialist sub-agents
 * before the coordinator's Step 0. Returns `null` for trivial prompts, empty folders, desktop
 * control, or deep research turns so simple requests stay instant with zero overhead.
 */
export function planAutoSubagents(input: AutoSubagentPlanInput): AutoSubagentPlan | null {
  if (!input.enabled || !input.canUseLocalFs || !input.hasWorkspaceFiles) {
    return null;
  }
  if (input.isDesktopControlTurn || input.autoDeepResearch) {
    return null;
  }
  if (input.hasImageAttachment || input.hasSourceCodeFiles === false) {
    return null;
  }

  const trimmed = input.message.trim();
  if (trimmed.length < 22) {
    return null;
  }

  // Never spawn codebase scouts for visual screenshot / single-image / PDF / slide audits
  if (
    /\b(audit\s+visual|screenshot|tangkapan\s+layar|gambar\s+ini|foto\s+ini|pdf\s+ini|slide\s+ini|pptx)\b/i.test(
      trimmed
    )
  ) {
    return null;
  }

  const lower = trimmed.toLowerCase();

  // Never auto-spawn on trivial confirmations, slash commands, or pure greetings
  if (
    /^(\/|halo|hai|hi|hello|oke|ok|lanjut|gas|siap|makasih|thanks|terima kasih)\b/.test(lower) &&
    trimmed.length < 48
  ) {
    return null;
  }

  const clippedRequest = trimmed.slice(0, 700);

  const isExplicitParallel =
    /\b(sub-?agents?|paralel|parallel|spawn|bandingkan\s+modul|compare\s+(?:modules|files|implementations))\b/i.test(
      trimmed
    );

  const isAuditOrInvestigate =
    /\b(audit|analisa\s+mendalam|analisis\s+mendalam|deep\s+(?:dive|analysis|audit)|investigate|investigasi|diagnos[ae]|root\s+cause|kenapa\s+(?:error|gagal|berat|lambat|lemot|crash|lag)|why\s+is\s+(?:it|this)\s+(?:slow|failing|crashing|heavy)|optimi[sz]e|optimasi|performa|performance|bottleneck|memory\s+leak|security\s+(?:audit|review)|review\s+(?:codebase|project|pr|diff)|cek\s+semua|arsitektur|architecture)\b/i.test(
      trimmed
    );

  const isMultiModuleBuild =
    /\b(refactor|migra(?:si|te|tion)|redesign|rombak|full-?stack|end-to-end|seluruh\s+(?:project|proyek|aplikasi|app|codebase)|semua\s+(?:halaman|komponen|modul|file)|multi-?file|across\s+the\s+(?:codebase|project|app))\b/i.test(
      trimmed
    );

  if (isExplicitParallel) {
    return {
      reason: "explicit_parallel",
      tasks: [
        {
          role: "Codebase Explorer",
          preset: "researcher",
          allowWrite: false,
          prompt: `Locate the exact files, symbols, and call chains relevant to this user request:\n"${clippedRequest}"\nReturn a concise path:line evidence pack (max 10 bullets) with zero speculation.`,
        },
        {
          role: "Quality & Risk Auditor",
          preset: "reviewer",
          allowWrite: false,
          prompt: `Inspect git status/diff and code quality, bottlenecks, or edge cases related to:\n"${clippedRequest}"\nReturn severity-ranked factual findings with exact path:line citations.`,
        },
      ],
    };
  }

  if (isAuditOrInvestigate) {
    return {
      reason: "audit_investigate",
      tasks: [
        {
          role: "Codebase Explorer",
          preset: "researcher",
          allowWrite: false,
          prompt: `Map the exact files, key functions, and dependency hubs involved in:\n"${clippedRequest}"\nUse search_code, find_symbol, and get_dependency_graph. Return a tight path:line map (max 10 bullets).`,
        },
        {
          role: "Diagnostics & Hotspots Reviewer",
          preset: "reviewer",
          allowWrite: false,
          prompt: `Inspect git_inspect and relevant code paths for root causes, performance/CPU/RAM bottlenecks, bugs, or regressions related to:\n"${clippedRequest}"\nReturn ranked evidence with exact path:line references.`,
        },
      ],
    };
  }

  if (isMultiModuleBuild) {
    return {
      reason: "multi_module_build",
      tasks: [
        {
          role: "Architecture Scout",
          preset: "planner",
          allowWrite: false,
          prompt: `Identify existing files, shared components, APIs, and project conventions relevant to:\n"${clippedRequest}"\nReturn exact file paths to reuse or update so edits stay consistent and minimal.`,
        },
        {
          role: "Impact & Regression Reviewer",
          preset: "reviewer",
          allowWrite: false,
          prompt: `Check callers, types, and verification scripts impacted by:\n"${clippedRequest}"\nReturn key risks, affected files, and the exact verification commands to run after edits.`,
        },
      ],
    };
  }

  return null;
}

interface RunSubagentOptions {
  spec: SubagentTaskSpec;
  modelChain: string[];
  canUseLocalFs: boolean;
  localCwd: string;
  allowMutations: boolean;
  fileMap: Map<string, string>;
  signal: AbortSignal;
  checkpointId?: string;
  maxSteps?: number;
  perStepTimeoutMs?: number;
  onProgress?: (update: SubagentRunResult) => void;
  onStepLabel?: (label: string) => void;
}

const EXPLICIT_SUBAGENT_PRESETS = new Set<SubagentPreset>([
  "planner",
  "verifier",
  "reviewer",
  "coder",
  "researcher",
]);

/**
 * Maps an explicit preset or freeform role label to a specialized sub-agent preset.
 */
export function resolveSubagentPreset(role: string, explicitPreset?: string): SubagentPreset {
  if (explicitPreset && EXPLICIT_SUBAGENT_PRESETS.has(explicitPreset as SubagentPreset)) {
    return explicitPreset as SubagentPreset;
  }
  const lower = role.toLowerCase();
  if (/\b(plan|planner|architect|design)\b/.test(lower)) return "planner";
  if (/\b(verify|verifier|test|qa|check)\b/.test(lower)) return "verifier";
  if (/\b(review|reviewer|audit|security|lint)\b/.test(lower)) return "reviewer";
  if (/\b(code|coder|implement|fix|refactor|engineer|dev)\b/.test(lower)) return "coder";
  if (/\b(research|researcher|explore|investigate|docs|web)\b/.test(lower)) return "researcher";
  return "custom";
}

/**
 * Returns execution capabilities and role-specific instructions for a sub-agent preset.
 */
export function getSubagentCapabilities(
  preset: SubagentPreset,
  canUseLocalFs: boolean,
  allowWrite: boolean
): { canWrite: boolean; canVerify: boolean; systemGuidance: string } {
  switch (preset) {
    case "planner":
      return {
        canWrite: false,
        canVerify: false,
        systemGuidance:
          "Focus exclusively on inspecting the codebase, symbols, and dependency graph without mutating files. Return an ordered implementation plan citing exact verified file paths, risks, and verification commands.",
      };
    case "verifier":
      return {
        canWrite: false,
        canVerify: canUseLocalFs,
        systemGuidance:
          "Run run_verification and inspect git diffs/errors without mutating files. Return exact exit codes and failing file:line evidence.",
      };
    case "reviewer":
      return {
        canWrite: false,
        canVerify: canUseLocalFs,
        systemGuidance:
          "Inspect git diffs and code for bugs, security issues, and regressions. Return severity-ranked findings citing exact path:line locations.",
      };
    case "coder":
      return {
        canWrite: Boolean(allowWrite && canUseLocalFs),
        canVerify: canUseLocalFs,
        systemGuidance:
          "Read target files before editing, apply minimal surgical edits, and verify changes with run_verification.",
      };
    case "researcher":
      return {
        canWrite: false,
        canVerify: false,
        systemGuidance:
          "Gather live web documentation or codebase facts and return a concise evidence pack with exact URL or file citations.",
      };
    case "custom":
    default:
      return {
        canWrite: Boolean(allowWrite && canUseLocalFs),
        canVerify: Boolean(allowWrite && canUseLocalFs),
        systemGuidance:
          "Complete your assigned subtask carefully using only verified tool outputs.",
      };
  }
}

function buildSubagentTools(
  canUseLocalFs: boolean,
  canWrite: boolean,
  canVerify: boolean,
  localCwd: string
): OpenAI.Chat.Completions.ChatCompletionTool[] {
  const tools: OpenAI.Chat.Completions.ChatCompletionTool[] = [
    {
      type: "function",
      function: {
        name: "list_files",
        description: canUseLocalFs
          ? `List files and folders in ${localCwd} or a given path.`
          : "List workspace files.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Optional folder path" },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "read_file",
        description: "Read a file's contents with 1-based line numbers (code, text, JSON, PDF, DOCX, XLSX).",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "File path to read" },
            start_line: { type: "number", description: "Optional 1-based start line" },
            end_line: { type: "number", description: "Optional 1-based end line" },
          },
          required: ["path"],
        },
      },
    },
    ...(canUseLocalFs
      ? [
          {
            type: "function" as const,
            function: {
              name: "search_code",
              description: "Fast ripgrep-style search across codebase files returning file:line matches.",
              parameters: {
                type: "object",
                properties: {
                  query: { type: "string", description: "Text or regex pattern to search" },
                  path: { type: "string", description: "Optional subfolder" },
                  extension: { type: "string", description: "Optional extension filter (e.g. ts, tsx, py, rs)" },
                },
                required: ["query"],
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "find_symbol",
              description: "Find symbol definitions and all callers/references across the codebase.",
              parameters: {
                type: "object",
                properties: {
                  symbol: { type: "string", description: "Function, class, type, or variable name" },
                },
                required: ["symbol"],
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "get_dependency_graph",
              description: "Analyze import/export dependency graph and reverse importers for a file or workspace.",
              parameters: {
                type: "object",
                properties: {
                  focus_file: { type: "string", description: "Optional relative file path to inspect" },
                },
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "git_inspect",
              description: "Inspect Git status, diff, staged changes, log, or blame in the workspace.",
              parameters: {
                type: "object",
                properties: {
                  mode: { type: "string", enum: ["status", "diff", "staged", "log", "blame"] },
                  target: { type: "string" },
                },
                required: ["mode"],
              },
            },
          },
        ]
      : []),
    {
      type: "function",
      function: {
        name: "deep_research",
        description:
          "Run Bitter Deep Research multi-angle parallel web investigation across live sources and return a numbered evidence pack.",
        parameters: {
          type: "object",
          properties: {
            topic: { type: "string", description: "Research topic" },
            max_sources: { type: "number", description: "Max unique sources (3-6)" },
          },
          required: ["topic"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "web_search",
        description: "Search the live internet and return titles, URLs, and snippets.",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "Search query" },
            max_results: { type: "number", description: "Max results (1-8)" },
          },
          required: ["query"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "scrape_url",
        description: "Scrape a public URL into clean Markdown.",
        parameters: {
          type: "object",
          properties: {
            url: { type: "string", description: "Public http/https URL" },
          },
          required: ["url"],
        },
      },
    },
  ];

  if (canUseLocalFs && canVerify) {
    tools.push({
      type: "function",
      function: {
        name: "run_verification",
        description: "Run the project's typecheck, lint, test, or build verification automatically.",
        parameters: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["auto", "typecheck", "lint", "test", "build"] },
          },
        },
      },
    });
  }

  if (canUseLocalFs && canWrite) {
    tools.push(
      {
        type: "function",
        function: {
          name: "edit_file",
          description: "Surgically replace an exact existing code block in a local file.",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string", description: "Local file path" },
              target: { type: "string", description: "Exact existing text block" },
              replacement: { type: "string", description: "Replacement text block" },
              replace_all: { type: "boolean" },
            },
            required: ["path", "target", "replacement"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "write_file",
          description: "Create or overwrite a local file on disk.",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string", description: "Local file path" },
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
          description: "Run a safe shell command in the workspace directory.",
          parameters: {
            type: "object",
            properties: {
              command: { type: "string" },
            },
            required: ["command"],
          },
        },
      }
    );
  }

  return tools;
}

function stripRawToolMarkup(text: string): string {
  const cleaned = sanitizeHistoryAssistantText(text)
    .replace(/<tool_call\b[^>]*>[\s\S]*?<\/tool_call>/gi, "")
    .replace(/<tool_call\b[^>]*>[\s\S]*$/gi, "")
    .replace(/<function=[^>]*>[\s\S]*?<\/function>/gi, "");
  return cleaned.trim();
}

export async function runSingleSubagent(opts: RunSubagentOptions): Promise<SubagentRunResult> {
  const {
    spec,
    modelChain,
    canUseLocalFs,
    localCwd,
    allowMutations,
    fileMap,
    signal,
    maxSteps = 8,
    perStepTimeoutMs = 35_000,
    onProgress,
    onStepLabel,
  } = opts;

  const id = `sub_${randomUUID().slice(0, 8)}`;
  const t0 = Date.now();
  const preset = resolveSubagentPreset(spec.role, spec.preset);
  const caps = getSubagentCapabilities(
    preset,
    canUseLocalFs,
    Boolean(spec.allowWrite && allowMutations)
  );
  const canWrite = caps.canWrite;
  const canVerify = caps.canVerify;
  const tools = buildSubagentTools(canUseLocalFs, canWrite, canVerify, localCwd);
  const loopBreaker = new ToolLoopBreaker(3, 5);
  const subCheckpointId = opts.checkpointId || `cp_sub_${Date.now()}_${id}`;

  const state: SubagentRunResult = {
    id,
    role: spec.role.trim() || "Sub-Agent",
    prompt: spec.prompt.trim(),
    status: "running",
    stepsCount: 0,
    summary: "",
  };
  onProgress?.({ ...state });

  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    {
      role: "system",
      content: [
        `You are a focused Bitter AI Sub-Agent assigned the role: "${state.role}" (Preset: ${preset}).`,
        `Working directory: ${localCwd}`,
        `Permissions: ${canWrite ? "Read, Verify, Web Research, and Write Local Files" : canVerify ? "Read-Only, Project Verification, & Web Research" : "Read-Only & Web Research"}.`,
        caps.systemGuidance,
        "Complete your assigned subtask thoroughly using your tools, then return a concise, high-signal, factual report (file paths, findings, code details, or changes made) for the coordinator agent.",
      ].join("\n"),
    },
    {
      role: "user",
      content: state.prompt,
    },
  ];

  const callModelWithTimeout = async (
    withTools: boolean
  ): Promise<OpenAI.Chat.Completions.ChatCompletionMessage> => {
    let lastErr: unknown = null;
    for (const candidate of modelChain.slice(0, 6)) {
      const { client, upstreamModel } = getClientForModel(candidate);
      const attemptAbort = new AbortController();
      let timedOut = false;
      const onParentAbort = () => attemptAbort.abort();
      signal.addEventListener("abort", onParentAbort, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        attemptAbort.abort();
      }, perStepTimeoutMs);

      try {
        const resp = await client.chat.completions.create(
          {
            model: upstreamModel,
            messages,
            ...(withTools ? { tools } : {}),
            max_tokens: 2400,
          },
          { signal: attemptAbort.signal }
        );
        const msg = resp.choices?.[0]?.message;
        if (msg) {
          state.modelUsed = candidate;
          return msg;
        }
      } catch (err) {
        lastErr = timedOut
          ? new Error(`Sub-agent model ${candidate} timed out`)
          : err;
        if (signal.aborted) throw err;
        const info = isRateLimitOrRetryableError(lastErr);
        if (timedOut || info.retryable) {
          markModelTemporarilyUnavailable(candidate);
        }
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", onParentAbort);
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("Sub-agent model failed");
  };

  try {
    let finalSummary = "";
    let endedOnToolCalls = false;
    let editedAnyFile = false;
    let verifiedProject = false;
    let autoVerifyRan = false;
    const boundedMaxSteps = Math.max(4, Math.min(18, maxSteps));

    for (let step = 0; step < boundedMaxSteps; step++) {
      if (signal.aborted) {
        throw new Error("Aborted");
      }

      if (step > 0) {
        const compressed = compressConversationHistory(
          messages as unknown as ChatCompressionMessage[],
          32_000
        );
        messages.splice(
          0,
          messages.length,
          ...(compressed as unknown as OpenAI.Chat.Completions.ChatCompletionMessageParam[])
        );
      }

      const responseMsg = await callModelWithTimeout(true);
      const contentText = (responseMsg.content || "").trim();
      let toolCalls = responseMsg.tool_calls ?? [];

      if (toolCalls.length === 0 && contentText) {
        const fallback = normalizeToolCalls(extractFallbackToolCalls(contentText));
        if (fallback.length > 0) {
          toolCalls = fallback.map((fc) => ({
            id: fc.id,
            type: "function" as const,
            function: {
              name: fc.name,
              arguments: fc.arguments,
            },
          }));
        }
      }

      const cleanedText = stripRawToolMarkup(contentText);
      if (cleanedText) {
        finalSummary = cleanedText;
      }

      if (toolCalls.length === 0) {
        // Autonomous self-heal verification for background coding agents
        if (canWrite && editedAnyFile && !verifiedProject && !autoVerifyRan && step < boundedMaxSteps - 1) {
          autoVerifyRan = true;
          onStepLabel?.("Running automatic verification...");
          const ver = await runProjectVerification(localCwd, "auto");
          if (ver.exitCode === 0) {
            verifiedProject = true;
            endedOnToolCalls = false;
            break;
          }
          messages.push({
            role: "assistant",
            content: contentText || "Applied edits.",
          });
          messages.push({
            role: "user",
            content: `Verification failed (${ver.command}, exit ${ver.exitCode}). Fix ALL errors below with edit_file and re-run run_verification:\n${(ver.output || "").slice(0, 4000)}`,
          });
          continue;
        }
        endedOnToolCalls = false;
        break;
      }

      endedOnToolCalls = true;
      messages.push({
        role: "assistant",
        content: responseMsg.content ?? null,
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        state.stepsCount += 1;
        onProgress?.({ ...state });
        onStepLabel?.(`${tc.function.name}`);

        let args: Record<string, unknown> = {};
        try {
          args = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch {
          args = {};
        }

        const resolvedLoopPath =
          canUseLocalFs && typeof args.path === "string" && args.path.trim()
            ? resolveLocalPath(args.path, localCwd)
            : typeof args.path === "string"
              ? args.path
              : undefined;
        const loopCheck = loopBreaker.checkAndRecord(
          tc.function.name,
          tc.function.arguments || "{}",
          resolvedLoopPath
        );
        if (!loopCheck.allowed) {
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify({
              blocked: true,
              reason: loopCheck.reason,
              error: loopCheck.message,
            }),
          });
          continue;
        }

        let toolOut = "";
        if (tc.function.name === "list_files") {
          if (canUseLocalFs) {
            const listed = listLocalEntries(
              typeof args.path === "string" ? args.path : undefined,
              localCwd
            );
            toolOut = JSON.stringify(listed);
          } else {
            toolOut = JSON.stringify({ entries: Array.from(fileMap.keys()) });
          }
        } else if (tc.function.name === "read_file") {
          const p = String(args.path ?? "");
          const startLine = typeof args.start_line === "number" ? args.start_line : undefined;
          const endLine = typeof args.end_line === "number" ? args.end_line : undefined;
          onStepLabel?.(`Read ${p.split(/[\\/]/).pop() || p}`);
          if (canUseLocalFs) {
            const res = readLocalFile(p, localCwd);
            const numberedContent = res.content
              ? formatFileWithLineNumbers(res.content, startLine, endLine).slice(0, 32_000)
              : undefined;
            toolOut = JSON.stringify({
              path: res.resolvedPath,
              content: numberedContent,
              error: res.error,
            });
          } else {
            const rawContent = fileMap.get(p);
            const numberedContent =
              rawContent !== undefined
                ? formatFileWithLineNumbers(rawContent, startLine, endLine).slice(0, 32_000)
                : null;
            toolOut = JSON.stringify({
              path: p,
              content: numberedContent,
              error: fileMap.has(p) ? undefined : "File not found",
            });
          }
        } else if (tc.function.name === "search_code" && canUseLocalFs) {
          const res = searchCodeInWorkspace(localCwd, String(args.query ?? ""), {
            subpath: typeof args.path === "string" ? args.path : undefined,
            extension: typeof args.extension === "string" ? args.extension : undefined,
            maxMatches: 40,
          });
          toolOut = JSON.stringify(res);
        } else if (tc.function.name === "find_symbol" && canUseLocalFs) {
          const res = findSymbolInWorkspace(localCwd, String(args.symbol ?? ""));
          toolOut = JSON.stringify(res);
        } else if (tc.function.name === "get_dependency_graph" && canUseLocalFs) {
          const res = buildDependencyGraph(
            localCwd,
            typeof args.focus_file === "string" ? args.focus_file : undefined
          );
          toolOut = JSON.stringify(res);
        } else if (tc.function.name === "git_inspect" && canUseLocalFs) {
          const modeRaw = String(args.mode ?? "status");
          const mode =
            modeRaw === "diff" ||
            modeRaw === "staged" ||
            modeRaw === "log" ||
            modeRaw === "blame"
              ? modeRaw
              : "status";
          const res = await runGitInspect(
            localCwd,
            mode,
            typeof args.target === "string" ? args.target : undefined
          );
          toolOut = JSON.stringify(res);
        } else if (tc.function.name === "edit_file" && canWrite) {
          const p = String(args.path ?? "");
          onStepLabel?.(`Edit ${p.split(/[\\/]/).pop() || p}`);
          await recordFileCheckpointSnapshot({
            checkpointId: subCheckpointId,
            cwd: localCwd,
            targetPath: resolveLocalPath(p, localCwd),
            label: `Sub-agent (${state.role}) snapshot`,
          });
          const res = editLocalFileSurgical(
            p,
            String(args.target ?? ""),
            String(args.replacement ?? ""),
            localCwd,
            Boolean(args.replace_all)
          );
          if (res.ok) editedAnyFile = true;
          const qualityWarnings = res.ok
            ? scanProposedCodeQuality(res.resolvedPath, res.proposedContent)
            : [];
          toolOut = JSON.stringify({
            applied: res.ok,
            path: res.resolvedPath,
            replacementsCount: res.replacementsCount,
            error: res.error,
            ...(qualityWarnings.length > 0 ? { qualityWarnings } : {}),
          });
        } else if (tc.function.name === "write_file" && canWrite) {
          try {
            const p = String(args.path ?? "");
            const content = String(args.content ?? "");
            onStepLabel?.(`Write ${p.split(/[\\/]/).pop() || p}`);
            const resolvedTarget = resolveLocalPath(p, localCwd);
            const existing = readLocalFile(resolvedTarget, localCwd);
            const overwriteCheck = validateDestructiveOverwrite({
              targetPath: resolvedTarget,
              existingContent: existing.content ?? "",
              proposedContent: content,
            });
            if (!overwriteCheck.allowed) {
              toolOut = JSON.stringify({
                ok: false,
                blocked: true,
                error: overwriteCheck.reason,
              });
            } else {
              await recordFileCheckpointSnapshot({
                checkpointId: subCheckpointId,
                cwd: localCwd,
                targetPath: resolvedTarget,
                label: `Sub-agent (${state.role}) snapshot`,
              });
              const written = writeLocalFile(p, content, localCwd);
              editedAnyFile = true;
              const qualityWarnings = scanProposedCodeQuality(written, content);
              toolOut = JSON.stringify({
                ok: true,
                path: written,
                ...(qualityWarnings.length > 0 ? { qualityWarnings } : {}),
              });
            }
          } catch (err) {
            toolOut = JSON.stringify({
              ok: false,
              error: err instanceof Error ? err.message : "Failed to write file",
            });
          }
        } else if (tc.function.name === "run_verification" && canVerify) {
          const rawKind = String(args.kind ?? "auto");
          const kind =
            rawKind === "typecheck" ||
            rawKind === "lint" ||
            rawKind === "test" ||
            rawKind === "build"
              ? rawKind
              : "auto";
          onStepLabel?.(`Verify (${kind})`);
          const res = await runProjectVerification(localCwd, kind);
          if (res.exitCode === 0) verifiedProject = true;
          toolOut = JSON.stringify(res);
        } else if (tc.function.name === "run_command" && canWrite) {
          const cmd = String(args.command ?? "");
          const policy = evaluateLocalCommandPolicy(cmd);
          if (!policy.allowed) {
            toolOut = JSON.stringify({ ok: false, blocked: true, reason: policy.reason });
          } else {
            onStepLabel?.(`Run ${cmd.slice(0, 32)}`);
            const res = await executeLocalShellCommand(cmd, localCwd);
            toolOut = JSON.stringify(res);
          }
        } else if (tc.function.name === "deep_research") {
          const topic = String(args.topic ?? "");
          onStepLabel?.(`Deep research: ${topic.slice(0, 28)}`);
          const res = await runDeepResearch(topic, {
            maxSources: typeof args.max_sources === "number" ? args.max_sources : 5,
          });
          toolOut = JSON.stringify(
            res.ok
              ? { ok: true, sources: res.sources, evidence: res.evidenceBlock.slice(0, 12_000) }
              : { ok: false, error: res.error }
          );
        } else if (tc.function.name === "web_search") {
          const q = String(args.query ?? "");
          const res = await runWebSearch(q, typeof args.max_results === "number" ? args.max_results : 6);
          toolOut = JSON.stringify(res);
        } else if (tc.function.name === "scrape_url") {
          const res = await scrapeWebUrl(String(args.url ?? ""), "markdown");
          toolOut = JSON.stringify({
            ...res,
            content: res.content?.slice(0, 12_000),
          });
        } else {
          toolOut = JSON.stringify({ error: `Tool ${tc.function.name} not permitted in sub-agent.` });
        }

        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: toolOut,
        });
      }
    }

    // If the sub-agent used all tool steps or produced empty visible summary, run one synthesis pass without tools
    // so gathered findings are NEVER silently discarded.
    if ((endedOnToolCalls || !finalSummary) && !signal.aborted) {
      messages.push({
        role: "user",
        content:
          "You have reached your tool budget. Synthesize everything you gathered above into a concise, high-signal factual report for the coordinator agent.",
      });
      const synthesisMsg = await callModelWithTimeout(false);
      const synthText = stripRawToolMarkup(synthesisMsg.content || "");
      if (synthText) {
        finalSummary = synthText;
      }
    }

    state.status = "done";
    state.summary = finalSummary || "Sub-agent completed its inspection.";
    state.durationMs = Date.now() - t0;
    onProgress?.({ ...state });
    return state;
  } catch (err) {
    state.status = "failed";
    state.durationMs = Date.now() - t0;
    state.error = err instanceof Error ? err.message : "Sub-agent failed";
    state.summary = `Failed: ${state.error}`;
    onProgress?.({ ...state });
    return state;
  }
}

export async function runParallelSubagents(params: {
  tasks: SubagentTaskSpec[];
  modelChain: string[];
  canUseLocalFs: boolean;
  localCwd: string;
  allowMutations: boolean;
  fileMap: Map<string, string>;
  signal: AbortSignal;
  checkpointId?: string;
  maxSteps?: number;
  perStepTimeoutMs?: number;
  onGroupUpdate?: (agents: SubagentRunResult[]) => void;
}): Promise<SubagentRunResult[]> {
  const bounded = params.tasks.slice(0, 4);
  const snapshots: SubagentRunResult[] = bounded.map((t, i) => ({
    id: `pending_${i}`,
    role: t.role.trim() || `Sub-Agent ${i + 1}`,
    prompt: t.prompt.trim(),
    status: "running",
    stepsCount: 0,
    summary: "",
  }));

  params.onGroupUpdate?.(snapshots.map((s) => ({ ...s })));

  const results = await Promise.all(
    bounded.map((spec, idx) =>
      runSingleSubagent({
        spec,
        modelChain: params.modelChain,
        canUseLocalFs: params.canUseLocalFs,
        localCwd: params.localCwd,
        allowMutations: params.allowMutations,
        fileMap: params.fileMap,
        signal: params.signal,
        checkpointId: params.checkpointId,
        maxSteps: params.maxSteps,
        perStepTimeoutMs: params.perStepTimeoutMs,
        onProgress: (update) => {
          snapshots[idx] = update;
          params.onGroupUpdate?.(snapshots.map((s) => ({ ...s })));
        },
      })
    )
  );

  return results;
}
