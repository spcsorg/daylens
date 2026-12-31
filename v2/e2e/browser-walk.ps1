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
function Note($value) { Add-Content -Encoding utf8 "$out\observations.txt" "$([DateTime]::UtcNow.ToString('o')) $value" }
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
function Elements($process) {
  $ids = @(Get-Process -Name $process -ErrorAction SilentlyContinue | ForEach-Object Id)
  foreach ($window in $root.FindAll([System.Windows.Automation.TreeScope]::Children, $all)) {
    try {
      if ($window.Current.ProcessId -notin $ids -or $window.Current.IsOffscreen) { continue }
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
function DownloadView {
  $items = @(Elements $Browser)
  $words = @($items.Name | Where-Object { $_ -match '^(Downloads|Keep|Discard|Delete|More options|More actions|Show more|Keep anyway|Open file|Cancel|Learn more|Remove|Download history|Show in folder)$' } | Select-Object -Unique)
  Note "Download controls: $($words -join ', ')"
  if (HardBlock $items) { throw 'Browser block: stopping here' }
  return $items
}
Note (Get-CimInstance Win32_OperatingSystem).Caption
$exe = if ($Browser -eq 'msedge') { "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe" } else { "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" }
Note "$Browser $((Get-Item $exe).VersionInfo.ProductVersion)"
$server = Start-Process node -ArgumentList "v2/e2e/serve-pilot.mjs $file" -PassThru -WindowStyle Hidden
try {
  Start-Process $exe 'about:blank'
  Start-Sleep 5
  Shot '01-first-open'
  $first = @(Elements $Browser)
  $welcome = 'Make Microsoft Edge your own|Customize your browser theme|Sign in to Chrome|Welcome to (Microsoft Edge|Chrome)|Set up your browser'
  if ($first.Name -match $welcome) {
    if (!(Choose $first '^(Skip|Skip for now|Continue without an account|Don.t sign in)$')) {
      $main = @(Get-Process $Browser | Where-Object { $_.MainWindowHandle -ne 0 -and $_.Path -eq $exe })
      if ($main.Count -eq 1) { [void]$main[0].CloseMainWindow() }
    }
    Start-Sleep 2
  }
  Start-Process $exe 'http://127.0.0.1:3259/'
  Start-Sleep 3
  Shot '02-before-download'
  $ready = @(Elements $Browser)
  if ($ready.Name -match $welcome) {
    if (!(Choose $ready '^(Skip|Skip for now|Continue without an account|Don.t sign in|Not now)$')) {
      throw 'First-run screen remains. No changes made.'
    }
    Shot '03-welcome-dismissed'
    $ready = @(Elements $Browser)
    if ($ready.Name -match $welcome) { throw 'First-run screen remains' }
  }
  if (!(Choose $ready '^Download for Windows$')) {
    if (!($ready.Name -match 'Practice download')) { throw 'Local download page not visible' }
    Start-Process $exe 'http://127.0.0.1:3259/setup'
  }
  Start-Sleep 5
  Shot '04-download'
  $items = @(DownloadView)
  $row = $items | Where-Object { $_.Name -like "*$name*" } | Sort-Object { $_.Rect.Width } | Select-Object -First 1
  if (!$row) {
    $url = if ($Browser -eq 'chrome') { 'chrome://downloads/' } else { 'edge://downloads/' }
    Start-Process $exe $url
    Start-Sleep 2
    Shot '05-downloads'
    $items = @(DownloadView)
    $row = $items | Where-Object { $_.Name -like "*$name*" } | Select-Object -First 1
  }
  if ($row) {
    Hover $row
    Shot '06-hover'
    $items = @(DownloadView)
    $near = @($items | Where-Object { $_.Rect.Bottom -gt ($row.Rect.Top-24) -and $_.Rect.Top -lt ($row.Rect.Bottom+40) })
    if (Choose $near '^(More actions|More options|More actions for Daylens-.+|More options for Daylens-.+|More)$') {
      Shot '07-menu'
      $items = @(DownloadView)
    }
    if (!(Test-Path $download) -and (Choose $items '^Keep$')) {
      Shot '08-keep'
      $items = @(DownloadView)
      if (Choose $items '^(Show more|More details)$') {
        Shot '09-details'
        $items = @(DownloadView)
      }
      if (($items.Name -like "*$name*") -and !(Test-Path $download) -and (Choose $items '^Keep anyway$')) { Shot '10-kept' }
    }
  }
  Start-Sleep 3
  Shot '11-result'
  $null = DownloadView
  if (!(Test-Path $download)) { throw 'No finished download. No direct installer fallback.' }
  if ((Get-FileHash $download).Hash -ne $expected) { throw 'Download mismatch' }
  $zone = Get-Content -LiteralPath $download -Stream Zone.Identifier -ErrorAction SilentlyContinue | Where-Object { $_ -match '^ZoneId=\d+$' }
  Note "Downloaded artifact SHA256 matches; $zone"
  (New-Object -ComObject Shell.Application).ShellExecute($download, '', '', 'open', 1)
  Start-Sleep 2
  Shot '12-open'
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
  Note 'One visible window from the installed application. No sign-in attempted.'
} finally {
  if (!$server.HasExited) { $server.Kill() }
}
