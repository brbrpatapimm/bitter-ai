import type { ToolRecoveryCase } from "./tool-recovery-types";

export const guidanceRecoveryCases: ToolRecoveryCase[] = [
  {
    name: "control_app tray kill sanitizes injection and matches Spotify Premium via prefix wildcard without nested quotes",
    ctx: {
      toolName: "control_app",
      args: { action: "window", window_action: "close", app: "Spotify Premium'; Remove-Item -Recurse C:\\" },
      result: { ok: false, error: "Failed to close" },
    },
    mustMatch: [/Stop-Process -Name 'spotify\*' -Force/],
    mustNotMatch: [/Remove-Item/i, /taskkill/i, /-Name 'Spotify Premium'/i],
  },
  {
    name: "control_app tray kill handles Microsoft Teams dual process names and ok: true tray note",
    ctx: {
      toolName: "control_app",
      args: { action: "window", window_action: "close", app: "Microsoft Teams" },
      result: { ok: true },
    },
    mustMatch: [/Stop-Process -Name 'ms-teams','Teams' -Force/],
  },
  {
    name: "control_app tray exe path extracts basename ('C:\\...\\Discord.exe' -> 'discord*')",
    ctx: {
      toolName: "control_app",
      args: { action: "window", window_action: "close", app: "C:\\Users\\Admin\\AppData\\Local\\Discord\\Discord.exe" },
      result: { ok: false, error: "Window stayed open" },
    },
    mustMatch: [/Stop-Process -Name 'discord\*' -Force/],
    mustNotMatch: [/CUsers/i],
  },
  {
    name: "control_app metachar-only input produces no '-like **' and no injected target",
    ctx: {
      toolName: "control_app",
      args: { action: "focus", target: "; Remove-Item C:\\" },
      result: { ok: false, error: "Window not found" },
    },
    mustNotMatch: [/\*\*/, /Remove-Item/i],
  },
  {
    name: "control_app not found preserves Windows exe path in launch target and uses clean basename in -like filter",
    ctx: {
      toolName: "control_app",
      args: { action: "focus", target: "C:\\Program Files\\MyApp\\app.exe" },
      result: { ok: false, error: "Window not found" },
    },
    mustMatch: [/target='C:\\Program Files\\MyApp\\app\.exe'/, /-like '\*app\*'/],
    mustNotMatch: [/CProgram Files/],
  },
  {
    name: "control_app launch failure uses clean basename in Get-StartApps and does NOT suggest calling launch again",
    ctx: {
      toolName: "control_app",
      args: { action: "launch", target: "C:\\Program Files\\Missing\\app.exe" },
      result: { ok: false, error: "Executable not found" },
    },
    mustMatch: [/Get-StartApps \| Where-Object Name -like '\*app\*'/],
    mustNotMatch: [/control_app\(action='launch'/, /CProgram Files/],
  },
  {
    name: "control_app Direct3D with empty app omits app=''",
    ctx: {
      toolName: "control_app",
      args: { action: "click", app: "" },
      result: { ok: false, error: "native Windows/Direct3D surface requires visual click" },
    },
    mustMatch: [/capture_screenshot\(\)/],
    mustNotMatch: [/app=''/],
  },
  {
    name: "Next.js ERR_INVALID_ARG_TYPE crash in node_modules/next prioritizes Next.js hint over ENOENT without hardcoded downgrade",
    ctx: {
      toolName: "run_command",
      args: { command: "npm run build" },
      result: {
        exitCode: 1,
        output: "TypeError [ERR_INVALID_ARG_TYPE]: The path argument must be of type string\n at C:\\app\\node_modules\\next\\dist\\build\\index.js\nENOENT: no such file or directory",
      },
    },
    mustMatch: [/Next\.js internal build crash/, /node -v/],
    mustNotMatch: [/next@15\.5\.12/, /Executable not found in PATH/],
  },
  {
    name: "Windows Cannot find path triggers path-not-found (NOT Executable not found)",
    ctx: {
      toolName: "run_command",
      args: { command: "Get-Content missing.txt" },
      result: { exitCode: "1", output: "Get-Content : Cannot find path 'C:\\missing.txt' because it does not exist." },
    },
    mustMatch: [/Target file or directory was not found/],
    mustNotMatch: [/Executable not found in PATH/],
  },
  {
    name: "Windows ExecutionPolicy error gets dedicated hint",
    ctx: {
      toolName: "run_command",
      args: { command: ".\\script.ps1" },
      result: { exitCode: 1, output: "File script.ps1 cannot be loaded because running scripts is disabled on this system." },
    },
    mustMatch: [/ExecutionPolicy Bypass/],
  },
  {
    name: "Windows Microsoft Store python stub gets dedicated hint",
    ctx: {
      toolName: "run_command",
      args: { command: "python main.py" },
      result: { exitCode: 9009, output: "Python was not found; run without arguments to install from the Microsoft Store" },
    },
    mustMatch: [/Microsoft Store/, /py -0p/],
  },
  {
    name: "Windows Access is denied gets lock/permission hint",
    ctx: {
      toolName: "run_command",
      args: { command: "Remove-Item locked.jar" },
      result: { exitCode: 1, output: "Access to the path 'locked.jar' is denied." },
    },
    mustMatch: [/Access denied or file locked/],
  },
  {
    name: "edit_file real code-intel.ts multi-match ('Target text matched 3 times') gets context-lines hint",
    ctx: {
      toolName: "edit_file",
      args: { path: "lib/foo.ts" },
      result: { ok: false, error: "Target text matched 3 times. Include more surrounding context lines." },
    },
    mustMatch: [/matched multiple locations/, /surrounding context/],
  },
  {
    name: "edit_file real code-intel.ts target-not-found ('Read the file first') routes to exact-match hint (NOT stale)",
    ctx: {
      toolName: "edit_file",
      args: { path: "lib/foo.ts" },
      result: { ok: false, error: "Target text not found in file. Read the file first and copy the exact lines including indentation." },
    },
    mustMatch: [/exact current text & indentation/],
    mustNotMatch: [/refresh file state/],
  },
  {
    name: "edit_file real code-intel.ts hash anchor mismatch gets LINE#HASH hint",
    ctx: {
      toolName: "edit_file",
      args: { path: "lib/foo.ts" },
      result: { ok: false, error: 'Anchor "12#abc" did not match current file contents.' },
    },
    mustMatch: [/LINE#HASH/],
  },
  {
    name: "edit_file stale flag gets refresh file state hint",
    ctx: {
      toolName: "edit_file",
      args: { file_path: "lib/foo.ts" },
      result: { applied: false, stale: true, error: "File changed since last read" },
    },
    mustMatch: [/refresh file state/],
  },
  {
    name: "edit_file ENOENT suggests list_files/write_file (not read_file)",
    ctx: {
      toolName: "edit_file",
      args: { path: "lib/new-file.ts" },
      result: { ok: false, error: "ENOENT: no such file or directory" },
    },
    mustMatch: [/list_files/, /write_file/],
    mustNotMatch: [/Call read_file/],
  },
  {
    name: "read_file too large suggests snake_case start_line/end_line range",
    ctx: {
      toolName: "read_file",
      args: { path: "big.log" },
      result: { ok: false, error: "File too large (exceeds 2MB limit)" },
    },
    mustMatch: [/start_line\/end_line/],
  },
  {
    name: "read_file binary suggests non-text parser instead of list_files",
    ctx: {
      toolName: "read_file",
      args: { path: "app.exe" },
      result: { ok: false, error: "Binary file detected (null byte)" },
    },
    mustMatch: [/binary/i],
    mustNotMatch: [/list_files/],
  },
  {
    name: "web_search empty results suggests broader 3-5 keywords",
    ctx: {
      toolName: "web_search",
      args: { query: "ultra specific nonexistent phrase" },
      result: { ok: true, results: [] },
    },
    mustMatch: [/Zero web results returned/],
  },
  {
    name: "scrape_url SSRF/loopback block does NOT recommend web_search site:127.0.0.1",
    ctx: {
      toolName: "scrape_url",
      args: { url: "http://127.0.0.1:3000/api/health" },
      result: { ok: false, error: "Blocked private, loopback, or internal network URL for security." },
    },
    mustMatch: [/local\/private network/, /preview_web/],
    mustNotMatch: [/site:127\.0\.0\.1/],
  },
  {
    name: "scrape_url public host failure pivots to site: web_search",
    ctx: {
      toolName: "scrape_url",
      args: { url: "https://www.example.com/docs" },
      result: { ok: false, error: "HTTP 403 Forbidden" },
    },
    mustMatch: [/site:example\.com/],
  },
];
