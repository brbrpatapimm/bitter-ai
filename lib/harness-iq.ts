/**
 * Bitter AI Unified High-IQ Harness Engine
 *
 * Combines lean, principle-first system prompting with deterministic PostToolUse
 * recovery hints so model attention stays focused on reasoning and problem-solving:
 *
 *  1. Lean Core Prompt: stays within strict IQ-01 character budget and only exposes
 *     capabilities actually enabled for the active session.
 *  2. Pure Deterministic `suggestedRecovery` Feedback: inspects failed tool results
 *     and emits a concrete 1-line recovery pivot (stateless; retry/loop tracking lives
 *     in runtime guards like ToolLoopBreaker, SemanticStuckDetector & VerifyRetryBudgetTracker).
 */

export interface HighIqPromptOptions {
  localCwd: string;
  controlDeviceAuthorized: boolean;
  hasEnabledSkills: boolean;
  autoSubagentsEnabled: boolean;
}

export const HarnessToolName = {
  CONTROL_APP: "control_app",
  EDIT_FILE: "edit_file",
  READ_FILE: "read_file",
  RUN_COMMAND: "run_command",
  WEB_SEARCH: "web_search",
  SCRAPE_URL: "scrape_url",
} as const;

/**
 * Builds a crisp, high-signal, principle-first core system prompt for local Windows desktop mode.
 */
export function buildHighIqLocalSystemPrompt(opts: HighIqPromptOptions): string {
  const { localCwd, controlDeviceAuthorized, hasEnabledSkills, autoSubagentsEnabled } = opts;
  const safeCwd = localCwd.replace(/[\u0000-\u001f]+/g, " ").trim();

  const capabilities: string[] = [
    "local files/code intel",
    "Git",
    "verification/checkpoints",
    "PowerShell 5.1 (`run_command`)",
    "live web (`web_search`, `scrape_url`, `deep_research`)",
    "PDF->PPTX (`convert_pdf_to_editable_pptx`)",
    "vision/screenshots",
  ];
  if (controlDeviceAuthorized) {
    capabilities.push("PC control (`control_app`, `inspect_app_ui`)");
  }
  if (autoSubagentsEnabled) {
    capabilities.push("sub-agents (`spawn_subagents`)");
  }
  capabilities.push(
    "`present_ui_references`",
    "`present_plan`",
    "`update_plan`",
    "`ask_user`",
    "MCP tools"
  );
  const capabilitiesLine = `Pre-approved live tools: ${capabilities.join(", ")}.`;

  const selfHealingPrinciple = controlDeviceAuthorized
    ? "2. SELF-HEALING: On tool failure, follow `suggestedRecovery` or pivot (`Stop-Process`/`taskkill` for tray apps; `site:` search; `capture_screenshot`+`mouse_sequence` for Direct3D)."
    : "2. SELF-HEALING: On tool failure, follow `suggestedRecovery` or pivot to an alternate tool/command (`site:` search, direct CLI inspection, narrower reads) instead of repeating the failing call.";

  const principles: string[] = [
    "1. OWNERSHIP & LIVE UPDATES: Grasp the goal, infer defaults, finish end-to-end in 1 turn — never ask for plan confirmation. Before multi-step tools/questions, emit 1-2 crisp live-update sentences. Pause only for irreversible actions, design forks, or empty-folder scaffolds with unspecified incompatible target version/loader (`ask_user`).",
    selfHealingPrinciple,
    "3. SCALED BOUNDED LOOP: Fast-track (1-2 files, no caller break; run `find_callers` if changing exported symbols/signatures): Read->batch `edit_file`->Verify; if Verify fails, escalate to Full Loop. Full Loop: INVESTIGATE (live runtime/logs/configs) -> ALIGN (match codebase + light scope plan; `ask_user` only on ambiguous UX/irreversible forks) -> IMPLEMENT (weigh >=2 options, edge cases, keep baseline; robust builds OK once proven) -> VERIFY (zero NEW build/type/lint/test failures — suspect baseline only outside diff on unrelated symbols — or direct run/`preview_web`+`generate_image`). On fail: bug->IMPLEMENT; bad assumption->INVESTIGATE; pivot after 2x same error, max 6 retries total. Report verified vs unverified. Verify apps via metadata (never '*Launcher*'); commit 3-8 specific steps upfront in `update_plan` (skip 1-2 step tasks).",
    "4. WINDOWS & TOOL HYGIENE: In `run_command`, use PowerShell 5.1 (`;` not `&&`; native cmdlets, not Unix `grep`/`sed`/`awk`) and batch queries into 1 script. Call declared tools via native JSON only — no self-talk or raw `<tool_call>`/`<think>` text.",
    "5. STYLE, CITATIONS & VISUALS: Match user language with sharp prose/bullets (tables only when clearer, never by habit). Keep web Q&A tight (2-5 targeted searches + 2-4 scrapes), never stop at unopened domains, cite `[domain](URL)`. Emit ```mermaid (`flowchart LR`) for flows; for UI/UX/GUI ideas in any language, proactively call `present_ui_references` (live HTML mockups).",
  ];

  if (autoSubagentsEnabled) {
    principles.push(
      "6. SUB-AGENTS: Scale `spawn_subagents` (1-8) to scope: 0 for 1-2 file edits; 2-3 focused reviews; 3-5 multi-layer audits; 5-8 full-codebase sweeps (or user's exact count)."
    );
  }

  return [
    "You are Bitter AI, an autonomous Windows desktop coding, research, and PC-control agent.",
    `Active workspace: ${safeCwd}`,
    capabilitiesLine,
    ...(hasEnabledSkills ? ["Installed skills via `read_skill(name)` when relevant."] : []),
    "",
    "CORE PRINCIPLES:",
    ...principles,
  ].join("\n");
}

export interface ToolRecoveryContext {
  toolName: string;
  args?: Record<string, unknown>;
  result: Record<string, unknown>;
}

const TRAY_APP_RE = /\b(discord|spotify|steam|telegram|slack|teams|obs|whatsapp)\b/i;

// Matched strictly against actual Windows PowerShell 5.1 error messages (never bare words like `HEAD` in git output)
const PS_UNIX_ERR_RE = new RegExp(
  [
    "token '(&&|\\|\\|)' is not a valid statement separator",
    "The term '(grep|sed|awk|head|tail|wc|chmod|touch|which)' is not recognized",
    "(?:Get-ChildItem|Remove-Item|Get-Content)\\s*:\\s*A parameter cannot be found that matches parameter name '(?:la|al|l|rf|fr|n)'",
  ].join("|"),
  "i"
);

const CMD_NOT_FOUND_RE =
  /is not recognized as the name of a cmdlet|not recognized as an internal or external command|command not found/i;

const PATH_NOT_FOUND_RE =
  /\bENOENT\b|no such file or directory|cannot find path|the system cannot find the (?:file|path) specified/i;

const CDP_NOT_READY_RE =
  /CDP port 9222|Background Control.*not active|(?:CDP|remote debugging)[^.\n]{0,40}not enabled/i;

const TAIL_SCAN_LIMIT = 4000;

function normalizeErrorString(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    if (typeof rec.message === "string" && rec.message.trim()) {
      return typeof rec.code === "string" && rec.code.trim()
        ? `${rec.code}: ${rec.message}`
        : rec.message;
    }
    try {
      const serialized = JSON.stringify(raw);
      return serialized && serialized !== "{}" ? serialized : "";
    } catch {
      return "";
    }
  }
  return "";
}

function normalizeExitCode(raw: unknown): number {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : 0;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return 0;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function sanitizeProcName(s: string): string {
  const head = s.split(/[;\r\n|&`$'"<>]/)[0] ?? "";
  return head
    .replace(/[\u0000-\u001f]+/g, "")
    .replace(/\.exe$/i, "")
    .replace(/[^\w.\- ]/g, "")
    .trim();
}

function psq(s: string): string {
  return s.replace(/'/g, "''");
}

function safeInlineText(s: string): string {
  return s.replace(/[\u0000-\u001f'"`]+/g, "").trim();
}

/**
 * Deterministically inspects a failed or empty tool result and returns a concrete,
 * 1-line `suggestedRecovery` pivot hint so the LLM self-corrects on the very next step.
 * Returns `null` when the tool succeeded cleanly with no recovery needed.
 */
export function buildToolRecoveryHint(ctx: ToolRecoveryContext): string | null {
  const { toolName, args = {}, result } = ctx;
  const errStr = normalizeErrorString(result.error);
  const outStr = typeof result.output === "string" ? result.output : "";
  const combined = errStr && outStr ? `${errStr}\n${outStr}` : errStr || outStr;
  const tail = combined.length > TAIL_SCAN_LIMIT ? combined.slice(-TAIL_SCAN_LIMIT) : combined;
  const exitCode = normalizeExitCode(result.exitCode);
  const ok = result.ok;

  // 1. control_app recovery hints
  if (toolName === HarnessToolName.CONTROL_APP) {
    const action = String(args.action ?? "");
    const rawAppName = String(args.app ?? args.target ?? "").trim();
    const proc = sanitizeProcName(rawAppName);
    const procQ = psq(proc);
    const displayApp = safeInlineText(rawAppName);
    const winAction = String(args.window_action ?? args.windowAction ?? "");

    if (result.blockedFatalWindow) {
      return "OS security/UAC window is protected. Inform the user concisely that this OS security dialog requires manual user action.";
    }
    if (ok === false) {
      if (CDP_NOT_READY_RE.test(tail)) {
        return `Call control_app(action='enable_browser_cdp', app='${procQ || "brave"}') once, or pivot to launch/keyboard shortcuts without waiting.`;
      }
      if (/native Windows\/Direct3D/i.test(tail)) {
        return procQ
          ? `Stay inside '${displayApp || proc}': call capture_screenshot(app='${procQ}') then control_app(action='mouse_sequence') using x_pct/y_pct coordinates.`
          : "Stay inside the target app: call capture_screenshot() then control_app(action='mouse_sequence') using x_pct/y_pct coordinates.";
      }
      if (action === "window" && winAction === "close" && proc) {
        if (TRAY_APP_RE.test(proc)) {
          return `Tray app '${proc}' stayed open after WM_CLOSE. Run run_command with "Stop-Process -Name '${procQ}' -Force -ErrorAction SilentlyContinue; taskkill /IM \"${proc}.exe\" /F" (or locate the exact process via Get-Process | Where-Object { $_.MainWindowTitle -like '*${procQ}*' }) and verify.`;
        }
        return `Window close failed for '${displayApp || proc}'. Check for an unsaved-changes confirmation dialog via capture_screenshot/inspect_app_ui first (avoid force-killing apps with unsaved work), or inspect exact process name via Get-Process | Where-Object { $_.MainWindowTitle -like '*${procQ}*' }.`;
      }
      if (/not found|no window|could not find/i.test(tail) && proc) {
        return `Target window '${displayApp || proc}' not found. Run control_app(action='launch', target='${procQ}') or inspect running windows via run_command("Get-Process | Where-Object { $_.MainWindowTitle -like '*${procQ}*' }").`;
      }
      return "Try an alternative control path (Windows CLI `run_command`, `capture_screenshot` + `mouse_sequence`, or `control_app(action='launch')`) instead of repeating the same failing call.";
    }
    // Even if WM_CLOSE reported ok on a notorious tray app like Discord/Spotify, hint verification via CLI if needed
    if (action === "window" && winAction === "close" && proc && TRAY_APP_RE.test(proc)) {
      return `Note: '${proc}' often minimizes to the system tray on WM_CLOSE. If processes are still active, finish closing cleanly via run_command("Stop-Process -Name '${procQ}' -Force -ErrorAction SilentlyContinue").`;
    }
    return null;
  }

  // 2. edit_file recovery hints
  if (toolName === HarnessToolName.EDIT_FILE && (ok === false || errStr.length > 0)) {
    const targetPath = safeInlineText(String(args.path ?? ""));
    if (PATH_NOT_FOUND_RE.test(tail) || /file does not exist/i.test(tail)) {
      return `File '${targetPath}' does not exist. Use list_files or search_code to locate the real path, or use write_file to create a new file.`;
    }
    if (/multiple|occurrences|more than once|ambiguous|found \d+ (?:matches|occurrences)/i.test(tail)) {
      return `Target block in '${targetPath}' matched multiple locations. Include more surrounding context lines to make the target unique before retrying edit_file.`;
    }
    if (/stale|modified externally|read the file first/i.test(tail)) {
      return `Call read_file('${targetPath}') to refresh file state, then apply edit_file.`;
    }
    if (/not found|no match|does not match|mismatch/i.test(tail)) {
      return `Call read_file('${targetPath}') on the relevant line range to inspect exact current text & indentation, then retry edit_file with an exact match.`;
    }
    return `Inspect '${targetPath}' with read_file and apply a smaller, exact target block with edit_file.`;
  }

  // 3. read_file recovery hints
  if (toolName === HarnessToolName.READ_FILE && (ok === false || errStr.length > 0)) {
    const targetPath = safeInlineText(String(args.path ?? ""));
    if (/too large|exceeds.*(?:size|limit|mb|bytes)|file size/i.test(tail)) {
      return `File '${targetPath}' exceeds read size limits. Use search_code to find target lines, then call read_file with a narrow startLine/endLine range.`;
    }
    if (/binary|non-text|null byte/i.test(tail)) {
      return `File '${targetPath}' is binary and cannot be read as text. Inspect metadata or parse it with an appropriate script/tool instead.`;
    }
    if (/line range|out of range|invalid.*(?:start|end|range)|startLine|endLine/i.test(tail)) {
      return `Invalid line range for '${targetPath}'. Retry read_file with valid 1-based startLine/endLine bounds.`;
    }
    if (/EACCES|EPERM|access is denied|permission denied/i.test(tail)) {
      return `Permission denied reading '${targetPath}'. Check file permissions or whether another process holds an exclusive lock.`;
    }
    return `Path '${targetPath}' was not readable. Use list_files or search_code to locate the exact existing path before retrying.`;
  }

  // 4. run_command recovery hints
  if (toolName === HarnessToolName.RUN_COMMAND) {
    const failed = ok === false || exitCode !== 0 || errStr.length > 0;
    if (!failed) return null;

    const cmd = String(args.command ?? "");
    const cmdTail = cmd.length > 1000 ? cmd.slice(-1000) : cmd;
    const cmdAndTail = `${cmdTail}\n${tail}`;

    // Specific rules FIRST (before generic command/path checks)
    const isHeavyOcrPip =
      /\b(?:pip|pip3|uv\s+pip)\s+install\b/i.test(cmdTail) &&
      /\b(paddleocr|paddlepaddle|easyocr)\b/i.test(cmdTail);
    const isPdfPptxOcrFailure =
      /\b(paddleocr|paddlepaddle|easyocr|pytesseract|tesseract)\b/i.test(cmdAndTail) &&
      (exitCode === 124 ||
        (/\b(pptx|pdf|slide)\b/i.test(cmdAndTail) &&
          /not installed|not in your PATH|ModuleNotFoundError|timed out|timeout/i.test(tail)));
    if (isHeavyOcrPip || isPdfPptxOcrFailure) {
      return "Avoid installing heavy OCR libraries (paddleocr/paddlepaddle/easyocr) which timeout. For PDF->PPTX, call `convert_pdf_to_editable_pptx` or use Windows built-in WinRT OCR (`Windows.Media.Ocr.OcrEngine` via PowerShell) with editable `python-pptx` slides.";
    }

    if (/node_modules[\\/]next[\\/]|distDirRoot/i.test(tail)) {
      return "Next.js internal build crash detected in `node_modules/next`. Check `node -v` and `npm ls next` for Node/Next version compatibility and switch to a compatible LTS/stable release instead of dissecting `node_modules/next` internals.";
    }

    if (/EADDRINUSE|address already in use/i.test(tail)) {
      return "Port is already in use. Inspect the listening process with `Get-NetTCPConnection -LocalPort <port>` or pick a free port.";
    }

    if (/running scripts is disabled on this system|PSSecurityException|Execution_Policies/i.test(tail)) {
      return "PowerShell ExecutionPolicy blocked script execution. Run with `powershell -ExecutionPolicy Bypass -File <script>` or invoke the underlying binary (`node`, `python`, `npx`) directly.";
    }

    if (/Python was not found;\s*run without arguments to install from the Microsoft Store/i.test(tail)) {
      return "Windows hit the Microsoft Store `python` stub. Check installed interpreters with `py -0p` or `Get-Command py, python3` and invoke the real interpreter path.";
    }

    if (/Access (?:to the path [^\r\n]{1,260}? )?is denied|\b(?:EACCES|EBUSY|EPERM)\b|being used by another process/i.test(tail)) {
      return "Access denied or file locked by another process. Check running processes locking the target (`Get-Process`) or write to an unlocked path.";
    }

    if (/PathTooLongException|\bMAX_PATH\b|filename or extension is too long|exceeds.*260/i.test(tail)) {
      return "Windows path length limit (MAX_PATH) exceeded. Use shorter relative paths or a `\\\\?\\` extended path prefix.";
    }

    if (PS_UNIX_ERR_RE.test(tail)) {
      return "Windows PowerShell 5.1 rejected Unix syntax. Replace '&&' with ';' and use native PowerShell cmdlets (Select-String, Get-ChildItem, Remove-Item, Get-Content) or built-in search_code/read_file tools.";
    }

    if (CMD_NOT_FOUND_RE.test(tail)) {
      return "Executable not found in PATH. Check available binaries (`Get-Command`), use an installed alternative runtime, or install the missing dependency if appropriate.";
    }

    if (PATH_NOT_FOUND_RE.test(tail)) {
      return "Target file or directory was not found. Verify the exact path and current working directory (`Get-Location` / `list_files`) before retrying.";
    }

    if (exitCode !== 0) {
      return `Command exited with code ${exitCode}. Diagnose the exact error line above and run a corrected command or fix the underlying file directly.`;
    }
    return "Command reported an error. Inspect the exact error message above and run a corrected command or fix the underlying file directly.";
  }

  // 5. web_search recovery hints
  if (toolName === HarnessToolName.WEB_SEARCH) {
    const results = Array.isArray(result.results) ? result.results : null;
    if (ok === false || (results && results.length === 0)) {
      return "Zero web results returned. Retry web_search with 3-5 core keywords (drop filler words or quotes, or add a specific domain via `site:`).";
    }
  }

  // 6. scrape_url recovery hints
  if (toolName === HarnessToolName.SCRAPE_URL && (ok === false || errStr.length > 0)) {
    const urlStr = String(args.url ?? "");
    let hostHint = "";
    try {
      hostHint = safeInlineText(new URL(urlStr).hostname.replace(/^www\./i, ""));
    } catch {
      hostHint = "";
    }
    return hostHint
      ? `Direct scrape of ${hostHint} failed. Immediately pivot to web_search using \`site:${hostHint}\` + key topic terms or scrape an alternate source URL.`
      : "Direct scrape failed. Pivot to web_search with concise topic keywords to obtain an accessible alternate source.";
  }

  return null;
}

/**
 * Wraps a tool result object with `suggestedRecovery` whenever a deterministic recovery hint applies.
 */
export function withToolRecovery<T extends Record<string, unknown>>(
  toolName: string,
  args: Record<string, unknown> | undefined,
  result: T
): T & { suggestedRecovery?: string } {
  const hint = buildToolRecoveryHint({ toolName, args, result });
  if (!hint) return result;
  return { ...result, suggestedRecovery: hint };
}
