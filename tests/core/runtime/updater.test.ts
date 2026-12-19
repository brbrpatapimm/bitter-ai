import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("56. v0.10.1 Updater Relaunch, Breakaway IPC, Single-Source Version Sync & Zero-WMI Guard", async () => {
  const appVerMod = (await import(
    "@/lib/app-version"
  )) as typeof import("@/lib/app-version");
  const pkgJson = JSON.parse(fs.readFileSync(path.resolve(root, "package.json"), "utf8")) as { version: string };
  const tauriConf = JSON.parse(fs.readFileSync(path.resolve(root, "src-tauri/tauri.conf.json"), "utf8")) as { version: string };
  const cargoToml = fs.readFileSync(path.resolve(root, "src-tauri/Cargo.toml"), "utf8");
  const cargoVerMatch = cargoToml.match(/^version\s*=\s*"([^"]+)"/m);
  assert.ok(cargoVerMatch, "Cargo.toml must declare package version");

  // 1. Single source of truth: BITTER_APP_VERSION must ALWAYS match package.json, tauri.conf.json, and Cargo.toml
  assert.equal(appVerMod.BITTER_APP_VERSION, pkgJson.version, "BITTER_APP_VERSION must match package.json");
  assert.equal(tauriConf.version, pkgJson.version, "tauri.conf.json version must match package.json");
  assert.equal(cargoVerMatch[1], pkgJson.version, "Cargo.toml version must match package.json");

  // 2. Native Tauri breakaway updater command must exist, enforce %TEMP% confinement, and register in invoke_handler
  const mainRs = fs.readFileSync(path.resolve(root, "src-tauri/src/main.rs"), "utf8");
  assert.ok(mainRs.includes("fn launch_updater_and_exit("), "main.rs must expose launch_updater_and_exit");
  assert.ok(mainRs.includes("CREATE_BREAKAWAY_FROM_JOB"), "launch_updater_and_exit must set CREATE_BREAKAWAY_FROM_JOB");
  assert.ok(mainRs.includes("BitterAI-updater-"), "launch_updater_and_exit must confine script filename to BitterAI-updater-*.ps1");
  assert.ok(mainRs.includes("launch_updater_and_exit,"), "launch_updater_and_exit must be registered in tauri::generate_handler!");

  // 3. In-app updater route must NEVER use WMI Win32_Process.Create or unawaited async spawn()
  const applyRouteSrc = fs.readFileSync(path.resolve(root, "app/api/updates/apply/route.ts"), "utf8");
  assert.ok(!applyRouteSrc.includes("MethodName Create"), "apply/route.ts must NOT use non-interactive WMI Win32_Process.Create");
  assert.ok(!applyRouteSrc.includes("child.unref()"), "apply/route.ts must NOT spawn unawaited updater process that dies on window_close");
  assert.ok(applyRouteSrc.includes('launchMode === "tauri_ipc"'), "apply/route.ts must support tauri_ipc handoff");

  // 3b. Validate emitted Windows PowerShell 5.1 updater script with REAL PowerShell AST Parser (0 syntax errors!)
  const updaterMod = (await import(
    "@/lib/updater-script"
  )) as typeof import("@/lib/updater-script");
  const sampleScript = updaterMod.buildWindowsUpdaterScript({
    installerPath: "C:\\Users\\Test User\\AppData\\Local\\Temp\\BitterAI-update-0.10.3.exe",
    logFilePath: "C:\\Users\\Test User\\.bitter-ai\\logs\\updater.log",
    updaterScriptPath: "C:\\Users\\Test User\\AppData\\Local\\Temp\\BitterAI-updater-0.10.3.ps1",
    expectedLocalExe: "C:\\Users\\Test User\\AppData\\Local\\Bitter AI\\bitter-ai.exe",
    expectedProgFilesExe: "C:\\Program Files\\Bitter AI\\bitter-ai.exe",
    safeVersion: "0.10.3",
  });
  assert.ok(sampleScript.includes("${mySess}:"), "Updater script must brace ${mySess} before colon to avoid PS5.1 InvalidVariableReferenceWithDrive");
  if (process.platform === "win32") {
    const { execFileSync } = await import("child_process");
    const tmpPs = path.join(os.tmpdir(), `bitter-ast-check-${Date.now()}.ps1`);
    fs.writeFileSync(tmpPs, sampleScript, "utf8");
    try {
      const parseOut = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:BITTER_AST_FILE,[ref]$null,[ref]$e); if ($e -and $e.Count -gt 0) { $e | ForEach-Object { Write-Error $_.Message }; exit 1 }; Write-Output 'AST_OK'`,
        ],
        { encoding: "utf8", env: { ...process.env, BITTER_AST_FILE: tmpPs } }
      ).trim();
      assert.equal(parseOut, "AST_OK", "Updater script must parse cleanly with 0 PowerShell 5.1 AST errors");
    } finally {
      fs.rmSync(tmpPs, { force: true });
    }
  }

  // 4. WorkspaceShell must invoke launch_updater_and_exit and use openExternalUrl on error fallback
  const shellSrc = fs.readFileSync(path.resolve(root, "components/app/shell/use-app-updater.ts"), "utf8");
  assert.ok(shellSrc.includes('invokeTauri("launch_updater_and_exit"'), "WorkspaceShell must launch updater via native Tauri IPC");

  // 5. scripts/self-update.ps1 must relaunch visibly via interactive Task Scheduler or Start-Process, never non-interactive WMI
  const selfUpdateSrc = fs.readFileSync(path.resolve(root, "scripts/self-update.ps1"), "utf8");
  assert.ok(!selfUpdateSrc.includes("Invoke-CimMethod -ClassName Win32_Process -MethodName Create"), "self-update.ps1 must NOT relaunch GUI app via WMI Win32_Process.Create");
  assert.ok(selfUpdateSrc.includes("LogonType Interactive") && selfUpdateSrc.includes("Start-Process -FilePath $exe -WorkingDirectory $exeDir"), "self-update.ps1 must relaunch visibly in interactive desktop session");
});
