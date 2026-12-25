/**
 * Bitter AI Unified High-IQ Harness Engine
 *
 * Combines lean, principle-first system prompting with deterministic PostToolUse
 * recovery hints so model attention stays focused on reasoning and problem-solving:
 *
 *  1. Lean Core Prompt: stays within strict IQ-01 character budget and only exposes
 *     capabilities actually enabled for the active session.
 *  2. Pure Deterministic `suggestedRecovery` Feedback: inspects failed tool results
 *     (plus a lightweight post-close tray-app note) and emits a concrete 1-line
 *     recovery pivot (stateless; retry/loop tracking lives in runtime guards like
 *     ToolLoopBreaker, SemanticStuckDetector & VerifyRetryBudgetTracker).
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
    "MCP"
  );
  const capabilitiesLine = `Tools: ${capabilities.join(", ")}.`;

  const introLine = controlDeviceAuthorized
    ? "You are Bitter AI, an autonomous Windows desktop coding, research, and PC-control agent."
    : "You are Bitter AI, an autonomous Windows desktop coding and research agent.";

  const selfHealingPrinciple = controlDeviceAuthorized
    ? "2. SELF-HEALING: On tool failure, follow `suggestedRecovery` or pivot (`Stop-Process` for tray apps; `site:` search; `capture_screenshot`+`mouse_sequence` for Direct3D)."
    : "2. SELF-HEALING: On tool failure, follow `suggestedRecovery` or pivot (`site:` search, CLI inspection, narrower reads) instead of repeating the failing call.";

  const principles: string[] = [
    "1. OWNERSHIP & LIVE UPDATES: Grasp goal, infer defaults, finish in 1 turn when scope is clear & safe — skip routine plan confirmations. Before major multi-step phases, emit 1 brief live-update (never narrate each tool). Pause only for irreversible actions, design forks, or empty-folder scaffolds with unspecified incompatible target version/loader (`ask_user`).",
    selfHealingPrinciple,
    "3. SCALED BOUNDED LOOP: Fast-track (1-2 files, no caller break; run `find_callers` if changing exported symbols/signatures): Read->batch `edit_file`->Verify; if Verify fails, escalate to Full Loop. Full Loop: INVESTIGATE (logs/configs) -> ALIGN (match codebase + light scope plan; `ask_user` only on ambiguous UX/irreversible forks) -> IMPLEMENT (weigh options when real trade-offs exist, edge cases, keep baseline; robust builds OK once proven) -> VERIFY (zero NEW build/type/lint/test failures — suspect baseline only outside diff on unrelated symbols — or direct run/`preview_web`+`generate_image`). On fail: bug->IMPLEMENT; wrong premise->INVESTIGATE; pivot after 2x same error & obey retry cap. Report verified vs unverified. Verify apps via metadata (never '*Launcher*'); commit 3-8 steps in `update_plan` (skip 1-2 step).",
    "4. WINDOWS & TOOL HYGIENE: In `run_command`, use PowerShell 5.1 (`;` not `&&`; native cmdlets, not `grep`/`sed`/`awk`), batch queries into 1 script. Write <=3 files/step & confirm `applied:true` before claiming files exist. Call tools via native JSON only — no self-talk or raw `<tool_call>`/`<think>`.",
    "5. STYLE, CITATIONS & VISUALS: Match user language with sharp prose/bullets (tables only when clearer, never by habit). Keep web Q&A tight (2-5 targeted searches + 2-4 scrapes), never stop at unopened domains, cite `[domain](URL)`. Use ```mermaid (`flowchart LR`) for flows; for UI/UX/GUI ideas call `present_ui_references`.",
  ];

  if (autoSubagentsEnabled) {
    principles.push(
      "6. SUB-AGENTS: Scale `spawn_subagents` (1-8) to scope: 0 for 1-2 file edits; 2-3 focused reviews; 3-5 multi-layer audits; 5-8 full-codebase sweeps (or user's exact count)."
    );
  }

  return [
    introLine,
    `Active workspace: ${safeCwd}`,
    capabilitiesLine,
    ...(hasEnabledSkills ? ["Use `read_skill(name)` when a skill fits."] : []),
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

// Anchored to exact tray app names (never matches editor/browser window titles like "Discord API Docs - Notepad" or "Slack - Brave").
// OBS is intentionally excluded so active recordings/streams are never force-terminated.
const TRAY_APP_EXACT_RE =
  /^(?:(discord)|(?:(spotify)(?:\s+(?:premium|free))?)|(steam)|(?:(telegram)(?:\s+desktop)?)|(slack)|(?:(?:microsoft\s+|ms-?)?(teams))|(?:(whatsapp)(?:\s+desktop)?))$/i;

// Matched strictly against actual Windows PowerShell 5.1 error messages (never bare words like `HEAD` in git output)
const PS_UNIX_ERR_RE = new RegExp(
  [
    "token '(&&|\\|\\|)' is not a valid statement separator",
    "The term '(grep|sed|awk|head|tail|wc|chmod|touch|which)' is not recognized",
    "[\\w-]+\\s*:\\s*A parameter cannot be found that matches parameter name '(?:la|al|l|rf|fr|n)'",
  ].join("|"),
  "i"
);

const CMD_NOT_FOUND_RE =
  /is not recognized as the name of a cmdlet|not recognized as an internal or external command|command not found/i;

const PATH_NOT_FOUND_RE =
  /\bENOENT\b|no such file or directory|cannot find path|the system cannot find the (?:file|path) specified/i;

const CDP_NOT_READY_RE =
  /CDP port 9222|Background Control.*not active|(?:CDP|remote debugging)[^.\n]{0,40}not enabled/i;

const NEXT_INTERNAL_CRASH_RE =
  /ERR_INVALID_ARG_TYPE[\s\S]{0,400}node_modules[\\/]next[\\/]|distDirRoot/i;

const PRIVATE_OR_LOOPBACK_HOST_RE =
  /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|::1|\[::1\]|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2})$/i;

const TAIL_HALF_LIMIT = 2000;
const TAIL_FULL_LIMIT = 4000;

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

function getFirstArgString(args: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) return val;
  }
  return "";
}

/**
 * Extracts a safe PowerShell process/window search token from an app label or Windows executable path.
 * For file paths like `C:\Program Files\Discord\Discord.exe`, takes the basename (`Discord`) first.
 */
function sanitizeProcName(s: string): string {
  const head = (s.split(/[;\r\n|&`$'"<>]/)[0] ?? "").trim();
  if (!head) return "";
  const candidate = /[\\/]/.test(head)
    ? (head.split(/[\\/]/).filter(Boolean).pop() ?? "")
    : head;
  return candidate
    .replace(/[\u0000-\u001f]+/g, "")
    .replace(/\.exe$/i, "")
    .replace(/[^\w.\- ]/g, "")
    .trim();
}

function psq(s: string): string {
  return s.replace(/'/g, "''");
}

/**
 * Sanitizes display/path text for tool hints: truncates at shell separators/quotes/control chars
 * while preserving valid Windows path characters (`:`, `\`, `/`, spaces).
 */
function safeDisplayTarget(s: string): string {
  const head = (s.split(/[;\r\n|&`$'"<>]/)[0] ?? "").trim();
  return head.replace(/[\u0000-\u001f]+/g, "").trim();
}

function safeInlineText(s: string): string {
  return s.replace(/[\u0000-\u001f'"`]+/g, "").trim();
}

function extractExactTrayAppToken(proc: string): string {
  const m = proc.trim().match(TRAY_APP_EXACT_RE);
  if (!m) return "";
  for (let i = 1; i < m.length; i++) {
    if (m[i]) return m[i].toLowerCase();
  }
  return "";
}

function stripPathFromScan(text: string, rawPath: string): string {
  const clean = rawPath.trim();
  if (!clean) return text;
  let out = text.split(clean).join(" ");
  const strippedDot = clean.replace(/^\.[\\/]/, "");
  if (strippedDot && strippedDot !== clean) {
    out = out.split(strippedDot).join(" ");
  }
  const altSlash = clean.includes("\\") ? clean.replace(/\\/g, "/") : clean.replace(/\//g, "\\");
  if (altSlash !== clean) {
    out = out.split(altSlash).join(" ");
  }
  const base = clean.split(/[\\/]/).pop() ?? "";
  // Only strip bare basename when it looks like a filename (has extension/dash/underscore or >=8 chars)
  // so generic English words like `file`, `path`, or `match` stay intact in error text.
  if (base !== clean && (/[._-]/.test(base) || base.length >= 8)) {
    out = out.split(base).join(" ");
  }
  return out;
}

function buildTrayStopProcessExpr(trayToken: string): string {
  const lower = trayToken.toLowerCase();
  if (lower === "teams") {
    return "Stop-Process -Name 'ms-teams','Teams' -Force -ErrorAction SilentlyContinue";
  }
  return `Stop-Process -Name '${psq(lower)}*' -Force -ErrorAction SilentlyContinue`;
}

/**
 * Deterministically inspects a failed or empty tool result (plus tray-app post-close) and
 * returns a concrete, 1-line `suggestedRecovery` pivot hint so the LLM self-corrects on
 * the very next step. Returns `null` when no recovery hint applies.
 */
export function buildToolRecoveryHint(ctx: ToolRecoveryContext): string | null {
  const { toolName, args = {}, result } = ctx;
  const errStr = normalizeErrorString(result.error);
  const outStr = typeof result.output === "string" ? result.output : "";
  // Preserve BOTH stderr (`errStr`) and stdout (`outStr`) tails so huge stdout never hides stderr
  const tail =
    errStr && outStr
      ? `${errStr.slice(-TAIL_HALF_LIMIT)}\n${outStr.slice(-TAIL_HALF_LIMIT)}`
      : (errStr || outStr).slice(-TAIL_FULL_LIMIT);
  const exitCode = normalizeExitCode(result.exitCode);
  const ok = result.ok;

  // 1. control_app recovery hints
  if (toolName === HarnessToolName.CONTROL_APP) {
    if (result.blockedFatalWindow) {
      return "OS security/UAC window is protected. Inform the user concisely that this OS security dialog requires manual user action.";
    }
    // Never suggest workarounds that bypass user confirmation docks, interactive disambiguation,
    // `/control-device` authorization locks, safety guards, or Settings toggles.
    if (
      result.requiresConfirmation ||
      result.displayedInteractiveConfirmDock ||
      result.displayedInteractiveQuestionDock ||
      result.blocked ||
      result.blockedByGuard ||
      /(?:disabled|turned off) in settings|enable.*control-device|requires \/control-device/i.test(tail)
    ) {
      return null;
    }

    const action = String(args.action ?? "");
    const rawAppName = getFirstArgString(args, ["app", "target"]);
    const displayApp = safeDisplayTarget(rawAppName);
    const proc = sanitizeProcName(rawAppName);
    const procQ = psq(proc);
    const trayMatch = extractExactTrayAppToken(proc);
    const winAction = String(args.window_action ?? args.windowAction ?? "");

    if (ok === false) {
      if (CDP_NOT_READY_RE.test(tail)) {
        return `Call control_app(action='enable_browser_cdp', app='${displayApp || "brave"}') once, or pivot to launch/keyboard shortcuts without waiting.`;
      }
      if (/native Windows\/Direct3D/i.test(tail)) {
        return displayApp
          ? `Stay inside '${displayApp}': call capture_screenshot(app='${displayApp}') then control_app(action='mouse_sequence') using x_pct/y_pct coordinates.`
          : "Stay inside the target app: call capture_screenshot() then control_app(action='mouse_sequence') using x_pct/y_pct coordinates.";
      }
      if (action === "window" && winAction === "close" && displayApp) {
        if (trayMatch) {
          return `Tray app '${proc || trayMatch}' stayed open after WM_CLOSE. Run run_command("${buildTrayStopProcessExpr(trayMatch)}") and verify.`;
        }
        const inspectCmd = procQ
          ? `Get-Process | Where-Object { $_.MainWindowTitle -like '*${procQ}*' }`
          : "Get-Process | Where-Object { $_.MainWindowTitle }";
        return `Window close failed for '${displayApp}'. Check for an unsaved-changes confirmation dialog via capture_screenshot/inspect_app_ui first (avoid force-killing apps with unsaved work), or inspect exact process via ${inspectCmd}.`;
      }
      if (/not found|no window|could not find/i.test(tail) && displayApp) {
        if (action === "launch") {
          const appsCmd = procQ
            ? `Get-StartApps | Where-Object Name -like '*${procQ}*'`
            : "Get-StartApps";
          return `App '${displayApp}' could not be launched (path or app ID not found). Check installed apps via run_command("${appsCmd}") or verify the exact executable path.`;
        }
        const inspectCmd = procQ
          ? `Get-Process | Where-Object { $_.MainWindowTitle -like '*${procQ}*' }`
          : "Get-Process | Where-Object { $_.MainWindowTitle }";
        return `Target window '${displayApp}' not found. Run control_app(action='launch', target='${displayApp}') or inspect running windows via run_command("${inspectCmd}").`;
      }
      return "Try an alternative control path (Windows CLI `run_command`, `capture_screenshot` + `mouse_sequence`, or `control_app(action='launch')`) instead of repeating the same failing call.";
    }
    // Even if WM_CLOSE reported ok on a notorious tray app like Discord/Spotify, hint verification via CLI if needed
    if (action === "window" && winAction === "close" && trayMatch) {
      return `Note: '${proc || trayMatch}' often minimizes to the system tray on WM_CLOSE. If processes are still active, finish closing cleanly via run_command("${buildTrayStopProcessExpr(trayMatch)}").`;
    }
    return null;
  }

  // 2. edit_file recovery hints
  if (toolName === HarnessToolName.EDIT_FILE && (ok === false || result.applied === false || errStr.length > 0)) {
    const rawPath = getFirstArgString(args, ["path", "file_path", "filePath"]);
    const targetPath = safeInlineText(rawPath);
    const scan = stripPathFromScan(tail, rawPath);
    if (PATH_NOT_FOUND_RE.test(scan) || /file does not exist/i.test(scan)) {
      return `File '${targetPath}' does not exist. Use list_files or search_code to locate the real path, or use write_file to create a new file.`;
    }
    if (result.stale === true || /\bstale\b|modified externally|changed on disk/i.test(scan)) {
      return `Call read_file('${targetPath}') to refresh file state, then apply edit_file.`;
    }
    if (/\bmatched \d+ times\b|found \d+ (?:matches|occurrences)|matched multiple|appears multiple times|more than once|ambiguous target/i.test(scan)) {
      return `Target block in '${targetPath}' matched multiple locations. Include more surrounding context lines to make the target unique before retrying edit_file.`;
    }
    if (/\banchor\b[^.\n]{0,60}did not match/i.test(scan)) {
      return `Line-hash anchor in '${targetPath}' is outdated. Call read_file('${targetPath}') to get current LINE#HASH anchors, then retry edit_file.`;
    }
    if (/not found|no match|does not match|did not match|mismatch/i.test(scan)) {
      return `Call read_file('${targetPath}') on the relevant line range to inspect exact current text & indentation, then retry edit_file with an exact match.`;
    }
    return `Inspect '${targetPath}' with read_file and apply a smaller, exact target block with edit_file.`;
  }

  // 3. read_file recovery hints
  if (toolName === HarnessToolName.READ_FILE && (ok === false || errStr.length > 0)) {
    const rawPath = getFirstArgString(args, ["path", "file_path", "filePath"]);
    const targetPath = safeInlineText(rawPath);
    const scan = stripPathFromScan(tail, rawPath);
    if (PATH_NOT_FOUND_RE.test(scan) || /file does not exist/i.test(scan)) {
      return `Path '${targetPath}' was not found. Use list_files or search_code to locate the exact existing path before retrying.`;
    }
    if (/too large|exceeds.*(?:size|limit|mb|bytes)|file size/i.test(scan)) {
      return `File '${targetPath}' exceeds read size limits. Use search_code to find target lines, then call read_file with a narrow start_line/end_line range.`;
    }
    if (/binary|non-text|null byte/i.test(scan)) {
      return `File '${targetPath}' is binary and cannot be read as text. Inspect metadata or parse it with an appropriate script/tool instead.`;
    }
    if (/line range|out of range|invalid.*(?:start|end|range)|start_line|end_line|startLine|endLine/i.test(scan)) {
      return `Invalid line range for '${targetPath}'. Retry read_file with valid 1-based start_line/end_line bounds.`;
    }
    if (/EACCES|EPERM|access is denied|permission denied/i.test(scan)) {
      return `Permission denied reading '${targetPath}'. Check file permissions or whether another process holds an exclusive lock.`;
    }
    return `Path '${targetPath}' was not readable. Use list_files or search_code to locate the exact existing path before retrying.`;
  }

  // 4. run_command recovery hints
  if (toolName === HarnessToolName.RUN_COMMAND) {
    const hardFailed = ok === false || exitCode !== 0;
    const hasErrText = errStr.length > 0;
    if (!hardFailed && !hasErrText) return null;

    const cmd = getFirstArgString(args, ["command", "cmd", "CommandLine", "script"]);
    const cmdTail = cmd.length > 1000 ? cmd.slice(-1000) : cmd;
    const cmdAndTail = `${cmdTail}\n${tail}`;
    // When exitCode === 0, scan ONLY stderr (`errStr`) so stdout test/log text never triggers false positives
    const softErrTail = errStr.slice(-TAIL_HALF_LIMIT);
    const psCheckText = hardFailed ? tail : softErrTail;

    // Specific rules FIRST (before generic command/path checks)
    const pdfCtx = /\b(pptx|pdf|slide)\b/i.test(cmdAndTail);
    const isHeavyOcrPip =
      /\b(?:pip|pip3|uv\s+pip)\s+install\b/i.test(cmdTail) &&
      /\b(paddleocr|paddlepaddle|easyocr)\b/i.test(cmdTail);
    const isPdfPptxOcrFailure =
      pdfCtx &&
      /\b(paddleocr|paddlepaddle|easyocr|pytesseract|tesseract)\b/i.test(cmdAndTail) &&
      (exitCode === 124 ||
        /not installed|not in your PATH|ModuleNotFoundError|timed out|timeout/i.test(tail));
    if (hardFailed && (isHeavyOcrPip || isPdfPptxOcrFailure)) {
      return "Avoid installing heavy OCR libraries (paddleocr/paddlepaddle/easyocr) which timeout. For PDF->PPTX, call `convert_pdf_to_editable_pptx` or use Windows built-in WinRT OCR (`Windows.Media.Ocr.OcrEngine` via PowerShell) with editable `python-pptx` slides.";
    }

    if (hardFailed && NEXT_INTERNAL_CRASH_RE.test(tail)) {
      return "Next.js internal build crash detected in `node_modules/next`. Check `node -v` and `npm ls next` for Node/Next version compatibility and switch to a compatible LTS/stable release instead of dissecting `node_modules/next` internals.";
    }

    if (hardFailed && /EADDRINUSE|address already in use/i.test(tail)) {
      return "Port is already in use. Inspect the listening process with `Get-NetTCPConnection -LocalPort <port>` or pick a free port.";
    }

    // PowerShell-specific errors may occur in stderr even when host exitCode reports 0
    if (/running scripts is disabled on this system|PSSecurityException|Execution_Policies/i.test(psCheckText)) {
      return "PowerShell ExecutionPolicy blocked script execution. Run with `powershell -ExecutionPolicy Bypass -File <script>` or invoke the underlying binary (`node`, `python`, `npx`) directly.";
    }

    if (PS_UNIX_ERR_RE.test(psCheckText)) {
      return "Windows PowerShell 5.1 rejected Unix syntax. Replace '&&' with ';' and use native PowerShell cmdlets (Select-String, Get-ChildItem, Remove-Item, Get-Content) or built-in search_code/read_file tools.";
    }

    // Everything below requires an actual failure (`ok === false || exitCode !== 0`) so exit-0 stderr progress (git clone / npm install) returns null
    if (!hardFailed) return null;

    if (/Python was not found;\s*run without arguments to install from the Microsoft Store/i.test(tail)) {
      return "Windows hit the Microsoft Store `python` stub. Check installed interpreters with `py -0p` or `Get-Command py, python3` and invoke the real interpreter path.";
    }

    if (/Access (?:to the path [^\r\n]{1,260}? )?is denied|\b(?:EACCES|EBUSY|EPERM)\b|being used by another process/i.test(tail)) {
      return "Access denied or file locked by another process. Check running processes locking the target (`Get-Process`) or write to an unlocked path.";
    }

    if (/PathTooLongException|\bMAX_PATH\b|filename or extension is too long|exceeds[^\r\n]{0,40}\b260\b[^\r\n]{0,20}(?:char|path)/i.test(tail)) {
      return "Windows path length limit (MAX_PATH) exceeded. Use shorter relative paths or a `\\\\?\\` extended path prefix.";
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
    if (
      /blocked private|loopback|internal network|ssrf/i.test(tail) ||
      (hostHint && PRIVATE_OR_LOOPBACK_HOST_RE.test(hostHint))
    ) {
      return "Target URL is a local/private network address blocked from external web scraping. For local dev servers, inspect via `preview_web` or local `run_command` instead of `web_search`.";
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
