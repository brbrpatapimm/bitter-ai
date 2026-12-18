import "server-only";

import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { PS_SCRIPT_CAPTURE } from "./ps-script-capture";
import { PS_SCRIPT_CONTROL_APPS } from "./ps-script-control-apps";
import { PS_SCRIPT_CONTROL_MOUSE } from "./ps-script-control-mouse";
import { PS_SCRIPT_CONTROL_SEQUENCE } from "./ps-script-control-sequence";
import { PS_SCRIPT_CONTROL_WINDOW } from "./ps-script-control-window";
import { PS_SCRIPT_HELPERS } from "./ps-script-helpers";
import { PS_SCRIPT_INSPECT } from "./ps-script-inspect";
import { CSHARP_INTEROP_CORE } from "./ps-script-interop-core";
import { CSHARP_INTEROP_INPUT } from "./ps-script-interop-input";

function ensureCacheDir(): string {
  const cacheDir = path.join(getBitterDataDir(), "cache");
  if (!fs.existsSync(cacheDir)) {
    fs.mkdirSync(cacheDir, { recursive: true });
  }
  return cacheDir;
}

export function getAppControlDllPath(): string {
  return path.join(ensureCacheDir(), "BitterAppControlV6.dll");
}

export function getWorkerScriptPath(): string {
  return path.join(ensureCacheDir(), "bitter-app-worker-v7.ps1");
}

export function buildPersistentWorkerScript(): string {
  const dllPath = getAppControlDllPath().replace(/'/g, "''");
  const csharpSrc = `${CSHARP_INTEROP_CORE}${CSHARP_INTEROP_INPUT}`;

  return `$ErrorActionPreference = 'SilentlyContinue'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$dllPath = '${dllPath}'
if (Test-Path -LiteralPath $dllPath) {
  try { Add-Type -Path $dllPath } catch {}
}
if (-not ([System.Management.Automation.PSTypeName]'BitterAppControlV6').Type) {
  $src = @"
${csharpSrc}
"@
  try {
    Add-Type -TypeDefinition $src -OutputAssembly $dllPath -OutputType Library
    Add-Type -Path $dllPath
  } catch {
    Add-Type -TypeDefinition $src
  }
}
[BitterAppControlV6]::EnableDpiAwareness()
${PS_SCRIPT_HELPERS}
${PS_SCRIPT_INSPECT}
function Handle-Control($req) {
${PS_SCRIPT_CONTROL_MOUSE}
${PS_SCRIPT_CONTROL_SEQUENCE}
${PS_SCRIPT_CONTROL_APPS}
${PS_SCRIPT_CONTROL_WINDOW}
}
${PS_SCRIPT_CAPTURE}
[Console]::Out.WriteLine("__BITTER_WORKER_READY__")
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $trimmed = $line.Trim()
  if ($trimmed.Length -eq 0) { continue }
  $reqId = "unknown"
  try {
    $jsonStr = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($trimmed))
    $msg = $jsonStr | ConvertFrom-Json
    $reqId = [string]$msg.id
    $resObj = if ($msg.kind -eq 'inspect') {
      Handle-Inspect $msg.payload
    } elseif ($msg.kind -eq 'capture') {
      Handle-Capture $msg.payload
    } else {
      Handle-Control $msg.payload
    }
    $outJson = $resObj | ConvertTo-Json -Depth 6 -Compress
  } catch {
    $errObj = @{ ok = $false; error = "Worker exception: $($_.Exception.Message)" }
    $outJson = $errObj | ConvertTo-Json -Depth 4 -Compress
  }
  $outB64 = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($outJson))
  [Console]::Out.WriteLine("__BITTER_RES__$($reqId)__$($outB64)")
  [Console]::Out.Flush()
}
`;
}
