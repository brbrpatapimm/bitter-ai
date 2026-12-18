export const PS_SCRIPT_CONTROL_WINDOW = `
  # All remaining actions target a visible window
  $proc = Find-TargetWindow ($req.app + "")
  if (-not $proc) {
    return @{ ok = $false; error = "No open window found matching '$($req.app)'." }
  }
  $hwnd = $proc.MainWindowHandle
  $rect = New-Object BitterAppControlV6+RECT
  [void][BitterAppControlV6]::GetWindowRect($hwnd, [ref]$rect)
  $rw = [Math]::Max(1, $rect.Right - $rect.Left)
  $rh = [Math]::Max(1, $rect.Bottom - $rect.Top)
  $isChromium = @('brave', 'chrome', 'msedge', 'opera', 'vivaldi', 'electron', 'discord', 'code', 'spotify') -contains $proc.ProcessName.ToLower()

  # 3a. ATOMIC NAVIGATE URL (Native Fallback when CDP is OFF)
  if ($req.action -eq 'navigate_url') {
    $rawUrl = ($req.url + "").Trim()
    if (-not $rawUrl) { $rawUrl = ($req.target + "").Trim() }
    if (-not $rawUrl) {
      return @{ ok = $false; error = "url is required for navigate_url." }
    }
    if ($rawUrl -notmatch '^https?://') { $rawUrl = "https://$rawUrl" }
    $titleBefore = $proc.MainWindowTitle
    $oldClip = ""
    $hadClip = $false
    try {
      if ([System.Windows.Forms.Clipboard]::ContainsText()) {
        $oldClip = [System.Windows.Forms.Clipboard]::GetText()
        $hadClip = $true
      }
    } catch {}

    $resFocus = With-HybridRestore $hwnd {
      try { [System.Windows.Forms.Clipboard]::SetText($rawUrl) } catch {}
      Start-Sleep -Milliseconds 35
      if ($req.openNewTab) {
        [void](Send-KeyCombo 'ctrl+t')
        Start-Sleep -Milliseconds 130
      } else {
        [void](Send-KeyCombo 'ctrl+l')
        Start-Sleep -Milliseconds 100
      }
      [void](Send-KeyCombo 'ctrl+v')
      Start-Sleep -Milliseconds 70
      [BitterAppControlV6]::SendVkTap(0x0D)
      Start-Sleep -Milliseconds 100
    }

    try {
      if ($hadClip) { [System.Windows.Forms.Clipboard]::SetText($oldClip) }
    } catch {}

    if (-not $resFocus.focused) {
      return @{
        ok = $false
        method = 'native_atomic_navigate'
        app = $proc.ProcessName
        titleBefore = $titleBefore
        verifiedChanged = $false
        error = "Windows blocked foreground focus transfer to $($proc.ProcessName). Enable Brave Background Control (CDP port 9222) in Settings -> Monitor for 100% true-background browser control."
      }
    }

    $titleAfter = $titleBefore
    for ($w = 0; $w -lt 8; $w++) {
      Start-Sleep -Milliseconds 200
      try {
        $fresh = Get-Process -Id $proc.Id -ErrorAction SilentlyContinue
        if ($fresh -and $fresh.MainWindowTitle -and $fresh.MainWindowTitle -ne $titleBefore) {
          $titleAfter = $fresh.MainWindowTitle
          break
        }
      } catch {}
    }
    $changed = ($titleAfter -ne $titleBefore)
    return @{
      ok = $changed
      method = 'native_atomic_navigate'
      app = $proc.ProcessName
      url = $rawUrl
      titleBefore = $titleBefore
      titleAfter = $titleAfter
      verifiedChanged = $changed
      restoredPreviousWindow = $resFocus.restored
      detail = if ($changed) {
        "Navigated $($proc.ProcessName) to $rawUrl (title changed: '$titleAfter') and restored your active window"
      } else {
        "Sent navigation to $rawUrl, but $($proc.ProcessName) window title did NOT change (still '$titleAfter'). Enable Brave Background Control (CDP) in Settings -> Monitor for 100% reliable background navigation."
      }
      error = if ($changed) { $null } else { "Window title did not change after navigation (still '$titleAfter')." }
    }
  }

  # 3. WINDOW MANAGEMENT
  if ($req.action -eq 'window') {
    $wAct = ($req.windowAction + "").ToLower()
    if ($wAct -eq 'minimize') { [void][BitterAppControlV6]::ShowWindow($hwnd, 6) }
    elseif ($wAct -eq 'maximize') { [void][BitterAppControlV6]::ShowWindow($hwnd, 3) }
    elseif ($wAct -eq 'restore') { [void][BitterAppControlV6]::ShowWindow($hwnd, 9) }
    else { [void][BitterAppControlV6]::ForceFocus($hwnd) }
    return @{ ok = $true; method = 'win32_window'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Window action '$wAct' executed" }
  }

  # 4. CLICK UI ELEMENT BY NAME
  if ($req.action -eq 'click_element') {
    $targetElName = ($req.elementName + "").Trim()
    if (-not $targetElName) { return @{ ok = $false; error = "elementName is required for click_element." } }
    $el = Invoke-UiaElement $hwnd $targetElName
    if (-not $el) {
      return @{ ok = $false; app = $proc.ProcessName; title = $proc.MainWindowTitle; error = "UI element '$targetElName' not found in $($proc.ProcessName). Call inspect_app_ui first to see available element names or use click_xy." }
    }
    $foundName = ($el.Current.Name + "").Trim()
    $invPat = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invPat)) {
      $invPat.Invoke()
      return @{ ok = $true; method = 'background_uia_invoke'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Clicked '$foundName' purely in background via UI Automation"; restoredPreviousWindow = $false }
    }
    $togPat = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$togPat)) {
      $togPat.Toggle()
      return @{ ok = $true; method = 'background_uia_toggle'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Toggled '$foundName' purely in background via UI Automation"; restoredPreviousWindow = $false }
    }
    $selPat = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selPat)) {
      $selPat.Select()
      return @{ ok = $true; method = 'background_uia_select'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Selected '$foundName' purely in background via UI Automation"; restoredPreviousWindow = $false }
    }
    $br = $el.Current.BoundingRectangle
    if ([double]::IsInfinity($br.Left) -or [double]::IsNaN($br.Left)) {
      return @{ ok = $false; app = $proc.ProcessName; error = "Found '$foundName' but it has no clickable screen bounds." }
    }
    $sx = [int]($br.Left + ($br.Width / 2))
    $sy = [int]($br.Top + ($br.Height / 2))
    $btn = if ($req.button) { $req.button } else { 'left' }
    $resFocus = With-HybridRestore $hwnd { [BitterAppControlV6]::SendMouseClick($sx, $sy, $btn) }
    if (-not $resFocus.focused) {
      return @{ ok = $false; method = 'hybrid_uia_bounds_click'; app = $proc.ProcessName; error = "Windows blocked foreground focus transfer to $($proc.ProcessName)." }
    }
    return @{ ok = $true; method = 'hybrid_uia_bounds_click'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Clicked '$foundName' at ($sx, $sy) and restored your active window"; restoredPreviousWindow = $resFocus.restored }
  }

  # 5. CLICK BY COORDINATES
  if ($req.action -eq 'click_xy') {
    $relX = if ($null -ne $req.xPct) { [int](($rw * [double]$req.xPct) / 100.0) } elseif ($null -ne $req.x) { [int]$req.x } else { [int]($rw / 2) }
    $relY = if ($null -ne $req.yPct) { [int](($rh * [double]$req.yPct) / 100.0) } elseif ($null -ne $req.y) { [int]$req.y } else { [int]($rh / 2) }
    $sx = $rect.Left + $relX
    $sy = $rect.Top + $relY
    $btn = if ($req.button) { $req.button } else { 'left' }

    if (-not $isChromium -and $btn -ne 'double') {
      $posted = [BitterAppControlV6]::PostBackgroundClick($hwnd, $sx, $sy, $btn)
      if ($posted) {
        return @{ ok = $true; method = 'background_postmessage_click'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Background-clicked ($relX, $relY) in $($proc.ProcessName) without moving cursor"; restoredPreviousWindow = $false }
      }
    }

    $resFocus = With-HybridRestore $hwnd { [BitterAppControlV6]::SendMouseClick($sx, $sy, $btn) }
    if (-not $resFocus.focused) {
      return @{ ok = $false; method = 'hybrid_background_click'; app = $proc.ProcessName; error = "Windows blocked foreground focus transfer to $($proc.ProcessName)." }
    }
    return @{ ok = $true; method = 'hybrid_background_click'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Clicked ($relX, $relY) in $($proc.ProcessName) and restored your active window"; restoredPreviousWindow = $resFocus.restored }
  }

  # 6. TYPE TEXT
  if ($req.action -eq 'type_text') {
    $txt = ($req.text + "")
    $targetElName = ($req.elementName + "").Trim()
    $el = if ($targetElName.Length -gt 0) { Invoke-UiaElement $hwnd $targetElName } else { $null }

    if ($el -and -not $req.pressEnter) {
      $valPat = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valPat)) {
        if (-not $valPat.Current.IsReadOnly) {
          $valPat.SetValue($txt)
          return @{ ok = $true; method = 'background_uia_value'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Set text in '$($el.Current.Name)' purely in background"; restoredPreviousWindow = $false }
        }
      }
    }

    if ([bool]$req.keepFocus) {
      $fgFocused = [BitterAppControlV6]::ForceFocus($hwnd)
      if (-not $fgFocused) {
        return @{ ok = $false; method = 'foreground_type_text'; app = $proc.ProcessName; error = "Windows blocked foreground focus transfer to $($proc.ProcessName)." }
      }
      Start-Sleep -Milliseconds 50
      if ($el) {
        $br = $el.Current.BoundingRectangle
        if (-not [double]::IsInfinity($br.Left) -and -not [double]::IsNaN($br.Left)) {
          [BitterAppControlV6]::SendMouseClick([int]($br.Left + $br.Width / 2), [int]($br.Top + $br.Height / 2), 'left')
          Start-Sleep -Milliseconds 35
        }
      }
      if ($req.clearFirst) {
        [void](Send-KeyCombo 'ctrl+a')
        Start-Sleep -Milliseconds 25
        [BitterAppControlV6]::SendVkTap(0x08)
        Start-Sleep -Milliseconds 25
      }
      [BitterAppControlV6]::SendUnicodeText($txt)
      if ($req.pressEnter) {
        Start-Sleep -Milliseconds 40
        [BitterAppControlV6]::SendVkTap(0x0D)
      }
      return @{ ok = $true; method = 'foreground_type_text'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Typed text into focused $($proc.ProcessName)"; restoredPreviousWindow = $false }
    }

    $resFocus = With-HybridRestore $hwnd {
      if ($el) {
        $br = $el.Current.BoundingRectangle
        if (-not [double]::IsInfinity($br.Left) -and -not [double]::IsNaN($br.Left)) {
          [BitterAppControlV6]::SendMouseClick([int]($br.Left + $br.Width / 2), [int]($br.Top + $br.Height / 2), 'left')
          Start-Sleep -Milliseconds 35
        }
      }
      if ($req.clearFirst) {
        [void](Send-KeyCombo 'ctrl+a')
        Start-Sleep -Milliseconds 25
        [BitterAppControlV6]::SendVkTap(0x08)
        Start-Sleep -Milliseconds 25
      }
      [BitterAppControlV6]::SendUnicodeText($txt)
      if ($req.pressEnter) {
        Start-Sleep -Milliseconds 25
        [BitterAppControlV6]::SendVkTap(0x0D)
      }
    }
    if (-not $resFocus.focused) {
      return @{ ok = $false; method = 'hybrid_type_text'; app = $proc.ProcessName; error = "Windows blocked foreground focus transfer to $($proc.ProcessName)." }
    }
    return @{ ok = $true; method = 'hybrid_type_text'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Typed text into $($proc.ProcessName) and restored your active window"; restoredPreviousWindow = $resFocus.restored }
  }

  # 7. PRESS KEY
  if ($req.action -eq 'press_key') {
    $kStr = ($req.keys + "").Trim()
    if (-not $kStr) { return @{ ok = $false; error = "keys parameter is required for press_key." } }
    if ([bool]$req.keepFocus) {
      $fgFocused = [BitterAppControlV6]::ForceFocus($hwnd)
      if (-not $fgFocused) {
        return @{ ok = $false; method = 'foreground_press_key'; app = $proc.ProcessName; error = "Windows blocked foreground focus transfer to $($proc.ProcessName)." }
      }
      Start-Sleep -Milliseconds 50
      [void](Send-KeyCombo $kStr)
      return @{ ok = $true; method = 'foreground_press_key'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Sent key '$kStr' to focused $($proc.ProcessName)"; restoredPreviousWindow = $false }
    }
    $resFocus = With-HybridRestore $hwnd { [void](Send-KeyCombo $kStr) }
    if (-not $resFocus.focused) {
      return @{ ok = $false; method = 'hybrid_press_key'; app = $proc.ProcessName; error = "Windows blocked foreground focus transfer to $($proc.ProcessName)." }
    }
    return @{ ok = $true; method = 'hybrid_press_key'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Sent key '$kStr' to $($proc.ProcessName) and restored your active window"; restoredPreviousWindow = $resFocus.restored }
  }

  # 8. SCROLL WINDOW (4-WAY)
  if ($req.action -eq 'scroll') {
    $fgCheck = Test-FatalForegroundWindow
    if ($fgCheck.blocked) {
      return @{ ok = $false; method = 'hybrid_scroll'; blockedFatalWindow = $true; error = $fgCheck.reason }
    }
    $dirStr = if ($req.direction) { ($req.direction + "").ToLower() } else { 'down' }
    $horiz = ($dirStr -eq 'left' -or $dirStr -eq 'right')
    $dir = if ($horiz) { if ($dirStr -eq 'right') { 1 } else { -1 } } else { if ($dirStr -eq 'up') { 1 } else { -1 } }
    $amt = if ($req.amount) { [Math]::Min(12, [Math]::Max(1, [int]$req.amount)) } else { 3 }
    $delta = $dir * $amt * 120
    $sx = $rect.Left + [int]($rw / 2)
    $sy = $rect.Top + [int]($rh / 2)
    $resFocus = With-HybridRestore $hwnd { [void][BitterAppControlV6]::SendMouseWheelSmooth($sx, $sy, $delta, $horiz, 140) }
    if (-not $resFocus.focused) {
      return @{ ok = $false; method = 'hybrid_scroll'; app = $proc.ProcessName; error = "Windows blocked foreground focus transfer to $($proc.ProcessName)." }
    }
    return @{ ok = $true; method = 'hybrid_scroll'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Scrolled $dirStr in $($proc.ProcessName) and restored your active window"; restoredPreviousWindow = $resFocus.restored }
  }

  return @{ ok = $false; error = "Unknown control_app action: $($req.action)" }
`;
