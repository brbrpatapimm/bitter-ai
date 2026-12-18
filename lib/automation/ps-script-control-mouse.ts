export const PS_SCRIPT_CONTROL_MOUSE = `
  # 0a. CURSOR POSITION & SCREEN TELEMETRY
  if ($req.action -eq 'mouse_position') {
    $curPt = New-Object BitterAppControlV6+POINT
    [void][BitterAppControlV6]::GetCursorPos([ref]$curPt)
    $vr = [BitterAppControlV6]::GetVirtualScreenRect()
    $pw = [BitterAppControlV6]::GetPrimaryScreenSize()
    $vw = [Math]::Max(1, $vr.Right - $vr.Left)
    $vh = [Math]::Max(1, $vr.Bottom - $vr.Top)
    $fgRectObj = Get-ActiveWindowMeta
    $fgApp = if ($fgRectObj) { $fgRectObj.app } else { "" }
    return @{
      ok = $true
      method = 'win32_mouse_position'
      cursor = @{ x = $curPt.X; y = $curPt.Y }
      screenBounds = @{ left = $vr.Left; top = $vr.Top; width = $vw; height = $vh; primaryWidth = $pw.X; primaryHeight = $pw.Y }
      activeWindow = $fgRectObj
      detail = "Cursor at ($($curPt.X), $($curPt.Y)); primary $($pw.X)x$($pw.Y); virtual $($vw)x$($vh); active=$fgApp"
    }
  }

  # 0b. SMOOTH MOUSE MOVE / HOVER
  if ($req.action -eq 'mouse_move') {
    $bounds = Get-MouseBounds $req
    if (-not $bounds.ok) { return $bounds }
    $fgCheck = Test-FatalForegroundWindow
    if ($fgCheck.blocked) {
      return @{ ok = $false; method = 'win32_smooth_mouse_move'; blockedFatalWindow = $true; error = $fgCheck.reason }
    }
    $targetPt = Resolve-CoordBounds $req.x $req.y $req.xPct $req.yPct $bounds.left $bounds.top $bounds.width $bounds.height ([bool]$bounds.absolute)
    $dur = if ($req.durationMs) { [Math]::Max(80, [Math]::Min(1500, [int]$req.durationMs)) } else { 180 }
    $ksRes = [BitterAppControlV6]::SmoothMoveMouse($targetPt.x, $targetPt.y, $dur)
    $endPt = New-Object BitterAppControlV6+POINT
    [void][BitterAppControlV6]::GetCursorPos([ref]$endPt)
    if ($ksRes -ne 'ok') {
      return @{
        ok = $false
        method = 'win32_smooth_mouse_move'
        app = $bounds.app
        abortedByKillSwitch = $true
        killSwitchReason = $ksRes
        cursor = @{ x = $endPt.X; y = $endPt.Y }
        error = "Kill-Switch triggered ($ksRes): AI mouse control halted immediately."
      }
    }
    return @{
      ok = $true
      method = 'win32_smooth_mouse_move'
      app = $bounds.app
      title = $bounds.title
      cursor = @{ x = $endPt.X; y = $endPt.Y }
      activeWindow = (Get-ActiveWindowMeta)
      detail = "Smoothly moved cursor to ($($endPt.X), $($endPt.Y)) in $($bounds.label)"
    }
  }

  # 0c. SMOOTH MOUSE CLICK (left / right / double / triple / middle)
  if ($req.action -eq 'mouse_click') {
    $bounds = Get-MouseBounds $req
    if (-not $bounds.ok) { return $bounds }
    $fgCheck = Test-FatalForegroundWindow
    if ($fgCheck.blocked) {
      return @{ ok = $false; method = 'win32_smooth_mouse_click'; blockedFatalWindow = $true; error = $fgCheck.reason }
    }
    if ($null -eq $req.x -and $null -eq $req.y -and $null -eq $req.xPct -and $null -eq $req.yPct) {
      $curNow = New-Object BitterAppControlV6+POINT
      [void][BitterAppControlV6]::GetCursorPos([ref]$curNow)
      $targetPt = @{ x = $curNow.X; y = $curNow.Y }
    } else {
      $targetPt = Resolve-CoordBounds $req.x $req.y $req.xPct $req.yPct $bounds.left $bounds.top $bounds.width $bounds.height ([bool]$bounds.absolute)
    }
    $btn = if ($req.button) { ($req.button + "").ToLower() } else { 'left' }
    $dur = if ($req.durationMs) { [Math]::Max(80, [Math]::Min(1500, [int]$req.durationMs)) } else { 160 }
    $ksRes = [BitterAppControlV6]::SendMouseClickSmooth($targetPt.x, $targetPt.y, $btn, $dur)
    $endPt = New-Object BitterAppControlV6+POINT
    [void][BitterAppControlV6]::GetCursorPos([ref]$endPt)
    if ($ksRes -ne 'ok') {
      return @{
        ok = $false
        method = 'win32_smooth_mouse_click'
        app = $bounds.app
        abortedByKillSwitch = $true
        killSwitchReason = $ksRes
        cursor = @{ x = $endPt.X; y = $endPt.Y }
        error = "Kill-Switch triggered ($ksRes): AI mouse click halted before execution."
      }
    }
    return @{
      ok = $true
      method = 'win32_smooth_mouse_click'
      app = $bounds.app
      title = $bounds.title
      cursor = @{ x = $endPt.X; y = $endPt.Y }
      activeWindow = (Get-ActiveWindowMeta)
      detail = "Performed $btn click at ($($endPt.X), $($endPt.Y)) in $($bounds.label)"
    }
  }

  # 0d. SMOOTH DRAG-AND-DROP
  if ($req.action -eq 'mouse_drag') {
    $bounds = Get-MouseBounds $req
    if (-not $bounds.ok) { return $bounds }
    $fgCheck = Test-FatalForegroundWindow
    if ($fgCheck.blocked) {
      return @{ ok = $false; method = 'win32_smooth_mouse_drag'; blockedFatalWindow = $true; error = $fgCheck.reason }
    }
    $fromPt = Resolve-CoordBounds $req.fromX $req.fromY $req.fromXPct $req.fromYPct $bounds.left $bounds.top $bounds.width $bounds.height ([bool]$bounds.absolute)
    $toXVal = if ($null -ne $req.toX) { $req.toX } else { $req.x }
    $toYVal = if ($null -ne $req.toY) { $req.toY } else { $req.y }
    $toXPctVal = if ($null -ne $req.toXPct) { $req.toXPct } else { $req.xPct }
    $toYPctVal = if ($null -ne $req.toYPct) { $req.toYPct } else { $req.yPct }
    $toPt = Resolve-CoordBounds $toXVal $toYVal $toXPctVal $toYPctVal $bounds.left $bounds.top $bounds.width $bounds.height ([bool]$bounds.absolute)
    $btn = if ($req.button) { ($req.button + "").ToLower() } else { 'left' }
    $dur = if ($req.durationMs) { [Math]::Max(80, [Math]::Min(1500, [int]$req.durationMs)) } else { 320 }
    $ksRes = [BitterAppControlV6]::SmoothDragMouse($fromPt.x, $fromPt.y, $toPt.x, $toPt.y, $btn, $dur)
    $endPt = New-Object BitterAppControlV6+POINT
    [void][BitterAppControlV6]::GetCursorPos([ref]$endPt)
    if ($ksRes -ne 'ok') {
      return @{
        ok = $false
        method = 'win32_smooth_mouse_drag'
        app = $bounds.app
        abortedByKillSwitch = $true
        killSwitchReason = $ksRes
        cursor = @{ x = $endPt.X; y = $endPt.Y }
        error = "Kill-Switch triggered ($ksRes): mouse button safely released and drag aborted."
      }
    }
    return @{
      ok = $true
      method = 'win32_smooth_mouse_drag'
      app = $bounds.app
      title = $bounds.title
      cursor = @{ x = $endPt.X; y = $endPt.Y }
      activeWindow = (Get-ActiveWindowMeta)
      detail = "Dragged ($btn) smoothly from ($($fromPt.x), $($fromPt.y)) to ($($toPt.x), $($toPt.y)) in $($bounds.label)"
    }
  }

  # 0e. FULL-SCREEN SCROLL WHEN TARGET APP IS NOT SPECIFIED (OR screen=true)
  if ($req.action -eq 'scroll' -and ($req.screen -or -not ($req.app + "").Trim())) {
    $fgCheck = Test-FatalForegroundWindow
    if ($fgCheck.blocked) {
      return @{ ok = $false; method = 'win32_desktop_scroll'; blockedFatalWindow = $true; error = $fgCheck.reason }
    }
    $dirStr = if ($req.direction) { ($req.direction + "").ToLower() } else { 'down' }
    $horiz = ($dirStr -eq 'left' -or $dirStr -eq 'right')
    $sign = if ($horiz) { if ($dirStr -eq 'right') { 1 } else { -1 } } else { if ($dirStr -eq 'up') { 1 } else { -1 } }
    $amt = if ($req.amount) { [Math]::Min(12, [Math]::Max(1, [int]$req.amount)) } else { 3 }
    $delta = $sign * $amt * 120
    if ($null -ne $req.x -or $null -ne $req.y -or $null -ne $req.xPct -or $null -ne $req.yPct) {
      $vr = [BitterAppControlV6]::GetVirtualScreenRect()
      $vw = [Math]::Max(1, $vr.Right - $vr.Left)
      $vh = [Math]::Max(1, $vr.Bottom - $vr.Top)
      $targetPt = Resolve-CoordBounds $req.x $req.y $req.xPct $req.yPct $vr.Left $vr.Top $vw $vh $true
      $sx = $targetPt.x; $sy = $targetPt.y
    } else {
      $curNow = New-Object BitterAppControlV6+POINT
      [void][BitterAppControlV6]::GetCursorPos([ref]$curNow)
      $sx = $curNow.X; $sy = $curNow.Y
    }
    $ksRes = [BitterAppControlV6]::SendMouseWheelSmooth($sx, $sy, $delta, $horiz, 160)
    if ($ksRes -ne 'ok') {
      return @{ ok = $false; method = 'win32_desktop_scroll'; abortedByKillSwitch = $true; killSwitchReason = $ksRes; error = "Kill-Switch triggered ($ksRes): scroll halted." }
    }
    return @{ ok = $true; method = 'win32_desktop_scroll'; cursor = @{ x = $sx; y = $sy }; activeWindow = (Get-ActiveWindowMeta); detail = "Scrolled $dirStr ($amt ticks) at ($sx, $sy)" }
  }
`;
