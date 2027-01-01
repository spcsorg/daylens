# Chrome on Windows 11: download the installer, get past the warning, reach Daylens. Every click is a real one.
. "$PSScriptRoot\hands.ps1"
$name = 'Daylens-Enterprise-pilot-2.0.0-beta.4-win-x64.exe'
$expected = '98D389C4523B0A0F74F53D4BEC91439D1012CAB2D12EFFC130C6E0E13245B1F5'
$file = (Get-Item "pilot\$name").FullName
$download = Join-Path "$env:USERPROFILE\Downloads" $name
$installed = Join-Path $env:LOCALAPPDATA 'Programs\daylens-enterprise\Daylens Enterprise.exe'
if ((Get-FileHash $file).Hash -ne $expected -or (Test-Path $download) -or (Test-Path $installed)) { throw 'Expected the approved artifact and a fresh image' }
NoteWindowsVersion
$exe = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
Note "Chrome $((Get-Item $exe).VersionInfo.ProductVersion)"
SettleDesktop
Shot 'desktop'
$server = Start-Process (Get-Command node.exe).Source -ArgumentList "`"$PSScriptRoot\serve-pilot.mjs`" `"$file`"" -PassThru -WindowStyle Hidden
# Windows draws its warning in a window with no title, so its words say which one it is.
function Warning {
  foreach ($p in @(Panes | Where-Object { $_.Process -eq 'smartscreen' -or $_.Class -in 'ApplicationFrameWindow', '#32770' })) {
    if ($p.Title -match 'Open File - Security Warning' -or (FindRead 'Windows protected your PC|Microsoft Defender SmartScreen|Unknown publisher' $p)) { return $p }
  }
}
function Daylens { Panes '^Daylens Enterprise$' | Where-Object { $_.Width -gt 300 } | Select-Object -First 1 }
try {
  Start-Process $exe '--force-renderer-accessibility http://127.0.0.1:3259/' -WindowStyle Maximized
  Start-Sleep 10
  Shot 'chrome-opens'
  for ($i = 0; $i -lt 8; $i++) {
    [void](CloseStart)
    if (Find '^Download for Windows$' (Panes 'chrome')) { break }
    if (!(Press '^(Don.t sign in|Stay signed out|Use Chrome without an account|No thanks|Not now|Skip|Got it|Start browsing)$' (Panes 'chrome'))) { Start-Sleep 2 }
    Shot 'chrome-welcome'
  }
  if (!(Press '^Download for Windows$' (Panes 'chrome'))) { NoteWindows; NoteWords; throw 'The download link is not on the screen' }
  for ($i = 0; $i -lt 40 -and !(Test-Path $download); $i++) { Start-Sleep 1 }
  Shot 'chrome-downloaded'
  NoteWindows
  if (!(Test-Path $download)) { NoteWords; throw 'Chrome did not finish the download' }
  if ((Get-FileHash $download).Hash -ne $expected) { throw 'Download mismatch' }
  Note "mark of the web: $((Get-Content -LiteralPath $download -Stream Zone.Identifier) -join ' | ')"
  [void](Press 'Daylens-Enterprise-pilot' (Panes 'chrome' | Sort-Object { $_.Width * $_.Height }))
  for ($i = 0; $i -lt 8 -and !(Warning) -and !(Daylens); $i++) { Start-Sleep 1 }
  if (!(Warning) -and !(Daylens)) {
    Shot 'after-first-click'
    Keys '^j'
    Start-Sleep 3
    Shot 'chrome-download-list'
    if (!(Press 'Daylens-Enterprise-pilot' (Panes 'chrome'))) { NoteWindows; NoteWords; throw 'The file is not in the download list' }
    for ($i = 0; $i -lt 30 -and !(Warning) -and !(Daylens); $i++) { Start-Sleep 1 }
  }
  NoteWindows
  Shot 'opened-from-chrome'
  $warning = Warning
  if ($warning) { Shot 'windows-warning' $warning; NoteControls $warning } else { Note 'No warning window known by its process or title' }
  NoteWords $warning
  if (!(Daylens)) {
    $where = if ($warning) { $warning } else { Panes }
    if (!(Press '\bMore info\b' $where)) { throw 'More info is not on the screen' }
    Shot 'more-info'
    $warning = Warning
    if ($warning) { Shot 'more-info-close' $warning; NoteControls $warning }
    NoteWords $warning
    $where = if ($warning) { $warning } else { Panes }
    if (!(Press '\bRun anyway\b' $where)) { throw 'Run anyway is not on the screen' }
    Shot 'after-run-anyway'
  }
  for ($i = 0; $i -lt 120 -and !(Daylens); $i++) { Start-Sleep 1; if ($i -in 2, 8, 20) { NoteWindows; Shot 'installing' } }
  if (!(Daylens)) { throw 'Daylens did not open' }
  Start-Sleep 6
  $app = Daylens
  Shot 'daylens-open'
  Shot 'daylens-window' $app
  NoteWindows
  NoteWords $app
  $running = Get-Process -Id $app.Pid
  if ($running.Path -ne $installed) { throw 'Another copy of Daylens opened' }
  Note "Daylens Enterprise $($running.MainModule.FileVersionInfo.ProductVersion) opened $($running.StartTime.ToUniversalTime().ToString('u'))"
} catch {
  Note "stopped: $($_.Exception.Message) (line $($_.InvocationInfo.ScriptLineNumber))"
  NoteWindows
  Shot 'stopped'
  throw
} finally {
  if (!$server.HasExited) { $server.Kill() }
  Publish
}
