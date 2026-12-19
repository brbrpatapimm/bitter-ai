import type { ToolRecoveryCase } from "./tool-recovery-types";

export const commandRecoveryCases: ToolRecoveryCase[] = [
  {
    name: "git log HEAD.. failure must NOT trigger Unix syntax hint",
    ctx: {
      toolName: "run_command",
      args: { command: "git log HEAD..origin/main" },
      result: { exitCode: 128, output: "fatal: ambiguous argument 'HEAD..origin/main': unknown revision, check tail of cat log" },
    },
    mustMatch: [/Command exited with code 128/],
    mustNotMatch: [/Unix syntax/i, /Replace '&&'/],
  },
  {
    name: "successful exitCode 0 command with 'error' text in stdout must return null",
    ctx: {
      toolName: "run_command",
      args: { command: "npm test" },
      result: { ok: true, exitCode: 0, output: "PASS: ENOENT no such file or directory handled; EADDRINUSE handled" },
    },
    expectNull: true,
  },
  {
    name: "successful git clone (exit 0) with progress/warning in result.error must return null",
    ctx: {
      toolName: "run_command",
      args: { command: "git clone https://github.com/org/repo.git" },
      result: { exitCode: 0, error: "Cloning into 'repo'...\nremote: Enumerating objects: 100, done.", output: "" },
    },
    expectNull: true,
  },
  {
    name: "user OCR app timeout with tesseract (no PDF/PPTX context) must NOT trigger PDF->PPTX hint",
    ctx: {
      toolName: "run_command",
      args: { command: "python ocr_service.py" },
      result: { exitCode: 124, output: "tesseract timed out decoding batch image" },
    },
    mustNotMatch: [/python-pptx|convert_pdf_to_editable_pptx|Windows\.Media\.Ocr/i],
  },
  {
    name: "normal Next.js user prerender error with node_modules/next/ stack must NOT trigger internal crash hint",
    ctx: {
      toolName: "run_command",
      args: { command: "npm run build" },
      result: {
        exitCode: 1,
        output: "Error occurred prerendering page '/about': ReferenceError: window is not defined\n at C:\\app\\node_modules\\next\\dist\\export\\worker.js:123",
      },
    },
    mustNotMatch: [/Next\.js internal build crash/],
  },
  {
    name: "token limit 'exceeds the limit of 2600 tokens' must NOT trigger MAX_PATH",
    ctx: {
      toolName: "run_command",
      args: { command: "node check.js" },
      result: { exitCode: 1, output: "Error: prompt exceeds the limit of 2600 tokens" },
    },
    mustNotMatch: [/MAX_PATH/],
  },
  {
    name: "read_file ENOENT on 'src/binary-search.ts' must get path hint (NOT binary file hint)",
    ctx: {
      toolName: "read_file",
      args: { path: "src/binary-search.ts" },
      result: { ok: false, error: "ENOENT: no such file or directory, open 'src/binary-search.ts'" },
    },
    mustMatch: [/list_files|search_code/],
    mustNotMatch: [/is binary/i],
  },
  {
    name: "control_app confirmation dock / /control-device lock / guard / question dock must return null (NEVER bypass with Stop-Process)",
    ctx: {
      toolName: "control_app",
      args: { action: "window", window_action: "close", app: "Discord" },
      result: { ok: false, requiresConfirmation: true, displayedInteractiveConfirmDock: true, error: "Awaiting user confirmation" },
    },
    expectNull: true,
  },
  {
    name: "control_app blocked outside /control-device must return null",
    ctx: {
      toolName: "control_app",
      args: { action: "window", window_action: "close", app: "Discord" },
      result: { ok: false, blocked: true, error: "Desktop control locked" },
    },
    expectNull: true,
  },
  {
    name: "control_app blockedByGuard and interactive disambiguation dock must return null",
    ctx: {
      toolName: "control_app",
      args: { action: "click", app: "WhatsApp" },
      result: { ok: false, blockedByGuard: true, displayedInteractiveQuestionDock: true },
    },
    expectNull: true,
  },
  {
    name: "control_app turned OFF in Settings (exact route.ts string without blocked flag) must return null",
    ctx: {
      toolName: "control_app",
      args: { action: "window", window_action: "close", app: "Discord" },
      result: {
        ok: false,
        error:
          "Desktop App Control is currently turned OFF in Settings -> Monitor. Tell the user they can enable 'Desktop & Computer Use Control' in Settings to allow mouse & desktop automation.",
      },
    },
    expectNull: true,
  },
  {
    name: "control_app blockedFatalWindow returns UAC manual action hint",
    ctx: {
      toolName: "control_app",
      args: { action: "click", app: "consent" },
      result: { ok: false, blockedFatalWindow: true },
    },
    mustMatch: [/OS security\/UAC window is protected/],
  },
  {
    name: "exit-0 warning in stderr + 'grep not recognized' in stdout must return null (never scan stdout on exit 0)",
    ctx: {
      toolName: "run_command",
      args: { command: "npm test" },
      result: {
        exitCode: 0,
        error: "(node:1) ExperimentalWarning: SQLite is an experimental feature",
        output: "PASS: grep : The term 'grep' is not recognized",
      },
    },
    expectNull: true,
  },
  {
    name: "closing multi-word editor/browser title containing tray app name ('Discord API Docs - Notepad') must NOT force-kill Discord",
    ctx: {
      toolName: "control_app",
      args: { action: "window", window_action: "close", app: "Discord API Docs - Notepad" },
      result: { ok: false, error: "Window did not close" },
    },
    mustMatch: [/unsaved-changes/i],
    mustNotMatch: [/Stop-Process/i],
  },
  {
    name: "closing 'Slack - Brave' with ok: true must return null (NOT emit tray Stop-Process note)",
    ctx: {
      toolName: "control_app",
      args: { action: "window", window_action: "close", app: "Slack - Brave" },
      result: { ok: true },
    },
    expectNull: true,
  },
  {
    name: "non-tray app (OBS Studio) close failure must NOT suggest Stop-Process -Force",
    ctx: {
      toolName: "control_app",
      args: { action: "window", window_action: "close", app: "OBS Studio" },
      result: { ok: false, error: "Window did not close" },
    },
    mustMatch: [/unsaved-changes/i, /Get-Process/],
    mustNotMatch: [/Stop-Process|taskkill/i],
  },
  {
    name: "non-tray app (WINWORD) close failure must NOT suggest Stop-Process -Force",
    ctx: {
      toolName: "control_app",
      args: { action: "window", window_action: "close", app: "WINWORD" },
      result: { ok: false, error: "Window did not close" },
    },
    mustMatch: [/unsaved-changes/i, /Get-Process/],
    mustNotMatch: [/Stop-Process|taskkill/i],
  },
  {
    name: "generic 'not enabled' in control_app must NOT trigger CDP enable hint",
    ctx: {
      toolName: "control_app",
      args: { action: "click", app: "Notepad" },
      result: { ok: false, error: "Accessibility feature is not enabled for target element" },
    },
    mustNotMatch: [/enable_browser_cdp/i],
  },
  {
    name: "50KB stdout with error in stderr still detects error cleanly",
    ctx: {
      toolName: "run_command",
      args: { command: "npm run dev" },
      result: {
        exitCode: 1,
        error: "Error: listen EADDRINUSE: address already in use :::3000",
        output: "x".repeat(50_000),
      },
    },
    mustMatch: [/Port is already in use/],
  },
  {
    name: "PS 5.1 ls -la error triggers Unix syntax hint",
    ctx: {
      toolName: "run_command",
      args: { command: "ls -la" },
      result: { exitCode: 1, output: "Get-ChildItem : A parameter cannot be found that matches parameter name 'la'." },
    },
    mustMatch: [/Windows PowerShell 5\.1 rejected Unix syntax/],
  },
  {
    name: "PS 5.1 rm -rf error triggers Unix syntax hint",
    ctx: {
      toolName: "run_command",
      args: { command: "rm -rf dist" },
      result: { exitCode: 1, output: "Remove-Item : A parameter cannot be found that matches parameter name 'rf'." },
    },
    mustMatch: [/Windows PowerShell 5\.1 rejected Unix syntax/],
  },
  {
    name: "PS 5.1 cat -n error triggers Unix syntax hint",
    ctx: {
      toolName: "run_command",
      args: { command: "cat -n package.json" },
      result: { exitCode: 1, output: "Get-Content : A parameter cannot be found that matches parameter name 'n'." },
    },
    mustMatch: [/Windows PowerShell 5\.1 rejected Unix syntax/],
  },
  {
    name: "PS 5.1 grep not recognized triggers Unix syntax hint",
    ctx: {
      toolName: "run_command",
      args: { command: "grep foo bar.txt" },
      result: { exitCode: 1, output: "grep : The term 'grep' is not recognized as the name of a cmdlet" },
    },
    mustMatch: [/Windows PowerShell 5\.1 rejected Unix syntax/],
  },
];
