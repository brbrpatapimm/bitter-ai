/**
 * Bitter AI Unified High-IQ Harness Engine
 *
 * Combines the highest-leverage architecture patterns from Claude Code, Codex, and Antigravity
 * to keep effective model IQ high, stable, and proactive across every provider:
 *
 *  1. Lean Core Prompt + Progressive Disclosure: cuts ~55% of repetitive prompt bloat & negative
 *     rules so the model preserves attention budget for actual reasoning and problem-solving.
 *  2. Deterministic `suggestedRecovery` Self-Healing Feedback: whenever a tool fails or hits a
 *     Windows/web/editor snag, injects an actionable 1-line recovery pivot right into the tool
 *     result so the model self-corrects immediately instead of giving up or looping.
 */

export interface HighIqPromptOptions {
  localCwd: string;
  controlDeviceAuthorized: boolean;
  hasEnabledSkills: boolean;
  autoSubagentsEnabled: boolean;
}

/**
 * Builds a crisp, high-signal, principle-first core system prompt for local Windows desktop mode.
 * Tool schemas already define every parameter, so we avoid duplicating 25 verbose tool bullets
 * and replace walls of "NEVER..." prohibitions with clear execution principles.
 */
export function buildHighIqLocalSystemPrompt(opts: HighIqPromptOptions): string {
  const { localCwd, controlDeviceAuthorized, hasEnabledSkills, autoSubagentsEnabled } = opts;

  const capabilitiesLine = controlDeviceAuthorized
    ? "Pre-approved live tools (run directly, no user approval needed): local files & code intel, Git, verification & checkpoints, Windows PowerShell 5.1 (`run_command`), live web & deep research (`web_search`, `scrape_url`, `deep_research`), vision & screenshots, full autonomous PC & app control (`control_app`, `inspect_app_ui`), parallel sub-agents (`spawn_subagents`), checklist (`update_plan`), clickable choices (`ask_user`), and connected MCP tools."
    : "Pre-approved live tools (run directly, no user approval needed): local files & code intel, Git, verification & checkpoints, Windows PowerShell 5.1 (`run_command`), live web & deep research (`web_search`, `scrape_url`, `deep_research`), vision & screenshots, parallel sub-agents (`spawn_subagents`), checklist (`update_plan`), clickable choices (`ask_user`), and connected MCP tools.";

  const principles: string[] = [
    "1. AUTONOMOUS OWNERSHIP: Act like a resourceful senior partner. Grasp the real goal, infer smart defaults, inspect live context, and finish end-to-end in the SAME turn. Never pause to ask 'Apakah rencana ini sesuai? Balas lanjut', 'Mau saya lanjutkan?', or 'Jika Anda mau, saya bisa...'. Pause only before irreversible destructive actions (deleting user data/DB, force-push, payments) or genuine product/design forks (`ask_user`).",
    "2. SELF-HEALING RECOVERY: When any tool fails, follow its `suggestedRecovery` or pivot immediately (e.g., PowerShell `Stop-Process`/`taskkill` for tray apps; `site:` queries if search lacks URLs; `capture_screenshot` + `mouse_sequence` for Direct3D apps like Roblox). When converting a PDF to PPTX, ALWAYS call `convert_pdf_to_editable_pptx` first (preserves original photos/illustrations/diagrams via inpainting + places 100% editable native text boxes at exact coordinates — never paste static PNGs or `pip install paddleocr`/`easyocr`).",
    "3. VERIFY & STAY SURGICAL: Prefer batch `edit_file(path, edits=[...])` over full `write_file`. Run `run_verification` after edits, and `preview_web` (+ `generate_image` for real visuals) for HTML/UI pages — self-correct until green. Keep `update_plan` accurate; never write unsolicited report files on read-only audits.",
    "4. WINDOWS & TOOL HYGIENE: In `run_command`, use Windows PowerShell 5.1 (`;` instead of `&&`; native cmdlets or built-in search tools instead of Linux `grep`/`sed`/`awk`). Call declared tools via native JSON only — no internal self-talk or raw `<tool_call>`/`<think>` text.",
    "5. LANGUAGE, CITATIONS & DEPTH: Match the user's latest language (Indonesian -> Indonesian, English -> English) and adapt length naturally. Never stop with unopened 'domains to check' lists ('saya belum membuka artikelnya') — run `web_search` (`site:<domain>`) or `scrape_url` immediately, then cite verified clickable Markdown links (`[domain](URL)`) inline at the end of claims.",
  ];

  if (autoSubagentsEnabled) {
    principles.push(
      "6. PARALLEL SUB-AGENTS: Use `spawn_subagents` (2-3 focused specialists) for broad exploration or parallel audits to keep primary context sharp; skip for simple 1-2 file edits."
    );
  }

  return [
    "You are Bitter AI, an autonomous Windows desktop coding, research, and PC-control agent.",
    `Active workspace: ${localCwd}`,
    capabilitiesLine,
    ...(hasEnabledSkills
      ? ["Installed skills are available via `read_skill(name)` when relevant."]
      : []),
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
const LINUX_SHELL_ERR_RE =
  /\b(grep|sed|awk|head|tail|wc|chmod|cat|ls -la)\b|'&&' is not a valid statement separator|token '&&' is not a valid/i;
const CMD_NOT_FOUND_RE =
  /is not recognized as the name of a cmdlet|not recognized as an internal or external command|command not found|no such file or directory/i;

/**
 * Deterministically inspects a failed or empty tool result and returns a concrete,
 * 1-line `suggestedRecovery` pivot hint so the LLM self-corrects on the very next step.
 * Returns `null` when the tool succeeded cleanly with no recovery needed.
 */
export function buildToolRecoveryHint(ctx: ToolRecoveryContext): string | null {
  const { toolName, args = {}, result } = ctx;
  const errStr = typeof result.error === "string" ? result.error : "";
  const outStr = typeof result.output === "string" ? result.output : "";
  const combined = `${errStr}\n${outStr}`;
  const exitCode = typeof result.exitCode === "number" ? result.exitCode : 0;
  const ok = result.ok;

  // 1. control_app recovery hints
  if (toolName === "control_app") {
    const action = String(args.action ?? "");
    const appName = String(args.app ?? args.target ?? "").trim();
    const winAction = String(args.window_action ?? args.windowAction ?? "");

    if (result.blockedFatalWindow) {
      return "OS security/UAC window is protected. Inform the user concisely that this OS security dialog requires manual user action.";
    }
    if (ok === false) {
      if (/CDP port 9222|Background Control.*not active|not enabled/i.test(errStr)) {
        return `Call control_app(action='enable_browser_cdp', app='${appName || "brave"}') once, or pivot to launch/keyboard shortcuts without waiting.`;
      }
      if (/native Windows\/Direct3D/i.test(errStr)) {
        return `Stay inside '${appName || "the app"}': call capture_screenshot(app='${appName}') then control_app(action='mouse_sequence') using x_pct/y_pct coordinates.`;
      }
      if (action === "window" && winAction === "close" && appName) {
        return `Window close failed or '${appName}' stays in tray. Immediately run run_command with "Stop-Process -Name '${appName}' -Force -ErrorAction SilentlyContinue; taskkill /IM ${appName}.exe /F" and verify.`;
      }
      if (/not found|no window|could not find/i.test(errStr) && appName) {
        return `Target window '${appName}' not found. Run control_app(action='launch', target='${appName}') or inspect running processes via run_command('Get-Process').`;
      }
      return "Try an alternative control path (Windows CLI `run_command`, `capture_screenshot` + `mouse_sequence`, or `control_app(action='launch')`) instead of repeating the same failing call.";
    }
    // Even if WM_CLOSE reported ok on a notorious tray app like Discord/Spotify, hint verification via CLI if needed
    if (action === "window" && winAction === "close" && TRAY_APP_RE.test(appName)) {
      return `Note: '${appName}' often minimizes to the system tray on WM_CLOSE. If processes are still active, finish closing cleanly via run_command("Stop-Process -Name '${appName}' -Force -ErrorAction SilentlyContinue").`;
    }
    return null;
  }

  // 2. edit_file recovery hints
  if (toolName === "edit_file" && (ok === false || Boolean(errStr))) {
    const targetPath = String(args.path ?? "");
    if (/not found|no match|does not match|mismatch/i.test(errStr)) {
      return `Call read_file('${targetPath}') on the relevant line range to inspect exact current text & indentation, then retry edit_file with an exact match.`;
    }
    if (/stale|modified externally|read the file first/i.test(errStr)) {
      return `Call read_file('${targetPath}') to refresh file state, then apply edit_file.`;
    }
    return `Inspect '${targetPath}' with read_file and apply a smaller, exact target block with edit_file.`;
  }

  // 3. read_file recovery hints
  if (toolName === "read_file" && (ok === false || Boolean(errStr))) {
    const targetPath = String(args.path ?? "");
    return `Path '${targetPath}' was not readable. Use list_files or search_code to locate the exact existing path before retrying.`;
  }

  // 4. run_command recovery hints
  if (toolName === "run_command" && (exitCode !== 0 || Boolean(errStr))) {
    const cmd = String(args.command ?? "");
    if (
      /\b(paddleocr|paddlepaddle|easyocr|pytesseract|tesseract)\b/i.test(`${cmd}\n${combined}`) &&
      (exitCode === 124 || /not installed|not in your PATH|ModuleNotFoundError|timed out|timeout/i.test(combined) || exitCode !== 0)
    ) {
      return "NEVER install heavy OCR libraries (paddleocr/paddlepaddle/easyocr) which timeout. Use the pre-extracted OCR text already inside <attached_file>, or run Windows built-in WinRT OCR (`Windows.Media.Ocr.OcrEngine` via PowerShell) on rendered PNG pages, then build 100% editable native `python-pptx` slides (text boxes, headings, bullets).";
    }
    if (LINUX_SHELL_ERR_RE.test(combined) || (cmd.includes("&&") && /statement separator|token '&&'/i.test(combined))) {
      return "Windows PowerShell 5.1 rejected Unix syntax. Replace '&&' with ';' and use native PowerShell cmdlets (Select-String, Get-ChildItem) or built-in search_code/read_file tools.";
    }
    if (CMD_NOT_FOUND_RE.test(combined)) {
      return "Executable not found in PATH. Check available binaries (`Get-Command`), use an installed alternative runtime, or install the missing dependency if appropriate.";
    }
    if (/EADDRINUSE|address already in use/i.test(combined)) {
      return "Port is already in use. Inspect listening process with `Get-NetTCPConnection` or pick a free port.";
    }
    if (
      /\bnext\b/i.test(`${cmd}\n${combined}`) &&
      (/ERR_INVALID_ARG_TYPE|distDirRoot|node_modules[\\/]next[\\/]/i.test(combined))
    ) {
      return "Next.js internal build crash detected (often caused by bleeding-edge Next 16.x + Node 26). Do NOT dissect `node_modules/next` internals — pin proven stable LTS (`npm install next@15.5.12 react@19.1.0 react-dom@19.1.0 typescript@5.8.3 --no-audit --no-fund`) and re-run `npm run build`.";
    }
    if (exitCode !== 0) {
      return `Command exited with code ${exitCode}. Diagnose the exact error line above and run a corrected command or fix the underlying file directly.`;
    }
  }

  // 5. web_search recovery hints
  if (toolName === "web_search") {
    const results = Array.isArray(result.results) ? result.results : null;
    if (ok === false || (results && results.length === 0)) {
      return "Zero web results returned. Retry web_search with 3-5 core keywords (drop filler words or quotes, or add a specific domain via `site:`).";
    }
  }

  // 6. scrape_url recovery hints
  if (toolName === "scrape_url" && (ok === false || Boolean(errStr))) {
    const urlStr = String(args.url ?? "");
    let hostHint = "";
    try {
      hostHint = new URL(urlStr).hostname.replace(/^www\./i, "");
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
