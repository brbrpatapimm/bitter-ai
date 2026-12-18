export const PS_SCRIPT_CONTROL_APPS = `
  # 0. LIST RUNNING & INSTALLED APPS
  if ($req.action -eq 'list_apps') {
    $q = (($req.search + "") + ($req.app + "")).Trim().ToLower()
    $running = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -and $_.MainWindowTitle.Trim().Length -gt 0 } | ForEach-Object {
      @{ app = $_.ProcessName; title = $_.MainWindowTitle }
    })
    if ($q.Length -gt 0) {
      $running = @($running | Where-Object { $_.app.ToLower().Contains($q) -or $_.title.ToLower().Contains($q) })
    }
    $installed = @()
    try {
      $startApps = @(Get-StartApps | Where-Object { $_.Name -and $_.AppID })
      if ($q.Length -gt 0) {
        $startApps = @($startApps | Where-Object { $_.Name.ToLower().Contains($q) -or $_.AppID.ToLower().Contains($q) })
      }
      $installed = @($startApps | Sort-Object Name | Select-Object -First 60 | ForEach-Object {
        @{ name = $_.Name; appId = $_.AppID }
      })
    } catch {}
    return @{
      ok = $true
      method = 'windows_start_apps'
      detail = "Found $($running.Count) running windows and $($installed.Count) installed apps"
      runningApps = @($running | Select-Object -First 25)
      installedApps = $installed
    }
  }

  # 1. LAUNCH ANY APP / URL / FILE
  if ($req.action -eq 'launch') {
    $tgt = ($req.target + "").Trim()
    if (-not $tgt) { $tgt = ($req.app + "").Trim() }
    if (-not $tgt) {
      return @{ ok = $false; error = "target is required for launch action." }
    }

    if ($tgt -match '^[a-zA-Z][a-zA-Z0-9+.-]*://' -or (Test-Path -LiteralPath $tgt)) {
      try {
        Start-Process $tgt | Out-Null
        return @{ ok = $true; method = 'shell_launch'; detail = "Launched $tgt" }
      } catch {
        return @{ ok = $false; error = "Failed to launch '$tgt': $($_.Exception.Message)" }
      }
    }

    $ql = $tgt.ToLower()
    $qlNoExe = $ql -replace '\\.exe$', ''
    $qlClean = ($qlNoExe -replace '(playerbeta|player|beta|desktop|client)$', '').Trim()

    $runningMatch = Find-TargetWindow $qlNoExe
    if (-not $runningMatch -and $qlClean.Length -ge 3 -and $qlClean -ne $qlNoExe) {
      $runningMatch = Find-TargetWindow $qlClean
    }
    if ($runningMatch) {
      [void][BitterAppControlV6]::ForceFocus($runningMatch.MainWindowHandle)
      Start-Sleep -Milliseconds 80
      return @{
        ok = $true
        method = 'already_running_focus'
        alreadyRunning = $true
        app = $runningMatch.ProcessName
        title = $runningMatch.MainWindowTitle
        activeWindow = (Get-ActiveWindowMeta)
        detail = "App '$($runningMatch.ProcessName)' is already open and focused — ready for capture_screenshot or mouse_click."
      }
    }

    try {
      $allStart = @(Get-StartApps | Where-Object { $_.Name -and $_.AppID })
      $exactStart = $allStart | Where-Object { $_.Name.ToLower() -eq $qlNoExe } | Select-Object -First 1
      if (-not $exactStart) {
        $exactStart = $allStart | Where-Object { $_.Name.ToLower().StartsWith($qlNoExe) } | Select-Object -First 1
      }
      if (-not $exactStart) {
        $exactStart = $allStart | Where-Object { $_.Name.ToLower().Contains($qlNoExe) -or $_.AppID.ToLower().Contains($qlNoExe) } | Select-Object -First 1
      }
      if (-not $exactStart -and $qlClean.Length -ge 3 -and $qlClean -ne $qlNoExe) {
        $exactStart = $allStart | Where-Object { $_.Name.ToLower().Contains($qlClean) -or $_.AppID.ToLower().Contains($qlClean) } | Select-Object -First 1
      }
      if ($exactStart) {
        Start-Process "explorer.exe" -ArgumentList "shell:AppsFolder\\$($exactStart.AppID)" | Out-Null
        return @{ ok = $true; method = 'start_apps_folder'; app = $exactStart.Name; detail = "Launched installed app '$($exactStart.Name)' via Windows AppsFolder" }
      }
    } catch {}

    try {
      $exeName = if ($ql.EndsWith('.exe')) { $tgt } else { "$tgt.exe" }
      foreach ($regBase in @(
        "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\$exeName",
        "HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\$exeName"
      )) {
        if (Test-Path $regBase) {
          $regExe = (Get-ItemProperty -Path $regBase -ErrorAction SilentlyContinue).'(default)'
          if ($regExe -and (Test-Path -LiteralPath $regExe)) {
            Start-Process -FilePath $regExe | Out-Null
            return @{ ok = $true; method = 'registry_app_path'; app = $exeName; detail = "Launched $exeName from Windows App Paths" }
          }
        }
      }
    } catch {}

    try {
      $menuDirs = @(
        "$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs",
        "$env:AppData\\Microsoft\\Windows\\Start Menu\\Programs"
      )
      foreach ($dir in $menuDirs) {
        if (-not (Test-Path $dir)) { continue }
        $lnk = Get-ChildItem -Path $dir -Filter "*.lnk" -Recurse -ErrorAction SilentlyContinue | Where-Object {
          $_.BaseName.ToLower().Contains($qlNoExe)
        } | Select-Object -First 1
        if ($lnk) {
          Start-Process -FilePath $lnk.FullName | Out-Null
          return @{ ok = $true; method = 'start_menu_shortcut'; app = $lnk.BaseName; detail = "Launched shortcut '$($lnk.BaseName)'" }
        }
      }
    } catch {}

    try {
      Start-Process $tgt | Out-Null
      return @{ ok = $true; method = 'shell_launch'; detail = "Launched $tgt" }
    } catch {
      return @{ ok = $false; error = "Could not find or launch '$tgt'. Call control_app(action='list_apps') to see installed apps on this PC." }
    }
  }

  # 2. MEDIA CONTROL
  if ($req.action -eq 'media') {
    $mAct = ($req.mediaAction + "").ToLower()
    if (-not $mAct) { $mAct = 'play_pause' }
    $appQ = ($req.app + "").Trim()

    if ($mAct -eq 'mute' -or $mAct -eq 'volume_up' -or $mAct -eq 'volume_down') {
      $vk = if ($mAct -eq 'mute') { 0xAD } elseif ($mAct -eq 'volume_up') { 0xAF } else { 0xAE }
      [BitterAppControlV6]::SendVkTap([uint16]$vk)
      return @{ ok = $true; method = 'background_media_vk'; detail = "Sent global media key: $mAct"; restoredPreviousWindow = $false }
    }

    if ($appQ.Length -gt 0) {
      $proc = Find-TargetWindow $appQ
      if ($proc) {
        $thwnd = $proc.MainWindowHandle
        $isYouTube = $proc.MainWindowTitle.ToLower().Contains('youtube')
        $btnKeywords = if ($mAct -eq 'next') { @('next (shift+n)', 'next') } elseif ($mAct -eq 'previous') { @('previous') } else { @('play (k)', 'pause (k)', 'play', 'pause') }
        foreach ($kw in $btnKeywords) {
          $el = Invoke-UiaElement $thwnd $kw
          if ($el) {
            $invPat = $null
            if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invPat)) {
              $invPat.Invoke()
              return @{ ok = $true; method = 'background_uia_invoke'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Background-invoked '$($el.Current.Name)' via UI Automation"; restoredPreviousWindow = $false }
            }
          }
        }
        if ($isYouTube) {
          $ytKey = if ($mAct -eq 'next') { 'shift+n' } elseif ($mAct -eq 'previous') { 'shift+p' } else { 'k' }
          $resFocus = With-HybridRestore $thwnd { [void](Send-KeyCombo $ytKey) }
          if (-not $resFocus.focused) {
            return @{ ok = $false; method = 'hybrid_background_shortcut'; app = $proc.ProcessName; error = "Windows blocked focus transfer to $($proc.ProcessName). Enable Brave Background Control (CDP) in Settings -> Monitor for 100% true-background video control." }
          }
          return @{ ok = $true; method = 'hybrid_background_shortcut'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Triggered YouTube $mAct ('$ytKey') in $($proc.ProcessName) and restored your active window"; restoredPreviousWindow = $resFocus.restored }
        }
      }
    }

    $vkCode = if ($mAct -eq 'next') { 0xB0 } elseif ($mAct -eq 'previous') { 0xB1 } else { 0xB3 }
    [BitterAppControlV6]::SendVkTap([uint16]$vkCode)
    return @{ ok = $true; method = 'background_media_vk'; app = $appQ; detail = "Sent background Windows media control ($mAct)"; restoredPreviousWindow = $false }
  }

  # 2b. VERIFIED CLOSE HANDLER
  if ($req.action -eq 'window' -and ($req.windowAction + "").ToLower() -eq 'close') {
    $qClose = ($req.app + "").Trim().ToLower()
    if (-not $qClose) {
      return @{ ok = $false; error = "app name is required to close an application." }
    }
    $allProcs = @(Get-Process -ErrorAction SilentlyContinue)
    $matched = @($allProcs | Where-Object { $_.ProcessName.ToLower() -eq $qClose })
    if ($matched.Count -eq 0) {
      $matched = @($allProcs | Where-Object {
        $_.ProcessName.ToLower().Contains($qClose) -or ($_.MainWindowTitle -and $_.MainWindowTitle.ToLower().Contains($qClose))
      })
    }
    if ($matched.Count -eq 0) {
      return @{ ok = $false; method = 'win32_verified_close'; error = "No running process found matching '$($req.app)'." }
    }
    $targetIds = @($matched | Select-Object -ExpandProperty Id)
    $primaryName = $matched[0].ProcessName
    foreach ($p in $matched) {
      if ($p.MainWindowHandle -ne 0) {
        try { [void]$p.CloseMainWindow() } catch {}
        try { [void][BitterAppControlV6]::PostMessage($p.MainWindowHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) } catch {}
      }
    }
    for ($i = 0; $i -lt 6; $i++) {
      Start-Sleep -Milliseconds 150
      $still = @(Get-Process -Id $targetIds -ErrorAction SilentlyContinue)
      if ($still.Count -eq 0) { break }
    }
    $remaining = @(Get-Process -Id $targetIds -ErrorAction SilentlyContinue)
    if ($remaining.Count -gt 0) {
      foreach ($rp in $remaining) {
        try { Stop-Process -Id $rp.Id -Force -ErrorAction SilentlyContinue } catch {}
      }
      Start-Sleep -Milliseconds 300
    }
    $afterCheck = @(Get-Process -Id $targetIds -ErrorAction SilentlyContinue)
    $closedOk = ($afterCheck.Count -eq 0)
    return @{
      ok = $closedOk
      method = 'win32_verified_close'
      app = $primaryName
      verifiedChanged = $closedOk
      detail = if ($closedOk) {
        "Verified closed $primaryName ($($targetIds.Count) process(es) terminated)"
      } else {
        "Attempted to close $primaryName, but $($afterCheck.Count) process(es) are still running (may require Administrator elevation)."
      }
      error = if ($closedOk) { $null } else { "$primaryName is still running after close attempt (likely elevated/protected)." }
    }
  }
`;
