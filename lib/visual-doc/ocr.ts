import "server-only";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import type { RawOcrLine } from "./types";

const VALID_EMAIL_TOKEN_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export function isSuspiciousOcrLine(rawText: string): boolean {
  const s = (rawText || "").trim();
  if (!s) return true;
  for (const tok of s.split(/\s+/).filter(Boolean)) {
    const cleanTok = tok.replace(/^[("'[{]+|[)"'\]}.,:;!?]+$/g, "");
    if (!cleanTok) continue;
    if (/[A-Za-z][@~^|\\][A-Za-z]/.test(cleanTok) && !VALID_EMAIL_TOKEN_RE.test(cleanTok)) return true;
    if (/[a-z][A-Z][a-z][A-Z]/.test(cleanTok)) return true;
    if (/[bcdfghjklmnpqrstvwxyz]{6,}/i.test(cleanTok)) return true;
    if (/(.)\1{3,}/i.test(cleanTok)) return true;
  }
  return false;
}

export function hasSuspiciousOcrOutput(lines: RawOcrLine[]): boolean {
  if (!Array.isArray(lines) || lines.length === 0) return true;
  const totalAlnum = lines.reduce(
    (sum, ln) => sum + ((ln.text || "").match(/[A-Za-z0-9]/g)?.length ?? 0),
    0
  );
  if (totalAlnum < 25) return true;
  return lines.some((ln) => isSuspiciousOcrLine(ln.text));
}

export function scoreOcrLineQuality(rawText: string): number {
  const s = (rawText || "").trim();
  if (!s) return -100;
  let score = 0;
  for (const tok of s.split(/\s+/).filter(Boolean)) {
    const clean = tok.replace(/^[("'[{]+|[)"'\]}.,:;!?]+$/g, "");
    if (!clean) continue;
    score += /^[A-Za-z0-9.,:%+-]+$/.test(clean) ? Math.min(clean.length, 10) : -8;
    if (/[A-Za-z][@~^|\\][A-Za-z]/.test(clean) && !VALID_EMAIL_TOKEN_RE.test(clean)) score -= 25;
    if (/[a-z][A-Z][a-z][A-Z]/.test(clean)) score -= 20;
    if (/[bcdfghjklmnpqrstvwxyz]{6,}/i.test(clean)) score -= 18;
    if (/(.)\1{3,}/i.test(clean)) score -= 25;
  }
  return score;
}

function boxesOverlapSignificantly(a: RawOcrLine, b: RawOcrLine): boolean {
  const ix0 = Math.max(a.x, b.x);
  const iy0 = Math.max(a.y, b.y);
  const ix1 = Math.min(a.x + a.w, b.x + b.w);
  const iy1 = Math.min(a.y + a.h, b.y + b.h);
  if (ix1 <= ix0 || iy1 <= iy0) return false;
  const inter = (ix1 - ix0) * (iy1 - iy0);
  const minArea = Math.max(1, Math.min(a.w * a.h, b.w * b.h));
  return inter / minArea >= 0.35;
}

export function mergeDualPassOcrLines(primary: RawOcrLine[], enhanced: RawOcrLine[]): RawOcrLine[] {
  if (!Array.isArray(enhanced) || enhanced.length === 0) return primary;
  if (!Array.isArray(primary) || primary.length === 0) {
    return enhanced.filter((ln) => !isSuspiciousOcrLine(ln.text) && scoreOcrLineQuality(ln.text) > 0);
  }

  const merged = primary.map((p) => ({ ...p }));
  const extras: RawOcrLine[] = [];

  for (const enh of enhanced) {
    const enhScore = scoreOcrLineQuality(enh.text);
    const enhSuspicious = isSuspiciousOcrLine(enh.text);
    const matchedIdx = merged.findIndex((m) => boxesOverlapSignificantly(m, enh));
    if (matchedIdx >= 0) {
      const cur = merged[matchedIdx];
      const curSuspicious = isSuspiciousOcrLine(cur.text);
      const curScore = scoreOcrLineQuality(cur.text);
      if (curSuspicious && ((!enhSuspicious && enhScore > curScore) || enhScore >= curScore + 12)) {
        merged[matchedIdx] = { ...enh };
      }
    } else if (!enhSuspicious && enhScore >= 4) {
      extras.push({ ...enh });
    }
  }

  return [...merged, ...extras].sort((a, b) => a.y - b.y || a.x - b.x);
}

export function runWindowsBatchOcrWithBoxes(pngDir: string, timeoutMs = 60_000): Map<number, RawOcrLine[]> {
  const results = new Map<number, RawOcrLine[]>();
  if (process.platform !== "win32" || !fs.existsSync(pngDir)) return results;

  const escapedDir = pngDir.replace(/'/g, "''");
  const psScript = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine,Windows.Media.Ocr,ContentType=WindowsRuntime] | Out-Null
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($op, $type) {
  $m = $asTaskGeneric.MakeGenericMethod($type)
  $t = $m.Invoke($null, @($op))
  $t.Wait(-1) | Out-Null
  return $t.Result
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { exit 0 }
$files = Get-ChildItem -LiteralPath '${escapedDir}' -Filter 'page_*.png' | Sort-Object Name
$all = @()
foreach ($f in $files) {
  $sf = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($f.FullName)) ([Windows.Storage.StorageFile])
  $stream = Await ($sf.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $ocr = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $linesOut = @()
    foreach ($line in $ocr.Lines) {
      $minX = [double]::PositiveInfinity
      $minY = [double]::PositiveInfinity
      $maxX = 0.0
      $maxY = 0.0
      foreach ($w in $line.Words) {
        $r = $w.BoundingRect
        if ($r.X -lt $minX) { $minX = $r.X }
        if ($r.Y -lt $minY) { $minY = $r.Y }
        if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
        if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
      }
      if ($minX -lt [double]::PositiveInfinity -and $maxX -gt $minX -and $maxY -gt $minY) {
        $linesOut += [PSCustomObject]@{
          text = $line.Text
          x = [math]::Round($minX, 1)
          y = [math]::Round($minY, 1)
          w = [math]::Round($maxX - $minX, 1)
          h = [math]::Round($maxY - $minY, 1)
        }
      }
    }
    $all += [PSCustomObject]@{ file = $f.Name; lines = $linesOut }
  } finally {
    $stream.Dispose()
  }
}
ConvertTo-Json -InputObject $all -Depth 6 -Compress
`;

  const encodedCmd = Buffer.from(psScript, "utf16le").toString("base64");
  const proc = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encodedCmd],
    { encoding: "utf8", windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }
  );
  const stdout = (proc.stdout || "").trim();
  if (!stdout) return results;

  try {
    const jsonStart = Math.min(
      stdout.indexOf("[") >= 0 ? stdout.indexOf("[") : Infinity,
      stdout.indexOf("{") >= 0 ? stdout.indexOf("{") : Infinity
    );
    if (!Number.isFinite(jsonStart)) return results;
    const rawParsed = JSON.parse(stdout.slice(jsonStart)) as
      | Array<{ file?: string; lines?: RawOcrLine[] }>
      | { file?: string; lines?: RawOcrLine[] };
    for (const entry of Array.isArray(rawParsed) ? rawParsed : [rawParsed]) {
      const m = /^page_(\d+)\.png$/i.exec(entry.file || "");
      if (!m) continue;
      results.set(Number.parseInt(m[1], 10), Array.isArray(entry.lines) ? entry.lines : []);
    }
  } catch {
    return results;
  }
  return results;
}
