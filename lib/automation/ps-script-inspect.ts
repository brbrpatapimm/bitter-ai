export const PS_SCRIPT_INSPECT = `
function Handle-Inspect($req) {
  $targetApp = ($req.app + "").Trim()
  $searchQ = ($req.search + "").Trim().ToLower()
  $cap = if ($req.maxElements) { [Math]::Min(80, [Math]::Max(10, [int]$req.maxElements)) } else { 45 }

  $proc = Find-TargetWindow $targetApp
  if (-not $proc) {
    return @{ ok = $false; method = 'win32_uia_worker'; elements = @(); error = "No visible window found matching '$targetApp'." }
  }
  $hwnd = $proc.MainWindowHandle
  $rect = New-Object BitterAppControlV6+RECT
  [void][BitterAppControlV6]::GetWindowRect($hwnd, [ref]$rect)
  $rw = [Math]::Max(1, $rect.Right - $rect.Left)
  $rh = [Math]::Max(1, $rect.Bottom - $rect.Top)

  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if (-not $root) {
    return @{ ok = $false; method = 'win32_uia_worker'; app = $proc.ProcessName; title = $proc.MainWindowTitle; elements = @(); error = "Could not attach Windows UI Automation to window." }
  }

  $allowedTypes = @(
    [System.Windows.Automation.ControlType]::Button,
    [System.Windows.Automation.ControlType]::Hyperlink,
    [System.Windows.Automation.ControlType]::TabItem,
    [System.Windows.Automation.ControlType]::MenuItem,
    [System.Windows.Automation.ControlType]::Edit,
    [System.Windows.Automation.ControlType]::CheckBox,
    [System.Windows.Automation.ControlType]::RadioButton,
    [System.Windows.Automation.ControlType]::ComboBox,
    [System.Windows.Automation.ControlType]::Slider,
    [System.Windows.Automation.ControlType]::ListItem
  )
  $conds = @($allowedTypes | ForEach-Object { New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $_) })
  $orCond = New-Object System.Windows.Automation.OrCondition($conds)

  $found = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $orCond)
  $items = New-Object System.Collections.Generic.List[object]
  $totalMatched = 0

  for ($i = 0; $i -lt $found.Count; $i++) {
    $el = $found.Item($i)
    if (-not $el) { continue }
    $name = ""
    try { $name = ($el.Current.Name + "").Trim() } catch {}
    if ($name.Length -eq 0) { continue }
    $ctype = ""
    try { $ctype = ($el.Current.ControlType.ProgrammaticName -replace '^ControlType\\.', '') } catch {}
    if ($searchQ.Length -gt 0 -and -not $name.ToLower().Contains($searchQ) -and -not $ctype.ToLower().Contains($searchQ)) {
      continue
    }
    $br = $el.Current.BoundingRectangle
    if ([double]::IsInfinity($br.Left) -or [double]::IsNaN($br.Left) -or $br.Width -le 1 -or $br.Height -le 1) {
      continue
    }
    $totalMatched++
    if ($items.Count -ge $cap) { continue }
    $cx = [int]($br.Left + ($br.Width / 2) - $rect.Left)
    $cy = [int]($br.Top + ($br.Height / 2) - $rect.Top)
    $xp = [Math]::Round(($cx / $rw) * 100, 1)
    $yp = [Math]::Round(($cy / $rh) * 100, 1)
    $canInvoke = $false
    $canToggle = $false
    $canSetValue = $false
    try {
      $pats = $el.GetSupportedPatterns()
      foreach ($p in $pats) {
        if ($p.Id -eq [System.Windows.Automation.InvokePattern]::Pattern.Id) { $canInvoke = $true }
        if ($p.Id -eq [System.Windows.Automation.TogglePattern]::Pattern.Id) { $canToggle = $true }
        if ($p.Id -eq [System.Windows.Automation.ValuePattern]::Pattern.Id) { $canSetValue = $true }
      }
    } catch {}
    $items.Add(@{
      name = if ($name.Length -gt 90) { $name.Substring(0, 90) } else { $name }
      controlType = $ctype
      x = $cx
      y = $cy
      xPct = $xp
      yPct = $yp
      canInvoke = $canInvoke
      canToggle = $canToggle
      canSetValue = $canSetValue
    })
  }

  return @{
    ok = $true
    method = 'win32_uia_worker'
    app = $proc.ProcessName
    title = $proc.MainWindowTitle
    windowRect = @{ left = $rect.Left; top = $rect.Top; width = $rw; height = $rh }
    totalMatched = $totalMatched
    elements = $items.ToArray()
  }
}
`;
