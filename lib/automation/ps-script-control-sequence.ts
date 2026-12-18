export const PS_SCRIPT_CONTROL_SEQUENCE = `
  # 0f. ATOMIC MOUSE SEQUENCE (Bitter Device multi-step mouse workflow)
  if ($req.action -eq 'mouse_sequence') {
    $stepsRaw = @($req.mouseSteps)
    if ($stepsRaw.Count -eq 0) {
      return @{ ok = $false; method = 'win32_mouse_sequence'; error = 'mouseSteps array is required and cannot be empty.' }
    }
    $maxSteps = [Math]::Min(12, $stepsRaw.Count)
    $bounds = Get-MouseBounds $req
    if (-not $bounds.ok) { return $bounds }
    $done = 0
    for ($i = 0; $i -lt $maxSteps; $i++) {
      $fgCheck = Test-FatalForegroundWindow
      if ($fgCheck.blocked) {
        return @{
          ok = $false
          method = 'win32_mouse_sequence'
          blockedFatalWindow = $true
          completedSteps = $done
          totalSteps = $maxSteps
          activeWindow = (Get-ActiveWindowMeta)
          error = $fgCheck.reason
        }
      }
      $step = $stepsRaw[$i]
      $sa = if ($step.action) { ($step.action + "").ToLower() } else { '' }
      $stepBounds = $bounds
      if ($step.screen) {
        $vr = [BitterAppControlV6]::GetVirtualScreenRect()
        $vw = [Math]::Max(1, $vr.Right - $vr.Left)
        $vh = [Math]::Max(1, $vr.Bottom - $vr.Top)
        $stepBounds = @{ ok = $true; absolute = $true; left = $vr.Left; top = $vr.Top; width = $vw; height = $vh; label = $bounds.label; app = $bounds.app; title = $bounds.title }
      }
      $ksRes = 'ok'
      if ($sa -eq 'move') {
        $pt = Resolve-CoordBounds $step.x $step.y $step.xPct $step.yPct $stepBounds.left $stepBounds.top $stepBounds.width $stepBounds.height ([bool]$stepBounds.absolute)
        $dur = if ($step.durationMs) { [Math]::Max(80, [Math]::Min(1500, [int]$step.durationMs)) } else { 200 }
        $ksRes = [BitterAppControlV6]::SmoothMoveMouse($pt.x, $pt.y, $dur)
      } elseif ($sa -eq 'click') {
        if ($null -eq $step.x -and $null -eq $step.y -and $null -eq $step.xPct -and $null -eq $step.yPct) {
          $curNow = New-Object BitterAppControlV6+POINT
          [void][BitterAppControlV6]::GetCursorPos([ref]$curNow)
          $pt = @{ x = $curNow.X; y = $curNow.Y }
        } else {
          $pt = Resolve-CoordBounds $step.x $step.y $step.xPct $step.yPct $stepBounds.left $stepBounds.top $stepBounds.width $stepBounds.height ([bool]$stepBounds.absolute)
        }
        $btn = if ($step.button) { ($step.button + "").ToLower() } else { 'left' }
        $dur = if ($step.durationMs) { [Math]::Max(80, [Math]::Min(1500, [int]$step.durationMs)) } else { 180 }
        $ksRes = [BitterAppControlV6]::SendMouseClickSmooth($pt.x, $pt.y, $btn, $dur)
      } elseif ($sa -eq 'drag') {
        $fromPt = Resolve-CoordBounds $step.fromX $step.fromY $step.fromXPct $step.fromYPct $stepBounds.left $stepBounds.top $stepBounds.width $stepBounds.height ([bool]$stepBounds.absolute)
        $toXVal = if ($null -ne $step.toX) { $step.toX } else { $step.x }
        $toYVal = if ($null -ne $step.toY) { $step.toY } else { $step.y }
        $toXPctVal = if ($null -ne $step.toXPct) { $step.toXPct } else { $step.xPct }
        $toYPctVal = if ($null -ne $step.toYPct) { $step.toYPct } else { $step.yPct }
        $toPt = Resolve-CoordBounds $toXVal $toYVal $toXPctVal $toYPctVal $stepBounds.left $stepBounds.top $stepBounds.width $stepBounds.height ([bool]$stepBounds.absolute)
        $btn = if ($step.button) { ($step.button + "").ToLower() } else { 'left' }
        $dur = if ($step.durationMs) { [Math]::Max(80, [Math]::Min(1500, [int]$step.durationMs)) } else { 280 }
        $ksRes = [BitterAppControlV6]::SmoothDragMouse($fromPt.x, $fromPt.y, $toPt.x, $toPt.y, $btn, $dur)
      } elseif ($sa -eq 'scroll') {
        $dirStr = if ($step.direction) { ($step.direction + "").ToLower() } else { 'down' }
        $horiz = ($dirStr -eq 'left' -or $dirStr -eq 'right')
        $sign = if ($horiz) { if ($dirStr -eq 'right') { 1 } else { -1 } } else { if ($dirStr -eq 'up') { 1 } else { -1 } }
        $amt = if ($step.scrollAmount) { [Math]::Min(12, [Math]::Max(1, [int]$step.scrollAmount)) } else { 3 }
        $delta = $sign * $amt * 120
        if ($null -ne $step.x -or $null -ne $step.y -or $null -ne $step.xPct -or $null -ne $step.yPct) {
          $pt = Resolve-CoordBounds $step.x $step.y $step.xPct $step.yPct $stepBounds.left $stepBounds.top $stepBounds.width $stepBounds.height ([bool]$stepBounds.absolute)
          $sx = $pt.x; $sy = $pt.y
        } else {
          $curNow = New-Object BitterAppControlV6+POINT
          [void][BitterAppControlV6]::GetCursorPos([ref]$curNow)
          $sx = $curNow.X; $sy = $curNow.Y
        }
        $ksRes = [BitterAppControlV6]::SendMouseWheelSmooth($sx, $sy, $delta, $horiz, 150)
      } elseif ($sa -eq 'wait') {
        $waitTotal = if ($step.waitMs) { [Math]::Max(30, [Math]::Min(2000, [int]$step.waitMs)) } else { 150 }
        $curW = New-Object BitterAppControlV6+POINT
        [void][BitterAppControlV6]::GetCursorPos([ref]$curW)
        $elapsedW = 0
        while ($elapsedW -lt $waitTotal) {
          Start-Sleep -Milliseconds 40
          $elapsedW += 40
          $ksCheck = [BitterAppControlV6]::CheckKillSwitch($curW.X, $curW.Y, $true)
          if ($ksCheck -ne 'ok') { $ksRes = $ksCheck; break }
        }
      } elseif ($sa -eq 'type') {
        $stepTxt = ($step.text + "")
        if ([bool]$step.clearFirst) {
          [void](Send-KeyCombo 'ctrl+a')
          Start-Sleep -Milliseconds 30
          [BitterAppControlV6]::SendVkTap(0x08)
          Start-Sleep -Milliseconds 30
        }
        [BitterAppControlV6]::SendUnicodeText($stepTxt)
        if ([bool]$step.pressEnter) {
          Start-Sleep -Milliseconds 40
          [BitterAppControlV6]::SendVkTap(0x0D)
        }
        $curT = New-Object BitterAppControlV6+POINT
        [void][BitterAppControlV6]::GetCursorPos([ref]$curT)
        $ksRes = [BitterAppControlV6]::CheckKillSwitch($curT.X, $curT.Y, $false)
      } elseif ($sa -eq 'press_key') {
        $stepKeys = ($step.keys + "").Trim()
        if ($stepKeys.Length -gt 0) { [void](Send-KeyCombo $stepKeys) }
        $curK = New-Object BitterAppControlV6+POINT
        [void][BitterAppControlV6]::GetCursorPos([ref]$curK)
        $ksRes = [BitterAppControlV6]::CheckKillSwitch($curK.X, $curK.Y, $false)
      } else {
        return @{ ok = $false; method = 'win32_mouse_sequence'; completedSteps = $done; totalSteps = $maxSteps; error = "Unsupported mouse_sequence step action '$sa' at step $($i + 1)." }
      }
      if ($ksRes -ne 'ok') {
        $endPt = New-Object BitterAppControlV6+POINT
        [void][BitterAppControlV6]::GetCursorPos([ref]$endPt)
        return @{
          ok = $false
          method = 'win32_mouse_sequence'
          app = $bounds.app
          abortedByKillSwitch = $true
          killSwitchReason = $ksRes
          completedSteps = $done
          totalSteps = $maxSteps
          cursor = @{ x = $endPt.X; y = $endPt.Y }
          activeWindow = (Get-ActiveWindowMeta)
          error = "Kill-Switch triggered ($ksRes) at step $($done + 1)/$($maxSteps): sequence halted safely."
        }
      }
      $done++
    }
    $finalPt = New-Object BitterAppControlV6+POINT
    [void][BitterAppControlV6]::GetCursorPos([ref]$finalPt)
    return @{
      ok = $true
      method = 'win32_mouse_sequence'
      app = $bounds.app
      title = $bounds.title
      completedSteps = $done
      totalSteps = $maxSteps
      cursor = @{ x = $finalPt.X; y = $finalPt.Y }
      activeWindow = (Get-ActiveWindowMeta)
      detail = "Executed $done/$maxSteps atomic mouse sequence steps in $($bounds.label)"
    }
  }
`;
