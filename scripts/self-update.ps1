<#
.SYNOPSIS
  Safe self-update helper for Bitter AI self-hosting on Windows.
  Stops the running Bitter AI desktop app cleanly, installs the latest built NSIS setup silently,
  relaunches Bitter AI detached, and verifies http://127.0.0.1:3000/api/health.
#>
param(
  [string]$InstallerPath = "",
  [switch]$BuildFirst
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot

if ($BuildFirst) {
  Write-Host "[self-update] Building Bitter AI Tauri NSIS installer..."
  Push-Location $RepoRoot
  try {
    npm run tauri:build
    if ($LASTEXITCODE -ne 0) { throw "tauri:build failed with exit code $LASTEXITCODE" }
  } finally {
    Pop-Location
  }
}

if (-not $InstallerPath) {
  $nsisDir = Join-Path $RepoRoot "src-tauri\target\release\bundle\nsis"
  $latest = Get-ChildItem -Path $nsisDir -Filter "Bitter AI_*_x64-setup.exe" -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
  if (-not $latest) {
    throw "No Bitter AI NSIS installer found in $nsisDir. Run with -BuildFirst or build via 'npm run tauri:build'."
  }
  $InstallerPath = $latest.FullName
}

if (-not (Test-Path $InstallerPath)) {
  throw "Installer not found: $InstallerPath"
}

Write-Host "[self-update] Stopping running Bitter AI processes..."
Get-Process -Name "bitter-ai" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match 'Bitter AI\\resources\\(server|freellmapi)' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
for ($w = 0; $w -lt 20; $w++) {
  if (-not (Get-Process -Name "bitter-ai" -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 250
}
Start-Sleep -Milliseconds 500

Write-Host "[self-update] Installing $InstallerPath silently..."
$proc = Start-Process -FilePath $InstallerPath -ArgumentList "/S" -Wait -PassThru
if ($proc.ExitCode -ne 0) {
  throw "NSIS silent install failed with exit code $($proc.ExitCode)"
}

$exe = Join-Path $env:LOCALAPPDATA "Bitter AI\bitter-ai.exe"
if (-not (Test-Path $exe)) {
  $exe = Join-Path $env:ProgramFiles "Bitter AI\bitter-ai.exe"
}
if (-not (Test-Path $exe)) {
  throw "Installed bitter-ai.exe not found after setup."
}

$exeDir = Split-Path -Parent $exe
Write-Host "[self-update] Relaunching $exe visibly in interactive desktop session..."
$launched = $false
try {
  $tn = "BitterAI_SelfUpdate_Relaunch"
  Unregister-ScheduledTask -TaskName $tn -Confirm:$false -ErrorAction SilentlyContinue
  $act = New-ScheduledTaskAction -Execute $exe -WorkingDirectory $exeDir
  $prin = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Highest
  $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $tn -Action $act -Principal $prin -Settings $set -Force | Out-Null
  Start-ScheduledTask -TaskName $tn
  $launched = $true
} catch {
  Start-Process -FilePath $exe -WorkingDirectory $exeDir
}

$retriedDirect = $false
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 1
  $bp = Get-Process -Name "bitter-ai" -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $bp -and $i -eq 4 -and -not $retriedDirect) {
    $retriedDirect = $true
    Write-Host "[self-update] Process not detected yet; retrying direct launch..."
    Start-Process -FilePath $exe -WorkingDirectory $exeDir
  }
  try {
    $res = Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:3000/api/health" -TimeoutSec 2
    if ($res.StatusCode -eq 200 -and $bp) {
      if ($launched) {
        Unregister-ScheduledTask -TaskName "BitterAI_SelfUpdate_Relaunch" -Confirm:$false -ErrorAction SilentlyContinue
      }
      Write-Host "[self-update] Bitter AI healthy (${i}s) PID=$($bp.Id) Session=$($bp.SessionId): $($res.Content)"
      exit 0
    }
  } catch {}
}

if ($launched) {
  Unregister-ScheduledTask -TaskName "BitterAI_SelfUpdate_Relaunch" -Confirm:$false -ErrorAction SilentlyContinue
}
throw "Bitter AI did not reopen and respond on http://127.0.0.1:3000/api/health within 30s."
