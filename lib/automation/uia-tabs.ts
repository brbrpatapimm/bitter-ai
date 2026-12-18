import "server-only";

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ControlAppResult } from "./types";

const execFileAsync = promisify(execFile);

function buildUiaTabScanScript(procListLiteral: string): string {
  return `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$names = @(${procListLiteral})
$targetProc = $null
$browserName = ''
foreach ($n in $names) {
  $p = Get-Process -Name $n -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if ($p) { $targetProc = $p; $browserName = $n; break }
}
if (-not $targetProc) { Write-Output '{"ok":false,"error":"No open Chromium browser window found."}'; exit 0 }
$win = [System.Windows.Automation.AutomationElement]::FromHandle($targetProc.MainWindowHandle)
$winRect = $win.Current.BoundingRectangle
$tabCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::TabItem)
$tabStripCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Tab)
$tabStrips = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $tabStripCond)
$tabEls = $null
foreach ($ts in $tabStrips) {
  try {
    $tr = $ts.Current.BoundingRectangle
    if ($tr.Width -gt 0 -and ($tr.Top - $winRect.Top) -lt 140) {
      $cand = $ts.FindAll([System.Windows.Automation.TreeScope]::Children, $tabCond)
      if ($cand -and $cand.Count -gt 0) { $tabEls = $cand; break }
    }
  } catch {}
}
if (-not $tabEls -or $tabEls.Count -eq 0) {
  $allTabEls = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $tabCond)
  $tabEls = @()
  foreach ($el in $allTabEls) {
    try {
      $er = $el.Current.BoundingRectangle
      if ($er.Width -gt 0 -and ($er.Top - $winRect.Top) -lt 140) { $tabEls += $el }
    } catch {}
  }
}
$activeUrl = ''
try {
  $editCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
  $edits = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCond)
  foreach ($e in $edits) {
    $en = ($e.Current.Name + '')
    if ($en -match 'Address|Alamat|Search bar|URL') {
      $vp = $null
      if ($e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
        $activeUrl = ($vp.Current.Value + '').Trim()
        if ($activeUrl -and $activeUrl -notmatch '^https?://') { $activeUrl = 'https://' + $activeUrl }
        break
      }
    }
  }
} catch {}
$tabs = @()
$idx = 1
foreach ($t in $tabEls) {
  $title = ($t.Current.Name + '').Trim()
  if (-not $title) { continue }
  $isSel = $false
  try {
    $sp = $null
    if ($t.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sp)) {
      $isSel = [bool]$sp.Current.IsSelected
    }
  } catch {}
  $tabs += [PSCustomObject]@{
    id = "uia_tab_$idx"
    title = $title
    url = $(if ($isSel -and $activeUrl) { $activeUrl } else { '' })
    active = $isSel
  }
  $idx++
}
[PSCustomObject]@{ ok = $true; browser = $browserName; windowTitle = $targetProc.MainWindowTitle; activeUrl = $activeUrl; tabs = $tabs } | ConvertTo-Json -Depth 5 -Compress
`;
}

/**
 * Tier 2 Fallback: Native Windows UIAutomation browser tab scan (no browser restart or CDP port needed).
 */
export async function listBrowserTabsViaUia(
  preferredApp?: string
): Promise<ControlAppResult | null> {
  if (process.platform !== "win32") return null;
  try {
    const preferred = (preferredApp || "").trim().toLowerCase();
    const candidates = preferred.includes("edge")
      ? ["msedge", "brave", "chrome"]
      : preferred.includes("chrome")
        ? ["chrome", "brave", "msedge"]
        : ["brave", "chrome", "msedge"];
    const procListLiteral = candidates.map((c) => `'${c}'`).join(",");
    const encoded = Buffer.from(buildUiaTabScanScript(procListLiteral), "utf16le").toString("base64");
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
      { timeout: 10_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }
    );
    const raw = (stdout || "").trim();
    const jStart = raw.indexOf("{");
    if (jStart < 0) return null;

    const parsed = JSON.parse(raw.slice(jStart)) as {
      ok?: boolean;
      browser?: string;
      tabs?: Array<{ id: string; title: string; url: string; active?: boolean }>;
    };
    if (!parsed.ok || !Array.isArray(parsed.tabs) || parsed.tabs.length === 0) return null;

    return {
      ok: true,
      method: "uia_list_tabs",
      app: parsed.browser || "brave",
      detail: `Read ${parsed.tabs.length} open tab(s) from ${parsed.browser || "browser"} via native Windows UIAutomation (CDP port 9222 not required; active tab URL included).`,
      tabs: parsed.tabs.slice(0, 30).map((t) => ({
        id: t.id,
        title: t.title,
        url: t.url || "",
      })),
    };
  } catch {
    return null;
  }
}
