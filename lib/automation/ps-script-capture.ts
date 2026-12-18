export const PS_SCRIPT_CAPTURE = `
function Handle-Capture($req) {
  $visibleProcs = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -and $_.MainWindowTitle.Trim().Length -gt 0 })
  $openApps = @($visibleProcs | Select-Object -First 14 | ForEach-Object { @{ app = $_.ProcessName; title = $_.MainWindowTitle } })
  $targetQuery = (($req.targetApp + "").Trim()).ToLower()
  $annotateGrid = [bool]$req.annotateGrid

  $fgMeta = Get-ActiveWindowMeta
  $matchedAppName = if ($fgMeta) { $fgMeta.app } else { "" }
  $matchedTitle = if ($fgMeta) { $fgMeta.title } else { "" }
  $capturedTarget = "desktop"
  $b64 = ""
  $annB64 = ""
  $w = 0; $h = 0; $origW = 0; $origH = 0; $winLeft = 0; $winTop = 0
  $capErr = ""

  try {
    $bmp = $null
    if ($targetQuery.Length -gt 0) {
      $targetProc = Find-TargetWindow $targetQuery
      if ($targetProc) {
        $thwnd = $targetProc.MainWindowHandle
        $matchedAppName = $targetProc.ProcessName
        $matchedTitle = $targetProc.MainWindowTitle
        if ([BitterAppControlV6]::IsIconic($thwnd)) {
          [void][BitterAppControlV6]::ShowWindow($thwnd, 9)
          Start-Sleep -Milliseconds 140
        }
        $rect = New-Object BitterAppControlV6+RECT
        if ([BitterAppControlV6]::GetWindowRect($thwnd, [ref]$rect)) {
          $rw = $rect.Right - $rect.Left
          $rh = $rect.Bottom - $rect.Top
          if ($rw -gt 40 -and $rh -gt 40) {
            $winLeft = $rect.Left
            $winTop = $rect.Top
            $wbmp = New-Object System.Drawing.Bitmap($rw, $rh)
            $wg = [System.Drawing.Graphics]::FromImage($wbmp)
            $hdc = $wg.GetHdc()
            $pwOk = [BitterAppControlV6]::PrintWindow($thwnd, $hdc, 2)
            $wg.ReleaseHdc($hdc)
            $wg.Dispose()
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
              $bmp = $wbmp
              $capturedTarget = "window"
            } else {
              $wbmp.Dispose()
              $cbmp = New-Object System.Drawing.Bitmap($rw, $rh)
              $cg = [System.Drawing.Graphics]::FromImage($cbmp)
              $cg.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size($rw, $rh)))
              $cg.Dispose()
              $bmp = $cbmp
              $capturedTarget = "window"
            }
          }
        }
      }
    }

    if (-not $bmp) {
      $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $winLeft = $bounds.Left
      $winTop = $bounds.Top
      $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
      $g.Dispose()
      $capturedTarget = "desktop"
    }

    $origW = $bmp.Width
    $origH = $bmp.Height
    $maxW = 1280
    if ($bmp.Width -gt $maxW) {
      $newH = [int]([double]$bmp.Height * $maxW / $bmp.Width)
      $resized = New-Object System.Drawing.Bitmap($maxW, $newH)
      $rg = [System.Drawing.Graphics]::FromImage($resized)
      $rg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $rg.DrawImage($bmp, 0, 0, $maxW, $newH)
      $rg.Dispose()
      $bmp.Dispose()
      $bmp = $resized
    }

    $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
    $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
    $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]78)

    if ($annotateGrid) {
      $abmp = New-Object System.Drawing.Bitmap($bmp)
      $ag = [System.Drawing.Graphics]::FromImage($abmp)
      $ag.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
      $aw = $abmp.Width
      $ah = $abmp.Height
      $penRed = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(145, 255, 55, 55), 1)
      $penRed.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Dash
      $fontLbl = New-Object System.Drawing.Font('Consolas', 10, [System.Drawing.FontStyle]::Bold)
      $bgLbl = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(205, 16, 16, 20))
      $fgX = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 255, 110, 110))
      $fgY = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 80, 235, 255))
      foreach ($pct in @(10, 20, 30, 40, 50, 60, 70, 80, 90)) {
        $gx = [int]([double]$aw * $pct / 100.0)
        $gy = [int]([double]$ah * $pct / 100.0)
        $ag.DrawLine($penRed, $gx, 0, $gx, $ah)
        $ag.DrawLine($penRed, 0, $gy, $aw, $gy)
        $ag.FillRectangle($bgLbl, $gx + 2, 2, 24, 15)
        $ag.DrawString("$pct", $fontLbl, $fgX, [float]($gx + 3), [float]2)
        $ag.FillRectangle($bgLbl, 2, $gy + 2, 24, 15)
        $ag.DrawString("$pct", $fontLbl, $fgY, [float]3, [float]($gy + 2))
      }
      $penRed.Dispose()
      $fontLbl.Dispose()
      $bgLbl.Dispose()
      $fgX.Dispose()
      $fgY.Dispose()
      $ag.Dispose()
      $ams = New-Object System.IO.MemoryStream
      $abmp.Save($ams, $codec, $ep)
      $annB64 = [Convert]::ToBase64String($ams.ToArray())
      $ams.Dispose()
      $abmp.Dispose()
    }

    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, $codec, $ep)
    $b64 = [Convert]::ToBase64String($ms.ToArray())
    $w = $bmp.Width
    $h = $bmp.Height
    $ep.Dispose()
    $ms.Dispose()
    $bmp.Dispose()
  } catch {
    $capErr = $_.Exception.Message
  }

  return @{
    ok = ($b64.Length -gt 0)
    activeApp = $matchedAppName
    activeTitle = $matchedTitle
    capturedTarget = $capturedTarget
    matchedApp = $matchedAppName
    width = $w
    height = $h
    originalWidth = $origW
    originalHeight = $origH
    windowLeft = $winLeft
    windowTop = $winTop
    imageBase64 = $b64
    annotatedBase64 = $annB64
    openWindows = $openApps
    error = $capErr
  }
}
`;
