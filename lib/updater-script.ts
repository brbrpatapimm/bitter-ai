export interface UpdaterScriptParams {
  installerPath: string;
  logFilePath: string;
  updaterScriptPath: string;
  expectedLocalExe: string;
  expectedProgFilesExe: string;
  safeVersion: string;
}

const escPs = (p: string) => p.replace(/'/g, "''");

/**
 * Generates the Windows PowerShell 5.1 self-updater script.
 * Extracted into a pure helper so automated tests validate the exact emitted
 * script with PowerShell 5.1's real AST parser (zero ParseError regressions).
 */
export function buildWindowsUpdaterScript(params: UpdaterScriptParams): string {
  const {
    installerPath,
    logFilePath,
    updaterScriptPath,
    expectedLocalExe,
    expectedProgFilesExe,
    safeVersion,
  } = params;

  return [
    "$ErrorActionPreference = 'Continue'",
    `$installer = '${escPs(installerPath)}'`,
    `$logFile = '${escPs(logFilePath)}'`,
    `$selfScript = '${escPs(updaterScriptPath)}'`,
    `$targetVer = '${escPs(safeVersion)}'`,
    `$candidateExes = @('${escPs(expectedLocalExe)}', '${escPs(expectedProgFilesExe)}')`,
    'function Log($m) { Add-Content -Path $logFile -Value "$(Get-Date -Format \'o\') $m" -ErrorAction SilentlyContinue }',
    "$mySess = (Get-Process -Id $PID -ErrorAction SilentlyContinue).SessionId",
    'Log "Updater started PID=$PID SessionId=${mySess} target=${targetVer}"',
    "# Wait briefly for Bitter AI to exit gracefully after app.exit(0)",
    "for ($w = 0; $w -lt 16; $w++) {",
    "  if (-not (Get-Process -Name 'bitter-ai' -ErrorAction SilentlyContinue)) { break }",
    "  Start-Sleep -Milliseconds 350",
    "}",
    "# Ensure no lingering bitter-ai or bundled node.exe processes lock files during NSIS /S",
    "Get-Process -Name 'bitter-ai' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue",
    'Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match \'Bitter AI\\\\resources\\\\(server|freellmapi)\' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }',
    "for ($w = 0; $w -lt 15; $w++) {",
    "  if (-not (Get-Process -Name 'bitter-ai' -ErrorAction SilentlyContinue)) { break }",
    "  Start-Sleep -Milliseconds 250",
    "}",
    "Start-Sleep -Milliseconds 400",
    "$installExit = -1",
    "if (Test-Path $installer) {",
    '  Log "Running silent installer: $installer"',
    "  $p = Start-Process -FilePath $installer -ArgumentList '/S' -Wait -PassThru",
    "  $installExit = $p.ExitCode",
    '  Log "Installer exited with code $installExit"',
    "} else {",
    "  Log 'ERROR: installer file missing'",
    "}",
    "Start-Sleep -Milliseconds 600",
    "$exe = $candidateExes | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1",
    "if ($exe) {",
    "  $exeDir = Split-Path -Parent $exe",
    '  Log "Relaunching visibly in Session ${mySess}: $exe"',
    "  Start-Process -FilePath $exe -WorkingDirectory $exeDir",
    "  $alive = $false",
    "  for ($r = 0; $r -lt 20; $r++) {",
    "    Start-Sleep -Milliseconds 500",
    "    $bp = Get-Process -Name 'bitter-ai' -ErrorAction SilentlyContinue | Select-Object -First 1",
    "    if ($bp) {",
    "      $alive = $true",
    "      if ($bp.MainWindowHandle -ne 0 -or $r -ge 8) {",
    '        Log "Relaunch confirmed: PID=$($bp.Id) SessionId=$($bp.SessionId) MainWindowHandle=$($bp.MainWindowHandle)"',
    "        break",
    "      }",
    "    } elseif ($r -eq 7) {",
    "      Log 'First launch not detected yet; retrying via interactive Scheduled Task'",
    "      try {",
    "        $tn = 'BitterAI_Updater_Relaunch'",
    "        Unregister-ScheduledTask -TaskName $tn -Confirm:$false -ErrorAction SilentlyContinue",
    "        $act = New-ScheduledTaskAction -Execute $exe -WorkingDirectory $exeDir",
    '        $prin = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\\$env:USERNAME" -LogonType Interactive -RunLevel Highest',
    "        $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries",
    "        Register-ScheduledTask -TaskName $tn -Action $act -Principal $prin -Settings $set -Force | Out-Null",
    "        Start-ScheduledTask -TaskName $tn",
    "        Start-Sleep -Seconds 2",
    "        Unregister-ScheduledTask -TaskName $tn -Confirm:$false -ErrorAction SilentlyContinue",
    "      } catch {",
    "        Start-Process -FilePath $exe -WorkingDirectory $exeDir",
    "      }",
    "    }",
    "  }",
    "  if (-not $alive) { Log 'WARNING: bitter-ai process not detected after relaunch attempts' }",
    "} else {",
    '  Log "ERROR: bitter-ai.exe not found in candidates: $($candidateExes -join \', \')"',
    "}",
    "Remove-Item -Path $installer -Force -ErrorAction SilentlyContinue",
    "Remove-Item -Path $selfScript -Force -ErrorAction SilentlyContinue",
  ].join("\r\n");
}
