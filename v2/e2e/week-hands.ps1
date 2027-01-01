# One person, one Windows 11 computer, one real sign-in: from the firm's page to an approved week. Every click is a real one.
. "$PSScriptRoot\hands.ps1"
$seed = Get-Content 'week-record\days.json' | ConvertFrom-Json
$monday = $seed.monday
$download = Join-Path "$env:USERPROFILE\Downloads" 'Daylens-Enterprise-2.0.0-beta.4.exe'
$aline = 'aline+clerk_test@hillgate.example.com'
$eric = 'eric+clerk_test@hillgate.example.com'
$chrome = { Panes '^chrome$' | Where-Object { $_.Width -gt 250 } }
$edge = { Panes '^msedge$' | Where-Object { $_.Width -gt 500 -and $_.Title -notmatch 'InPrivate' } }
$reviewer = { Panes '^msedge$' | Where-Object { $_.Width -gt 500 -and $_.Title -match 'InPrivate' } }
function SignInOnSite($who, $panes) {
  Fill '^Work email$' $who $panes
  MustPress '^Continue$' 30 $panes
  if (!(Until { FindRead 'Check your email' (& $panes | Select-Object -First 1) } 60)) { LooksLike 'no-code-step' $panes; throw 'The site did not ask for the code' }
  Fill '^6-digit code$' '424242' $panes
  Start-Sleep 6
}
# Waits for the firm's answer to show by itself, then leaves the page and comes back as a person would.
function Arrives($pattern, $label) {
  $from = Get-Date
  if (Until { FindRead $pattern (DaylensWindow) } 90) { Note "$label showed by itself after $([int]((Get-Date) - $from).TotalSeconds) seconds"; return $true }
  Look "$label-not-by-itself"
  Note "$label did not show by itself in 90 seconds; opening Today and then My timesheet"
  MustPress '^Today$'
  Start-Sleep 3
  MustPress '^My timesheet'
  return [bool](Until { FindRead $pattern (DaylensWindow) } 60)
}
function Skip($panes) {
  for ($i = 0; $i -lt 12; $i++) {
    [void](CloseStart)
    # Edge's own first pages also say Continue, as the firm's sign-in does, so only before that shows.
    $first = & $panes | Select-Object -First 1
    if ($first.Process -eq 'msedge' -and !(FindRead 'Work email|Check your email|Continue to Daylens' $first)) {
      Shot 'edge-first-page'
      if (Press '^(Skip|Confirm and (continue|start browsing)|Continue without [\w ]+|Start without your data|Not now|No thanks|Maybe later|Finish|Start browsing)$' (& $panes)) { Start-Sleep 3; continue }
      if (Press '^Continue$' @($first)) { Start-Sleep 3; continue }
    }
    if (!(Press '^(Don.t sign in|Stay signed out|Skip|Skip for now|Not now|No thanks|Maybe later|Continue without (an account|signing in|this data)|Start without your data|Confirm and (continue|start browsing)|Start browsing|Got it)$' (& $panes))) { break }
    Start-Sleep 2
  }
}
Set-TimeZone -Id 'South Africa Standard Time'
NoteWindowsVersion
SettleDesktop
try {
  Start-Process "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" '--force-renderer-accessibility http://localhost:3000/start' -WindowStyle Maximized
  Start-Sleep 12
  Skip $chrome
  LooksLike 'start-sign-in' $chrome
  SignInOnSite $aline $chrome
  if (!(Until { FindRead 'Download for Windows' (& $chrome | Select-Object -Last 1) } 40)) { LooksLike 'no-start' $chrome; throw 'The start page did not open' }
  LooksLike 'start' $chrome
  MustPress '^Download for Windows$' 30 $chrome
  if (!(Until { Test-Path $download } 90)) { LooksLike 'no-download' $chrome; throw 'Chrome did not finish the download' }
  Start-Sleep 2
  LooksLike 'downloaded' $chrome
  if (!(Press 'Daylens-Enterprise' (& $chrome | Sort-Object { $_.Width * $_.Height }))) { throw 'The file is not in the download list' }
  $warning = Until { Warning } 40
  if (!$warning) { Shot 'no-warning'; NoteWindows; throw 'Windows did not ask about the file' }
  Shot 'warning'
  MustPress '^More info$' 20 { Warning }
  Shot 'more-info'
  MustPress '^Run anyway$' 20 { Warning }
  if (!(Until { DaylensWindow } 180)) { Shot 'no-daylens'; throw 'Daylens did not open' }
  Start-Sleep 6
  LooksLike 'daylens-sign-in' { DaylensWindow }

  MustPress '^Sign in with your browser$'
  if (!(Until { & $edge } 40)) { Note 'Edge did not open; the browser may be Chrome' }
  Start-Sleep 8
  Shot 'browser-opened'
  $browser = if (& $edge) { $edge } else { $chrome }
  Skip $browser
  LooksLike 'browser-sign-in' $browser
  if (!(Find '^Continue to Daylens$' (& $browser))) { SignInOnSite $aline $browser }
  MustPress '^Continue to Daylens$' 40 $browser
  Start-Sleep 5
  Shot 'browser-return'
  SwitchTo { DaylensWindow }
  if (!(Until { FindRead 'Your folders' (DaylensWindow) } 40)) { LooksLike 'no-folders' { DaylensWindow }; throw 'Daylens is not signed in' }
  LooksLike 'folders' { DaylensWindow }
  MustPress '^Accounting$'
  MustPress '^Lakeside Breweries$'
  Look 'folders-chosen'
  MustPress '^Continue$'
  Start-Sleep 3
  LooksLike 'welcome' { DaylensWindow }
  MustPress '^Start Daylens$'
  Start-Sleep 8
  LooksLike 'first-day' { DaylensWindow }

  OpenTray
  Shot 'tray-menu'
  MustPress '^Quit Daylens$'
  if (!(Until { !(Get-Process 'Daylens Enterprise' -ErrorAction SilentlyContinue) } 40)) { throw 'Daylens did not quit' }
  $member = @(Get-ChildItem "$env:APPDATA\Daylens V2 Shell Enterprise\members" -Directory)
  if ($member.Count -ne 1) { throw 'Expected one person on this computer' }
  Remove-Item (Join-Path $member[0].FullName 'daylens-v2.sqlite*')
  Copy-Item 'week-record\daylens-v2.sqlite*' $member[0].FullName
  Note "put in $(@($seed.days).Count) earlier days of invented work: $($seed.days -join ', ') (test setup, not recorded live)"
  OpenFromStart
  Start-Sleep 25
  LooksLike 'today' { DaylensWindow }
  MustPress '^My timesheet'
  Start-Sleep 20
  LooksLike 'week-filled' { DaylensWindow }
  Fill '^What you did, entry 1' 'Matched the invoices to the ledger.'
  Look 'week-edited'
  MustPress '^Send for approval$'
  if (!(Until { FindRead 'Waiting for approval' (DaylensWindow) } 40)) { LooksLike 'not-sent' { DaylensWindow }; throw 'The week was not sent' }
  LooksLike 'week-sent' { DaylensWindow }

  $msedge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
  Start-Process $msedge "--force-renderer-accessibility --inprivate http://localhost:3000/sign-in" -WindowStyle Maximized
  Start-Sleep 8
  SwitchTo $reviewer
  Skip $reviewer
  SignInOnSite $eric $reviewer
  LooksLike 'reviewer-in' $reviewer
  Start-Process $msedge "--inprivate http://localhost:3000/timesheets?date=$monday"
  Start-Sleep 12
  LooksLike 'reviewer-queue' $reviewer
  if (!(Find '^Send back$' (& $reviewer))) { MustPress 'Aline Hill' 30 $reviewer; Start-Sleep 4 }
  LooksLike 'reviewer-week' $reviewer
  MustPress '^Send back$' 30 $reviewer
  Start-Sleep 2
  LooksLike 'reviewer-reason' $reviewer
  Fill '^What should change' 'Please say which invoices.' $reviewer
  Shot 'reviewer-reason-written' (& $reviewer | Select-Object -First 1)
  $buttons = @(Controls (& $reviewer | Select-Object -First 1) | Where-Object { $_.Name -eq 'Send back' -and $_.Type -eq 'Button' })
  if (!$buttons.Count) { throw 'No Send back in the box' }
  $r = ($buttons | Sort-Object { $_.Rect.Y } | Select-Object -Last 1).Rect
  [Hand]::Click([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
  Note 'clicked Send back in the box'
  Start-Sleep 5
  LooksLike 'reviewer-sent-back' $reviewer

  SwitchTo { DaylensWindow }
  if (!(Arrives 'which invoices' 'sent-back')) { LooksLike 'note-not-shown' { DaylensWindow }; throw 'The note did not reach Daylens' }
  LooksLike 'week-returned' { DaylensWindow }
  Fill '^What you did, entry 1' 'Matched the March invoices to the ledger.'
  MustPress '^Send again$'
  if (!(Until { FindRead 'Waiting for approval' (DaylensWindow) } 40)) { LooksLike 'not-sent-again' { DaylensWindow }; throw 'The week was not sent again' }
  Look 'week-sent-again'

  SwitchTo $reviewer
  Keys '{F5}'
  Start-Sleep 8
  if (!(Find '^Approve week$' (& $reviewer))) { MustPress 'Aline Hill' 30 $reviewer; Start-Sleep 4 }
  LooksLike 'reviewer-again' $reviewer
  MustPress '^Approve week$' 30 $reviewer
  Start-Sleep 5
  LooksLike 'reviewer-approved' $reviewer
  SwitchTo { DaylensWindow }
  if (!(Arrives '^Approved' 'approved')) { LooksLike 'not-approved' { DaylensWindow }; throw 'Daylens does not say Approved' }
  LooksLike 'week-approved' { DaylensWindow }
  $dump = & pgsql\bin\pg_dump.exe -h 127.0.0.1 -p 55437 -U fixture --data-only practice
  Note "Private note title on the firm's server: $(if ($dump -match 'Piano booking') { 'FOUND' } else { 'not there' }); file name on the firm's server: $(if ($dump -match 'Amber envelope') { 'FOUND' } else { 'not there' })"
  Note 'Done: one person, from the firm page to an approved week'
} catch {
  Note "stopped: $($_.Exception.Message) (line $($_.InvocationInfo.ScriptLineNumber))"
  NoteWindows
  Shot 'stopped'
  throw
} finally { Publish }
