# An older Daylens Enterprise on Windows 11, signed in and in use, becomes the newer one because the person pressed a button.
param([Parameter(Mandatory)][ValidateSet('prompt', 'tray', 'window')]$Route)
. "$PSScriptRoot\hands.ps1"
$folder = Join-Path $env:LOCALAPPDATA 'Programs\daylens-enterprise'
$exe = Join-Path $folder 'Daylens Enterprise.exe'
$older = (Get-ChildItem 'earlier\Daylens-Enterprise-local-*-win-x64.exe').FullName
$newer = (Get-ChildItem 'later\Daylens-Enterprise-local-*-win-x64.exe').FullName
function Version { (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' | Where-Object { $_.DisplayName -like 'Daylens Enterprise*' } | Select-Object -First 1).DisplayVersion }
function Fetches { @(Select-String -Path (Join-Path $env:RUNNER_TEMP 'bucket.log') -Pattern 'GET .*\.exe' -ErrorAction SilentlyContinue).Count }
NoteWindowsVersion
if (Test-Path $folder) { throw 'Expected a fresh Windows' }
SettleDesktop
try {
  Start-Process $older
  Note "opened $(Split-Path -Leaf $older)"
  if (!(Until { DaylensWindow } 150)) { throw 'The older Daylens did not open' }
  $first = Version
  Note "Daylens Enterprise $first is installed and open"
  Start-Sleep 5
  Look 'older-sign-in'
  # Later versions open on the browser sign-in and offer the code under it.
  [void](Until { [void](CloseStart); FindRead 'Work email|Use an email code' (DaylensWindow) } 40)
  if ($first -notmatch 'beta\.3$') { MustPress '^Use an email code instead$' }
  Fill '^Work email$' 'aline+clerk_test@hillgate.example.com'
  Look 'older-email'
  MustPress '^Continue$'
  if (!(Until { FindRead 'Check your email' (DaylensWindow) } 40)) { throw 'The code step did not open' }
  Fill '^6-digit code$' '424242'
  Start-Sleep 6
  Look 'older-signed-in'
  for ($i = 0; $i -lt 10; $i++) {
    if (FindRead 'Your folders' (DaylensWindow)) { MustPress '^Accounting$' }
    if (!(Press '^(Continue|Start Daylens|Later)$' (DaylensPanes))) { break }
    Start-Sleep 2
    Look 'older-welcome'
  }
  OpenSettings
  MustPress '^General$'
  Start-Sleep 1
  # Beta 3 keeps these in a list; later ones show all three.
  if ($first -match 'beta\.3$') { MustPress '^System$' }
  MustPress '^Dark$'
  Start-Sleep 1
  Look 'older-dark'
  Set-Content "$env:USERPROFILE\Documents\Lakeside Breweries March bookkeeping.txt" 'Invoices to enter'
  Start-Process notepad.exe "`"$env:USERPROFILE\Documents\Lakeside Breweries March bookkeeping.txt`""
  Start-Sleep 5
  CloseRunnerWindow
  for ($i = 0; $i -lt 6; $i++) { EnterText 'Invoice entered. '; Start-Sleep 15 }
  Shot 'work-in-notepad'
  OpenTray
  Shot 'older-tray-menu'
  MustPress '^Quit Daylens$'
  if (!(Until { !(Get-Process 'Daylens Enterprise' -ErrorAction SilentlyContinue) } 40)) { throw 'Daylens did not quit' }
  node "$PSScriptRoot\record-check.mjs" save | ForEach-Object { Note $_ }
  if ($LASTEXITCODE) { throw 'There is no record to compare' }

  $publisher = if (Test-Path 'beta5') { 'beta5/v2/app/package/publishEnterprise.ts' } else { 'v2/app/package/publishEnterprise.ts' }
  node $publisher $newer | ForEach-Object { Note $_ }
  if ($LASTEXITCODE) { throw 'The newer version was not published to the practice firm' }
  # Publishing reads the file back once itself, so only a later request is Daylens'.
  $before = Fetches
  OpenFromStart
  $opened = [DateTime]::UtcNow
  Start-Sleep 4
  Look 'older-reopened'
  $old = @(Get-Process 'Daylens Enterprise').Id
  # The person goes on working while it downloads. Notepad is in front when it finishes.
  Start-Process notepad.exe
  $served = { (Fetches) -gt $before }
  if (!(Until $served 90)) { throw 'Daylens did not ask for the newer version' }
  Note "Daylens fetched the newer version from the practice firm's bucket"
  # Beta 3 asks in a Windows box of its own, beta 4 inside its window.
  $box = if ($Route -eq 'window') { { $w = DaylensWindow; if ($w -and (FindControl '^Restart to update$' $w)) { $w } } }
    else { { DaylensPanes | Where-Object { $_.Class -eq '#32770' } | Select-Object -First 1 } }
  if (Until $box 45) { Note 'The question came up over another app' } else { Note 'With another app in front, nothing asks to update yet' }
  Shot 'while-working-elsewhere'
  if (!(& $box)) {
    $w = DaylensWindow
    [Hand]::Click($w.X + [int]($w.Width / 2), $w.Y + 12)
    Note 'clicked the top of the Daylens window'
  }
  $asked = Until $box 60
  if (!$asked) { NoteWindows; Shot 'no-question'; throw 'Nothing asked to update after the person came back to Daylens' }
  Shot 'update-question'
  Shot 'update-question-close' $asked
  NoteControls $asked
  NoteWords $asked
  if ($Route -ne 'tray') {
    if (!(Press '^Restart to Update$' $asked)) { throw 'Restart to Update cannot be pressed' }
  } else {
    if (!(Press '^Later$' $asked)) { throw 'Later cannot be pressed' }
    Start-Sleep 2
    if ((& $box) -or (Version) -ne $first) { throw 'Later did not leave Daylens as it was' }
    OpenTray
    Shot 'tray-restart-to-update'
    MustPress '^Restart to Update$'
  }
  $pressed = [DateTime]::UtcNow
  if (!(Until { !(Get-Process -Id $old -ErrorAction SilentlyContinue) } 60)) { throw 'The older Daylens is still running' }
  Note "The older Daylens closed after $([int]([DateTime]::UtcNow - $pressed).TotalSeconds) seconds"
  Shot 'updating'
  if (!(Until { DaylensWindow } 180)) { throw 'Daylens did not open again' }
  Note "Daylens opened again after $([int]([DateTime]::UtcNow - $pressed).TotalSeconds) seconds, by itself"
  Start-Sleep 12
  Note "in front after the update: $(Front)"
  NoteWindows
  Shot 'newer-open'
  Look 'newer-window'
  $windows = @(DaylensPanes | Where-Object { $_.Class -eq 'Chrome_WidgetWin_1' -and $_.Width -gt 500 }).Count
  Note "Installed version: $first before, $(Version) after; Daylens windows open: $windows"
  if ((Version) -eq $first -or $windows -ne 1) { throw 'Not one window of the newer version' }
  NoteWords (DaylensWindow)
  if (FindRead 'Sign in' (DaylensWindow)) { throw 'The person has to sign in again' }
  node "$PSScriptRoot\record-check.mjs" compare | ForEach-Object { Note $_ }
  if ($LASTEXITCODE) { throw 'The record is not as it was' }
  OpenSettings
  Look 'newer-settings'
  NoteWords (DaylensWindow)
  if (Press '^General$' (DaylensPanes)) { Start-Sleep 1; $top = DaylensWindow; $top.Height = 365; Shot 'newer-general' $top; NoteWords (DaylensWindow) }
  if (Press '^Account$' (DaylensPanes)) { Start-Sleep 1; Look 'newer-account'; NoteWords (DaylensWindow) }
  Note "Done: $Route"
} catch {
  Note "stopped: $($_.Exception.Message) (line $($_.InvocationInfo.ScriptLineNumber))"
  NoteWindows
  Shot 'stopped'
  throw
} finally { Publish }
