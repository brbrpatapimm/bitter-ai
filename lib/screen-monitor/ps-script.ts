import "server-only";

function buildScreenshotBlock(annotateGrid: boolean): string {
  return `
try {
  $bmp = $null
  if ($targetQuery.Length -gt 0) {
    $targetProc = $visibleProcs | Where-Object {
      $_.ProcessName.ToLower().Contains($targetQuery) -or $_.MainWindowTitle.ToLower().Contains($targetQuery)
    } | Select-Object -First 1
    if ($targetProc) {
      $thwnd = $targetProc.MainWindowHandle
      $matchedAppName = $targetProc.ProcessName
      $matchedTitle = $targetProc.MainWindowTitle
      if ([BitterScreenNativeV3]::IsIconic($thwnd)) {
        [void][BitterScreenNativeV3]::ShowWindow($thwnd, 9)
        Start-Sleep -Milliseconds 180
      }
      $rect = New-Object BitterScreenNativeV3+RECT
      if ([BitterScreenNativeV3]::GetWindowRect($thwnd, [ref]$rect)) {
        $rw = $rect.Right - $rect.Left
        $rh = $rect.Bottom - $rect.Top
        if ($rw -gt 40 -and $rh -gt 40) {
          $winLeft = $rect.Left; $winTop = $rect.Top
          $wbmp = New-Object System.Drawing.Bitmap($rw, $rh)
          $wg = [System.Drawing.Graphics]::FromImage($wbmp)
          $hdc = $wg.GetHdc()
          $pwOk = [BitterScreenNativeV3]::PrintWindow($thwnd, $hdc, 2)
          $wg.ReleaseHdc($hdc); $wg.Dispose()
          $hasPixels = $false
          if ($pwOk) {
            foreach ($fx in @(0.2, 0.5, 0.8)) {
              foreach ($fy in @(0.2, 0.5, 0.8)) {
                $px = $wbmp.GetPixel([int]($rw * $fx), [int]($rh * $fy))
                if (($px.R + $px.G + $px.B) -gt 12) { $hasPixels = $true; break }
              }
              if ($hasPixels) { break }
            }
          }
          if ($hasPixels) {
            $bmp = $wbmp; $capturedTarget = "window"
          } else {
            $wbmp.Dispose()
            $cbmp = New-Object System.Drawing.Bitmap($rw, $rh)
            $cg = [System.Drawing.Graphics]::FromImage($cbmp)
            $cg.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size($rw, $rh)))
            $cg.Dispose(); $bmp = $cbmp; $capturedTarget = "window"
          }
        }
      }
    }
  }
  if (-not $bmp) {
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $winLeft = $bounds.Left; $winTop = $bounds.Top
    $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $g.Dispose(); $capturedTarget = "desktop"
  }
  $origW = $bmp.Width; $origH = $bmp.Height; $maxW = 1024
  if ($bmp.Width -gt $maxW) {
    $newH = [int]([double]$bmp.Height * $maxW / $bmp.Width)
    $resized = New-Object System.Drawing.Bitmap($maxW, $newH)
    $rg = [System.Drawing.Graphics]::FromImage($resized)
    $rg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::Bilinear
    $rg.DrawImage($bmp, 0, 0, $maxW, $newH)
    $rg.Dispose(); $bmp.Dispose(); $bmp = $resized
  }
  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
  $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]72)
  $annotateGrid = ${annotateGrid ? "$true" : "$false"}
  if ($annotateGrid) {
    $abmp = New-Object System.Drawing.Bitmap($bmp)
    $ag = [System.Drawing.Graphics]::FromImage($abmp)
    $ag.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $aw = $abmp.Width; $ah = $abmp.Height
    $penRed = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(145, 255, 55, 55), 1)
    $penRed.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Dash
    $fontLbl = New-Object System.Drawing.Font('Consolas', 10, [System.Drawing.FontStyle]::Bold)
    $bgLbl = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(205, 16, 16, 20))
    $fgX = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 255, 110, 110))
    $fgY = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 80, 235, 255))
    foreach ($pct in @(10, 20, 30, 40, 50, 60, 70, 80, 90)) {
      $gx = [int]([double]$aw * $pct / 100.0); $gy = [int]([double]$ah * $pct / 100.0)
      $ag.DrawLine($penRed, $gx, 0, $gx, $ah); $ag.DrawLine($penRed, 0, $gy, $aw, $gy)
      $ag.FillRectangle($bgLbl, $gx + 2, 2, 24, 15); $ag.DrawString("$pct", $fontLbl, $fgX, [float]($gx + 3), [float]2)
      $ag.FillRectangle($bgLbl, 2, $gy + 2, 24, 15); $ag.DrawString("$pct", $fontLbl, $fgY, [float]3, [float]($gy + 2))
    }
    $penRed.Dispose(); $fontLbl.Dispose(); $bgLbl.Dispose(); $fgX.Dispose(); $fgY.Dispose(); $ag.Dispose()
    $ams = New-Object System.IO.MemoryStream
    $abmp.Save($ams, $codec, $ep)
    $annB64 = [Convert]::ToBase64String($ams.ToArray())
    $ams.Dispose(); $abmp.Dispose()
  }
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, $codec, $ep)
  $b64 = [Convert]::ToBase64String($ms.ToArray())
  $w = $bmp.Width; $h = $bmp.Height
  $ep.Dispose(); $ms.Dispose(); $bmp.Dispose()
} catch {
  $capErr = $_.Exception.Message
}
`;
}

export function buildCapturePowerShellScript(
  includeScreenshot: boolean,
  annotateGrid = false
): string {
  return `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$dllPath = $env:BITTER_DLL_PATH
if (Test-Path -LiteralPath $dllPath) { try { Add-Type -Path $dllPath } catch {} }
if (-not ([System.Management.Automation.PSTypeName]'BitterScreenNativeV3').Type) {
  $src = @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class BitterScreenNativeV3 {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  public static void EnableDpiAwareness() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); }
    catch { try { SetProcessDPIAware(); } catch {} }
  }
}
"@
  try { Add-Type -TypeDefinition $src -OutputAssembly $dllPath -OutputType Library; Add-Type -Path $dllPath }
  catch { Add-Type -TypeDefinition $src }
}
[void][BitterScreenNativeV3]::EnableDpiAwareness()
$hwnd = [BitterScreenNativeV3]::GetForegroundWindow()
$sb = New-Object System.Text.StringBuilder 512
[void][BitterScreenNativeV3]::GetWindowText($hwnd, $sb, $sb.Capacity)
[uint32]$procId = 0
[void][BitterScreenNativeV3]::GetWindowThreadProcessId($hwnd, [ref]$procId)
$procName = ""
try { if ($procId -gt 0) { $procName = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } } catch {}
$visibleProcs = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -and $_.MainWindowTitle.Trim().Length -gt 0 })
$openApps = @($visibleProcs | Select-Object -First 14 | ForEach-Object { @{ app = $_.ProcessName; title = $_.MainWindowTitle } })
$targetQuery = ([string]$env:BITTER_TARGET_APP).Trim().ToLower()
$capturedTarget = "desktop"; $matchedAppName = ""; $matchedTitle = ""
$b64 = ""; $annB64 = ""; $w = 0; $h = 0; $origW = 0; $origH = 0; $winLeft = 0; $winTop = 0; $capErr = ""
${includeScreenshot ? buildScreenshotBlock(annotateGrid) : ""}
@{
  activeApp = if ($matchedAppName) { $matchedAppName } else { $procName }
  activeTitle = if ($matchedTitle) { $matchedTitle } else { $sb.ToString() }
  capturedTarget = $capturedTarget; matchedApp = $matchedAppName
  width = $w; height = $h; originalWidth = $origW; originalHeight = $origH
  windowLeft = $winLeft; windowTop = $winTop
  imageBase64 = $b64; annotatedBase64 = $annB64
  openWindows = $openApps; error = $capErr
} | ConvertTo-Json -Compress -Depth 4
`;
}
