param([Parameter(Mandatory)][ValidateSet('msedge','chrome')]$Browser)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Hosted runner only' }
$name = 'Daylens-Enterprise-pilot-2.0.0-beta.4-win-x64.exe'
$expected = '98D389C4523B0A0F74F53D4BEC91439D1012CAB2D12EFFC130C6E0E13245B1F5'
$file = (Get-Item "pilot\$name").FullName
$download = Join-Path "$env:USERPROFILE\Downloads" $name
$installed = Join-Path $env:LOCALAPPDATA 'Programs\daylens-enterprise\Daylens Enterprise.exe'
if ((Get-FileHash $file).Hash -ne $expected -or (Test-Path $download) -or (Test-Path $installed)) { throw 'Expected the approved artifact and a fresh image' }
$out = (New-Item -ItemType Directory hosted).FullName
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$all = [System.Windows.Automation.Condition]::TrueCondition
$oldBrowser = @()
function Note($value) {
  $line = "$([DateTime]::UtcNow.ToString('o')) $value"
  Write-Host $line
  Add-Content -Encoding utf8 "$out\observations.txt" $line
}
function Shot($label) {
  Start-Sleep -Milliseconds 550
  $s = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bitmap = New-Object System.Drawing.Bitmap($s.Width, $s.Height)
  $g = [System.Drawing.Graphics]::FromImage($bitmap)
  try {
    $g.CopyFromScreen($s.Location, [System.Drawing.Point]::Empty, $s.Size)
    $bitmap.Save("$out\$label.png", [System.Drawing.Imaging.ImageFormat]::Png)
  } finally { $g.Dispose(); $bitmap.Dispose() }
  Note $label
}
function Elements($process, $onlyWindow = $null) {
  $ids = @(Get-Process -Name $process -ErrorAction SilentlyContinue | ForEach-Object Id)
  foreach ($window in $root.FindAll([System.Windows.Automation.TreeScope]::Children, $all)) {
    try {
      if ($onlyWindow -and $window.Current.NativeWindowHandle -ne $onlyWindow.Current.NativeWindowHandle) { continue }
      if ($window.Current.ProcessId -notin $ids -or $window.Current.ProcessId -in $oldBrowser -or $window.Current.IsOffscreen) { continue }
      foreach ($node in $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $all)) {
        $item = $node.Current
        if ($item.Name -and !$item.IsOffscreen -and $item.BoundingRectangle.Width -gt 0) {
          [PSCustomObject]@{ Name=$item.Name; Rect=$item.BoundingRectangle; Node=$node; Type=$item.ControlType.ProgrammaticName }
        }
      }
    } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
  }
}
function Hover($item) {
  $r = $item.Rect
  [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point([int]($r.X + $r.Width/2),[int]($r.Y + $r.Height/2))
}
function Choose($items,$pattern) {
  $matchesFound = @($items | Where-Object { $_.Name -match $pattern -and $_.Type -match '\.(Button|MenuItem|Hyperlink|SplitButton)$' })
  if ($matchesFound.Count -ne 1) { return $false }
  $item = $matchesFound[0]
  if (!$item.Node.Current.IsEnabled) { return $false }
  $invoke = $null
  Hover $item
  if ($item.Node.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
    $invoke.Invoke()
  } elseif ($item.Node.Current.IsKeyboardFocusable) {
    $item.Node.SetFocus()
    if (!$item.Node.Current.HasKeyboardFocus) { return $false }
    [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
  } else { return $false }
  Note "Selected $($item.Name)"
  Start-Sleep -Milliseconds 700
  return $true
}
function HardBlock($items) {
  return [bool]($items.Name -match 'virus detected|malicious|blocked by|unsafe download|harmful|dangerous download|cannot be run|can.t run on your pc')
}
function WaitForLaunch([switch]$AfterRun) {
  $until = [DateTime]::UtcNow.AddSeconds(30)
  do {
    if ($opening.State -in 'Failed','Stopped') { throw 'The Windows shell could not open the file' }
    $windows = @($root.FindAll([System.Windows.Automation.TreeScope]::Children, $all) | Where-Object { !$_.Current.IsOffscreen })
    $warnings = @($windows | Where-Object { $_.Current.Name -eq 'Open File - Security Warning' })
    if ($warnings.Count -gt 1) { throw 'Ambiguous Windows file warning' }
    if (!$AfterRun -and $warnings.Count -eq 1) { return $warnings[0] }
    if ($windows.Current.Name -match 'Windows protected your PC|SmartScreen|Daylens Enterprise') { return }
    if (Get-Process 'Daylens Enterprise' -ErrorAction SilentlyContinue) { return }
    if ((Elements 'smartscreen').Name -match 'Windows protected your PC') { return }
    Start-Sleep -Milliseconds 500
  } while ([DateTime]::UtcNow -lt $until)
  Shot '12-no-launch'
  throw 'No recognized Windows prompt or Daylens window within 30 seconds'
}
function DownloadView {
  $items = @(Elements $Browser)
  $words = @($items.Name | Where-Object { $_ -match '^(Downloads|Keep|Discard|Delete|More options|More actions|Show more|Keep anyway|Open file|Cancel|Learn more|Remove|Download history|Show in folder)$' } | Select-Object -Unique)
  Note "Download controls: $($words -join ', ')"
  if (HardBlock $items) { throw 'Browser block: stopping here' }
  return $items
}
function ExpandOptions($items) {
  if ($Browser -ne 'msedge' -or (Test-Path $download) -or !($items.Name -like "*$name*") -or
      !($items.Name -match 'Make sure you trust') -or !($items.Name -match 'isn.t commonly downloaded') -or
      (HardBlock $items) -or (Get-FileHash $file).Hash -ne $expected) { return $false }
  $delete = @($items | Where-Object { $_.Name -eq 'Delete' -and $_.Type -match '\.(Button|SplitButton)$' })
  if ($delete.Count -ne 1) { return $false }
  $box = $delete[0].Rect
  $expand = $null
  if ($delete[0].Node.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$expand)) {
    $expand.Expand()
    Note 'Expanded the split menu'
    return $true
  }
  $arrows = @($items | Where-Object {
    $_.Type -match '\.(Button|SplitButton)$' -and $_.Rect.Left -gt $box.Left -and
      $_.Rect.Left -le $box.Right+12 -and [Math]::Abs(($_.Rect.Top + $_.Rect.Height/2) - ($box.Top + $box.Height/2)) -le 8
  })
  Note "Adjacent menu controls: $($arrows.Count)"
  return (Choose $arrows '^(More|More actions|More options|Show options|Show more options|Show more actions|Other actions|Open menu|Show menu|More choices|Additional options|Additional actions)$')
}
Note (Get-CimInstance Win32_OperatingSystem).Caption
$exe = if ($Browser -eq 'msedge') { "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe" } else { "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" }
Note "$Browser $((Get-Item $exe).VersionInfo.ProductVersion)"
$entry = Join-Path $PSScriptRoot 'serve-pilot.mjs'
$server = Start-Process (Get-Command node.exe).Source -WorkingDirectory $env:GITHUB_WORKSPACE -ArgumentList "`"$entry`" `"$file`"" -PassThru -WindowStyle Hidden
try {
  $site = 'http://127.0.0.1:3259/'
  $available = $false
  for ($i = 0; $i -lt 10; $i++) {
    if ($server.HasExited) { throw 'Local fixture exited' }
    try {
      $available = (Invoke-WebRequest -UseBasicParsing -Uri $site -TimeoutSec 3).Content -match 'Practice download'
      if ($available) { break }
    } catch { Start-Sleep 1 }
  }
  if (!$available) { throw 'Local fixture unavailable' }
  Note 'Local fixture ready'
  $profileArg = ''
  Start-Process $exe "--force-renderer-accessibility $site" -WindowStyle Maximized
  Start-Sleep 7
  Shot '01-first-open'
  $ready = @(Elements $Browser)
  $welcome = 'Make Microsoft Edge your own|Customize your browser theme|Welcome to (Microsoft Edge|Chrome)|Set up your browser'
  for ($step = 1; $step -le 6; $step++) {
    if ($ready.Name -match 'Customize your browser theme') {
      if (!(Choose $ready '^Continue$')) { break }
    } elseif (!(Choose $ready '^(Skip|Skip for now|Continue without an account|Don.t sign in|Not now|No thanks)$')) {
      break
    }
    Start-Sleep 1
    Shot "02-welcome-$step"
    $ready = @(Elements $Browser)
  }
  if (($ready.Name -match $welcome) -or !($ready.Name -match '^Download for Windows$')) {
    $oldBrowser = @(Get-Process $Browser -ErrorAction SilentlyContinue | ForEach-Object Id)
    $main = @(Get-Process $Browser | Where-Object { $_.MainWindowHandle -ne 0 -and $_.Path -eq $exe })
    if ($main.Count -eq 1) { [void]$main[0].CloseMainWindow() }
    Note 'Welcome or link unavailable. Separate temporary browser profile with --no-first-run.'
    $profile = Join-Path $env:RUNNER_TEMP 'practice-profile'
    $profileArg = "--user-data-dir=`"$profile`" "
    Start-Process $exe "--force-renderer-accessibility --no-first-run $profileArg$site" -WindowStyle Maximized
    Start-Sleep 6
    $ready = @(Elements $Browser)
  }
  Shot '03-before-download'
  if (($ready.Name -match $welcome) -and !($ready.Name -match '^Download for Windows$')) { throw 'First-run screen remains' }
  if ($server.HasExited) { throw 'Local fixture stopped' }
  if (!(Choose $ready '^Download for Windows$')) {
    if (!($ready.Name -match 'Practice download')) { throw 'Local download page not visible' }
    Note 'Browser link not accessible. Opening the fixture download URL in the same browser.'
    Start-Process $exe "${profileArg}http://127.0.0.1:3259/setup"
  }
  Start-Sleep 5
  Shot '04-download'
  $items = @(DownloadView)
  $row = $items | Where-Object { $_.Name -like "*$name*" } | Sort-Object { $_.Rect.Width } | Select-Object -First 1
  if (!$row) {
    $url = if ($Browser -eq 'chrome') { 'chrome://downloads/' } else { 'edge://downloads/' }
    Start-Process $exe "$profileArg$url"
    Start-Sleep 2
    Shot '05-downloads'
    $items = @(DownloadView)
    $row = $items | Where-Object { $_.Name -like "*$name*" } | Select-Object -First 1
  }
  if ($row) {
    Hover $row
    Shot '06-hover'
    $items = @(DownloadView)
    $delete = @($items | Where-Object { $_.Name -eq 'Delete' -and $_.Type -eq 'ControlType.Button' })
    $actions = @($items | Where-Object {
      $y = $_.Rect.Top + $_.Rect.Height/2
      $_.Name -eq 'More actions' -and $_.Type -eq 'ControlType.Button' -and
        (($y -ge $row.Rect.Top -and $y -le $row.Rect.Bottom) -or
         ($delete.Count -eq 1 -and [Math]::Abs($y - ($delete[0].Rect.Top + $delete[0].Rect.Height/2)) -le 20))
    })
    Note "Row buttons: $($delete.Count) Delete, $($actions.Count) More actions"
    if ($Browser -eq 'msedge' -and !(Test-Path $download) -and (Choose $actions '^More actions$')) {
      Shot '07-menu'
      $items = @(DownloadView)
    }
    if (!(Test-Path $download) -and (Choose $items '^Keep$')) {
      Shot '08-keep'
      $items = @(DownloadView)
      if (ExpandOptions $items) {
        Start-Sleep -Milliseconds 500
        Shot '09-details'
        $items = @(DownloadView)
        if (($items.Name -like "*$name*") -and !(Test-Path $download) -and (Get-FileHash $file).Hash -eq $expected -and (Choose $items '^Keep anyway$')) { Shot '10-kept' }
      }
    }
  }
  Start-Sleep 3
  Shot '11-result'
  $null = DownloadView
  if (!(Test-Path $download)) { throw 'No finished download. No direct installer fallback.' }
  if ((Get-FileHash $download).Hash -ne $expected) { throw 'Download mismatch' }
  $zone = Get-Content -LiteralPath $download -Stream Zone.Identifier -ErrorAction SilentlyContinue | Where-Object { $_ -match '^ZoneId=\d+$' }
  Note "Downloaded artifact SHA256 matches; $zone"
  if ((Test-Path $installed) -or (Get-Process 'Daylens Enterprise' -ErrorAction SilentlyContinue)) { throw 'Daylens already present' }
  $opening = Start-Job -ArgumentList $download,$expected -ScriptBlock {
    param($download, $expected)
    $ErrorActionPreference = 'Stop'
    if ((Get-FileHash $download).Hash -ne $expected) { throw 'Download mismatch' }
    (New-Object -ComObject Shell.Application).ShellExecute($download, '', '', 'open', 1)
  }
  $fileWarning = WaitForLaunch
  Shot '12-open'
  if ($fileWarning) {
    $owner = (Get-Process -Id $fileWarning.Current.ProcessId).ProcessName
    $warning = @(Elements $owner $fileWarning)
    if ((HardBlock $warning) -or !($warning.Name -like "*$name*") -or (Get-FileHash $download).Hash -ne $expected) { throw 'No matching Windows file warning' }
    if (!(Choose $warning '^&?Run$')) { throw 'Windows did not offer Run' }
    [void](WaitForLaunch -AfterRun)
    Shot '12-after-run'
  }
  $prompt = @(Elements 'smartscreen')
  if ($prompt.Name -match 'Windows protected your PC') {
    if ((HardBlock $prompt) -or !(Choose $prompt '^More info$')) { throw 'Stopped at Windows protection' }
    Shot '13-windows-info'
    $prompt = @(Elements 'smartscreen')
    if ((HardBlock $prompt) -or !($prompt.Name -like "*$name*") -or (Get-FileHash $download).Hash -ne $expected) { throw 'No matching Windows prompt' }
    if (!(Choose $prompt '^Run anyway$')) { throw 'Windows did not offer a normal launch option' }
    Shot '14-setup'
  }
  Start-Sleep 6
  Shot '15-install'
  Start-Sleep 22
  Shot '16-launch'
  $opened = @(Get-Process 'Daylens Enterprise' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $installed -and $_.MainWindowHandle -ne 0 })
  if ($opened.Count -ne 1) { throw 'No visible Daylens window' }
  Note "Daylens start UTC $($opened[0].StartTime.ToUniversalTime().ToString('o'))"
  $receipt = Join-Path $env:APPDATA 'Daylens V2 Shell Enterprise\installed'
  if (Test-Path $receipt) { Note "Receipt UTC $((Get-Item $receipt).LastWriteTimeUtc.ToString('o'))" }
  Note 'One visible window from the installed application. No sign-in attempted.'
} finally {
  if (!$server.HasExited) { $server.Kill() }
}
