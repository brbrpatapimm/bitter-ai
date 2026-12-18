export const PS_SCRIPT_HELPERS = `
function Find-TargetWindow([string]$query) {
  $procs = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -and $_.MainWindowTitle.Trim().Length -gt 0 })
  if (-not $query -or $query.Trim().Length -eq 0) {
    $fg = [BitterAppControlV6]::GetForegroundWindow()
    $m = $procs | Where-Object { $_.MainWindowHandle -eq $fg } | Select-Object -First 1
    if ($m) { return $m }
    return ($procs | Select-Object -First 1)
  }
  $q = $query.Trim().ToLower()
  $exact = $procs | Where-Object { $_.ProcessName.ToLower() -eq $q } | Select-Object -First 1
  if ($exact) { return $exact }
  $sub = $procs | Where-Object { $_.ProcessName.ToLower().Contains($q) -or $_.MainWindowTitle.ToLower().Contains($q) } | Select-Object -First 1
  return $sub
}

function Map-KeyToVk([string]$k) {
  $lk = $k.Trim().ToLower()
  switch ($lk) {
    'enter' { return 0x0D }
    'return' { return 0x0D }
    'space' { return 0x20 }
    'tab' { return 0x09 }
    'esc' { return 0x1B }
    'escape' { return 0x1B }
    'backspace' { return 0x08 }
    'delete' { return 0x2E }
    'del' { return 0x2E }
    'up' { return 0x26 }
    'down' { return 0x28 }
    'left' { return 0x25 }
    'right' { return 0x27 }
    'home' { return 0x24 }
    'end' { return 0x23 }
    'pageup' { return 0x21 }
    'pagedown' { return 0x22 }
    'ctrl' { return 0x11 }
    'control' { return 0x11 }
    'alt' { return 0x12 }
    'shift' { return 0x10 }
    'win' { return 0x5B }
    'f1' { return 0x70 }
    'f2' { return 0x71 }
    'f3' { return 0x72 }
    'f4' { return 0x73 }
    'f5' { return 0x74 }
    'f6' { return 0x75 }
    'f7' { return 0x76 }
    'f8' { return 0x77 }
    'f9' { return 0x78 }
    'f10' { return 0x79 }
    'f11' { return 0x7A }
    'f12' { return 0x7B }
    'media_play_pause' { return 0xB3 }
    'media_next' { return 0xB0 }
    'media_prev' { return 0xB1 }
    'volume_mute' { return 0xAD }
    'volume_up' { return 0xAF }
    'volume_down' { return 0xAE }
    default {
      if ($lk.Length -eq 1) {
        $ch = [int][char]($lk.ToUpper()[0])
        if (($ch -ge 48 -and $ch -le 57) -or ($ch -ge 65 -and $ch -le 90)) {
          return $ch
        }
      }
      return 0
    }
  }
}

function Send-KeyCombo([string]$combo) {
  $parts = @($combo -split '\\+' | ForEach-Object { $_.Trim() } | Where-Object { $_.Length -gt 0 })
  if ($parts.Count -eq 0) { return $false }
  $vks = @()
  foreach ($p in $parts) {
    $vk = Map-KeyToVk $p
    if ($vk -eq 0) { return $false }
    $vks += [uint16]$vk
  }
  for ($i = 0; $i -lt $vks.Count; $i++) {
    [BitterAppControlV6]::SendVk($vks[$i], $false)
    Start-Sleep -Milliseconds 12
  }
  for ($i = $vks.Count - 1; $i -ge 0; $i--) {
    [BitterAppControlV6]::SendVk($vks[$i], $true)
    Start-Sleep -Milliseconds 10
  }
  return $true
}

function Invoke-UiaElement([IntPtr]$hwnd, [string]$searchName) {
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if (-not $root) { return $null }
  $q = $searchName.Trim().ToLower()
  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  $best = $null
  for ($i = 0; $i -lt $all.Count; $i++) {
    $el = $all.Item($i)
    if (-not $el) { continue }
    $nm = ""
    try { $nm = ($el.Current.Name + "").Trim() } catch {}
    if ($nm.Length -eq 0) { continue }
    $lnm = $nm.ToLower()
    if ($lnm -eq $q) { $best = $el; break }
    if (-not $best -and $lnm.Contains($q)) { $best = $el }
  }
  return $best
}

function With-HybridRestore([IntPtr]$targetHwnd, [scriptblock]$actionBlock) {
  $prevHwnd = [BitterAppControlV6]::GetForegroundWindow()
  $prevPt = New-Object BitterAppControlV6+POINT
  [void][BitterAppControlV6]::GetCursorPos([ref]$prevPt)
  $needRestore = ($prevHwnd -ne [IntPtr]::Zero -and $prevHwnd -ne $targetHwnd)
  $focused = [BitterAppControlV6]::ForceFocus($targetHwnd)
  if (-not $focused) {
    return @{ focused = $false; restored = $false }
  }
  try {
    Start-Sleep -Milliseconds 70
    & $actionBlock
    Start-Sleep -Milliseconds 60
  } finally {
    if ($needRestore) {
      [void][BitterAppControlV6]::SetCursorPos($prevPt.X, $prevPt.Y)
      [void][BitterAppControlV6]::ForceFocus($prevHwnd)
    }
  }
  return @{ focused = $true; restored = $needRestore }
}

function Resolve-CoordBounds($x, $y, $xPct, $yPct, $left, $top, $w, $h, [bool]$absoluteScreen) {
  $safeW = [Math]::Max(1, [int]$w)
  $safeH = [Math]::Max(1, [int]$h)
  $minX = [int]$left
  $maxX = $minX + $safeW - 1
  $minY = [int]$top
  $maxY = $minY + $safeH - 1
  if ($null -ne $xPct) {
    $px = [Math]::Max(0.0, [Math]::Min(100.0, [double]$xPct))
    $rx = $minX + ($safeW * $px) / 100.0
  } elseif ($null -ne $x) {
    $rx = if ($absoluteScreen) { [double]$x } else { $minX + [double]$x }
  } else {
    $rx = $minX + ($safeW / 2.0)
  }
  if ($null -ne $yPct) {
    $py = [Math]::Max(0.0, [Math]::Min(100.0, [double]$yPct))
    $ry = $minY + ($safeH * $py) / 100.0
  } elseif ($null -ne $y) {
    $ry = if ($absoluteScreen) { [double]$y } else { $minY + [double]$y }
  } else {
    $ry = $minY + ($safeH / 2.0)
  }
  $cx = [int][Math]::Round([Math]::Max($minX, [Math]::Min($maxX, $rx)))
  $cy = [int][Math]::Round([Math]::Max($minY, [Math]::Min($maxY, $ry)))
  return @{ x = $cx; y = $cy }
}

function Test-FatalForegroundWindow {
  $fg = [BitterAppControlV6]::GetForegroundWindow()
  if ($fg -eq [IntPtr]::Zero) { return @{ blocked = $false } }
  $title = ([BitterAppControlV6]::GetForegroundTitle() + "").Trim()
  $procName = ""
  try {
    [uint32]$fgPid = 0
    [void][BitterAppControlV6]::GetWindowThreadProcessId($fg, [ref]$fgPid)
    if ($fgPid -gt 0) {
      $fp = Get-Process -Id $fgPid -ErrorAction SilentlyContinue
      if ($fp) { $procName = ($fp.ProcessName + "").Trim() }
    }
  } catch {}
  if ($procName -match '^(consent|credentialuibroker|secinit|smartscreen|diskpart|regedit|bcdedit)$') {
    return @{ blocked = $true; reason = "Blocked: cannot automate elevated or protected OS process '$procName'." }
  }
  if ($title -match '(?i)\\b(user account control|windows security|keamanan windows|bitlocker|format disk|registry editor)\\b') {
    return @{ blocked = $true; reason = "Blocked: cannot automate elevated OS security dialog '$title'." }
  }
  return @{ blocked = $false; app = $procName; title = $title }
}

function Get-ActiveWindowMeta {
  $fg = [BitterAppControlV6]::GetForegroundWindow()
  if ($fg -eq [IntPtr]::Zero) { return $null }
  $fgTitle = ([BitterAppControlV6]::GetForegroundTitle() + "").Trim()
  $fgApp = ""
  try {
    [uint32]$fgPid = 0
    [void][BitterAppControlV6]::GetWindowThreadProcessId($fg, [ref]$fgPid)
    if ($fgPid -gt 0) {
      $fp = Get-Process -Id $fgPid -ErrorAction SilentlyContinue
      if ($fp) { $fgApp = ($fp.ProcessName + "").Trim() }
    }
    $wr = New-Object BitterAppControlV6+RECT
    if ([BitterAppControlV6]::GetWindowRect($fg, [ref]$wr)) {
      return @{
        app = $fgApp
        title = $fgTitle
        left = $wr.Left
        top = $wr.Top
        width = [Math]::Max(1, $wr.Right - $wr.Left)
        height = [Math]::Max(1, $wr.Bottom - $wr.Top)
      }
    }
  } catch {}
  if ($fgApp -or $fgTitle) {
    return @{ app = $fgApp; title = $fgTitle; left = 0; top = 0; width = 0; height = 0 }
  }
  return $null
}

function Get-MouseBounds($req) {
  $appQ = ($req.app + "").Trim()
  if (-not $req.screen -and $appQ.Length -gt 0) {
    $proc = Find-TargetWindow $appQ
    if (-not $proc) {
      return @{ ok = $false; error = "No open window found matching '$appQ'." }
    }
    $hwnd = $proc.MainWindowHandle
    [void][BitterAppControlV6]::ForceFocus($hwnd)
    Start-Sleep -Milliseconds 60
    $r = New-Object BitterAppControlV6+RECT
    [void][BitterAppControlV6]::GetWindowRect($hwnd, [ref]$r)
    $w = [Math]::Max(1, $r.Right - $r.Left)
    $h = [Math]::Max(1, $r.Bottom - $r.Top)
    return @{ ok = $true; absolute = $false; left = $r.Left; top = $r.Top; width = $w; height = $h; label = "$($proc.ProcessName) ($($proc.MainWindowTitle))"; app = $proc.ProcessName; title = $proc.MainWindowTitle }
  }
  $vr = [BitterAppControlV6]::GetVirtualScreenRect()
  $vw = [Math]::Max(1, $vr.Right - $vr.Left)
  $vh = [Math]::Max(1, $vr.Bottom - $vr.Top)
  return @{ ok = $true; absolute = $true; left = $vr.Left; top = $vr.Top; width = $vw; height = $vh; label = "Desktop screen ($vw x $vh)"; app = "Desktop"; title = "Virtual Screen" }
}
`;
