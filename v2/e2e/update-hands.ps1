# An older Daylens Enterprise on Windows 11, signed in and in use, becomes the newer one because the person pressed a button.
param([Parameter(Mandatory)][ValidateSet('prompt', 'tray', 'window')]$Route)
. "$PSScriptRoot\hands.ps1"
$folder = Join-Path $env:LOCALAPPDATA 'Programs\daylens-enterprise'
$exe = Join-Path $folder 'Daylens Enterprise.exe'
$older = (Get-ChildItem 'earlier\Daylens-Enterprise-local-*-win-x64.exe').FullName
$newer = (Get-ChildItem 'later\Daylens-Enterprise-local-*-win-x64.exe').FullName
function Version { (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' | Where-Object { $_.DisplayName -like 'Daylens Enterprise*' } | Select-Object -First 1).DisplayVersion }
$days = if (Test-Path 'week-record\days.json') { @((Get-Content 'week-record\days.json' | ConvertFrom-Json).days) }
$missed = [System.Collections.ArrayList]::new()
# One thing that isn't there doesn't hide the rest.
function Check($what, $do) {
  try { & $do; Note "SEEN: $what" } catch { [void]$missed.Add($what); Note "NOT SEEN: ${what}: $($_.Exception.Message) (line $($_.InvocationInfo.ScriptLineNumber))"; Shot 'not-seen' }
}
# What the practice firm's own database has of today.
function FirmHas {
  $sql = @'
select count(*) || ' stretches, ' || coalesce(round(sum(extract(epoch from "end" - "start")))::int, 0) || ' seconds of today; week ' || coalesce((select string_agg(status::text, ', ') from timesheets), 'not saved')
from blocks where not deleted and client_id is not null and ("start" at time zone 'Africa/Kigali')::date = (now() at time zone 'Africa/Kigali')::date
'@
  Note "the firm has $($sql | & pgsql\bin\psql.exe -h 127.0.0.1 -p 55437 -U fixture -d practice -At)"
}
function Ask($sql) { @($sql | & pgsql\bin\psql.exe -h 127.0.0.1 -p 55437 -U fixture -d practice -At) }
# Each day as the firm has it: what was recorded, what the sent sheet says.
function Compared {
  $rows = Ask @'
select d.date, coalesce(r.seconds, 0)::int, coalesce(l.hours, 0), coalesce(l.entries, 'nothing')
from (select date from daily_rollups union select date from timesheet_lines) d
left join (select date, sum(seconds) as seconds from daily_rollups group by date) r on r.date = d.date
left join (select l.date, sum(l.hours) as hours, string_agg(c.name || ' / ' || p.name || ' ' || l.hours || 'h', ', ' order by c.name) as entries
  from timesheet_lines l join projects p on p.id = l.project_id join clients c on c.id = p.client_id group by l.date) l on l.date = d.date
order by d.date
'@
  foreach ($row in $rows) {
    $x = $row.Split('|')
    Note "$($x[0]): recorded $([Math]::Round([int]$x[1] / 3600, 2))h ($($x[1]) s), sent $($x[2])h: $($x[3])"
    [PSCustomObject]@{ Date = $x[0]; Recorded = [int]$x[1] / 3600; Sent = [double]::Parse($x[2], [Globalization.CultureInfo]::InvariantCulture); Entries = $x[3] }
  }
}
function SheetStatus { (Ask "select coalesce(string_agg(status::text, ', '), 'not saved') from timesheets") -join '' }
function TodaySeconds { [int]((Ask "select coalesce(round(sum(seconds)), 0)::int from daily_rollups where date = (now() at time zone 'Africa/Kigali')::date") -join '') }
# Scrolls to something in the sheet, clear of the heading and the foot, as a person would.
function Reach($pattern) {
  Turn 40
  for ($i = 0; $i -lt 40; $i++) {
    $c = FindControl $pattern (DaylensWindow)
    if ($c -and $c.Y -gt 135 -and $c.Y -lt 640) { return $c }
    Turn -1
  }
  throw "The sheet has no $pattern"
}
function Hours($entry) {
  $name = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, "Hours for $entry")
  $field = [System.Windows.Automation.AutomationElement]::FromHandle((DaylensWindow).Handle).FindFirst([System.Windows.Automation.TreeScope]::Descendants, $name)
  if (!$field) { return $null }
  $pattern = $null
  if ($field.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern) -and $pattern.Current.Value) { return [string]$pattern.Current.Value }
  if ($field.TryGetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern, [ref]$pattern)) { return [string]$pattern.Current.Value }
  return 'unreadable'
}
# What Daylens says at the bottom of the window after a press, in its own words.
function Told($pattern, $seconds = 8) {
  $said = Until { Controls (DaylensWindow) | Where-Object { $_.Type -eq 'Text' -and $_.Name -match $pattern } | Select-Object -First 1 } $seconds
  if (!$said) { throw "No message says $pattern" }
  Note "Daylens says: $($said.Name)"
}
function Wide($pattern, $least, $not = @()) {
  Controls (DaylensWindow) | Where-Object { $_.Type -eq 'Button' -and $_.Name -match $pattern -and $_.Name -notmatch '^(More|Keep|Undo)' -and $_.Rect.Width -gt $least -and "$($_.Rect)" -notin $not } | Select-Object -First 1
}
function Work($name, $times) {
  $doc = { Panes '^Notepad$' | Where-Object { $_.Title -match $name } }
  if (!(& $doc)) {
    Set-Content "$env:USERPROFILE\Documents\$name.txt" 'To enter'
    Start-Process notepad.exe "`"$env:USERPROFILE\Documents\$name.txt`""
    Start-Sleep 5
  }
  CloseRunnerWindow
  for ($i = 0; $i -lt $times; $i++) {
    if ((Front) -notmatch $name) { SwitchTo $doc }
    EnterText 'Invoice entered. '
    Start-Sleep 15
  }
}
function Turn($turns) {
  $w = DaylensWindow
  [Hand]::Move($w.X + [int]($w.Width * 0.6), $w.Y + [int]($w.Height / 2))
  [Hand]::Wheel($turns)
  Start-Sleep 1
}
function DayBefore($label) {
  MustPress '^Previous day$'
  Start-Sleep 3
  LooksLike $label { DaylensWindow }
  if (!(FindRead 'Lakeside|Orchard' (DaylensWindow))) { throw 'The day before is empty' }
  MustPress '^Next day$'
  Start-Sleep 2
}
function Fetches { @(Select-String -Path (Join-Path $env:RUNNER_TEMP 'bucket.log') -Pattern 'GET .*\.exe' -ErrorAction SilentlyContinue).Count }
if ($days) {
  Set-TimeZone -Id 'South Africa Standard Time'
  Note "given an old Odoo name, S09999 - Old Books (test setup): $((Ask "update projects set odoo_name = 'S09999 - Old Books' where name = 'Monthly bookkeeping' returning name") -join ', ')"
}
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
  if ($days) {
    OpenTray
    MustPress '^Quit Daylens$'
    if (!(Until { !(Get-Process 'Daylens Enterprise' -ErrorAction SilentlyContinue) } 40)) { throw 'Daylens did not quit' }
    $member = @(Get-ChildItem "$env:APPDATA\Daylens V2 Shell Enterprise\members" -Directory)
    if ($member.Count -ne 1) { throw 'Expected one person on this computer' }
    Remove-Item (Join-Path $member[0].FullName 'daylens-v2.sqlite*')
    Copy-Item 'week-record\daylens-v2.sqlite*' $member[0].FullName
    Note "put in $($days.Count) earlier days of invented work: $($days -join ', ') (test setup, not recorded live)"
    OpenFromStart
    Start-Sleep 25
    DayBefore 'older-day-before'
  }
  Work 'Orchard Hotels payroll' 6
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
  if ($days) {
    Check "what's new has its four lines" {
      $shown = @(Controls $asked | Where-Object { $_.Type -in 'Text', 'ListItem' } | ForEach-Object { $_.Name })
      foreach ($line in (Get-Content 'beta5\v2\app\whatsNew.json' -Raw -Encoding utf8 | ConvertFrom-Json).'2.0.0-beta.5') { if ($line -notin $shown) { throw "missing: $line" }; Note "  new: $line" }
    }
  }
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
  if ($days) {
    Check 'Account says the firm sees work from the next day' {
      foreach ($part in @('account-firm-sees', 'for a client, from the next day'), @('account-who-sees', 'the next day, or sooner if you send it')) {
        $words = $part[1] -replace '[ ,]+', '\W+'
        $there = Until { if (((ReadScreen (DaylensWindow) | ForEach-Object { $_.Text }) -join ' ') -match $words) { $true } else { Turn -2 } } 40
        LooksLike $part[0] { DaylensWindow }
        if (!$there) { throw "Account does not say: $($part[1])" }
        Note "Account says: $($part[1])"
      }
    }
    Turn 40
  }
  if ($days) {
    MustPress '^Today$'
    Start-Sleep 2
    Check 'the earlier days are still there' { DayBefore 'newer-day-before' }
    FirmHas
    Work 'Lakeside Breweries monthly bookkeeping' 6
    SwitchTo { DaylensWindow }
    MustPress '^My timesheet'
    Start-Sleep 8
    Check 'Send now sends what today has so far' {
      [void](Reach '^Send now$')
      if (!(FindRead 'goes to Hillgate Partners tomorrow' (DaylensWindow))) { throw 'Nothing says it goes tomorrow' }
      LooksLike 'before-send-now' { DaylensWindow }
      $had = TodaySeconds
      MustPress '^Send now$'
      if (!(Until { !(FindControl '^Send now$' (DaylensWindow)) } 40)) { throw 'Send now is still there' }
      Start-Sleep 2
      LooksLike 'after-send-now' { DaylensWindow }
      $has = TodaySeconds
      Note "today at the firm: $had seconds before Send now, $has after"
      if ($has -le $had) { throw 'The firm got nothing more' }
      if ((SheetStatus) -ne 'not saved') { throw 'Send now sent the week too' }
    }
    MustPress '^Today$'
    Work 'Orchard Hotels payroll' 36
    Shot 'work-after-update'
    SwitchTo { DaylensWindow }
    Start-Sleep 5
    LooksLike 'today' { DaylensWindow }
    Check 'one thing kept private, then given back' {
      $row = Wide 'Orchard' 300
      if (!$row) { NoteControls (DaylensWindow); throw 'No session names the client' }
      $page = @(Controls (DaylensWindow) | ForEach-Object { "$($_.Rect)" })
      [Hand]::Click([int]($row.Rect.X + $row.Rect.Width / 2), [int]($row.Rect.Y + $row.Rect.Height / 2))
      Note "clicked the session '$($row.Name)'"
      Start-Sleep 3
      LooksLike 'session-open' { DaylensWindow }
      NoteControls (DaylensWindow)
      $thing = { Wide 'payroll' 120 $page }
      $says = { param($word) $t = & $thing; if ($t) { Controls (DaylensWindow) | Where-Object { $_.Type -eq 'Text' -and $_.Name -ceq $word -and $_.Rect.X -gt $t.Rect.X -and [Math]::Abs(($_.Rect.Y + $_.Rect.Height / 2) - ($t.Rect.Y + $t.Rect.Height / 2)) -lt 20 } | Select-Object -First 1 } }
      $point = { $t = & $thing; [Hand]::Move([int]($t.Rect.X + 60), [int]($t.Rect.Y + $t.Rect.Height / 2)); Start-Sleep 1 }
      if (!(Until { & $says 'Orchard Hotels' } 20)) { throw 'The row does not say its client' }
      Note "the row '$((& $thing).Name)' says Orchard Hotels"
      & $point
      Look 'row-pointed-at'
      MustPress '^Keep .*payroll.* private$'
      if (!(Until { & $says 'Private' } 20)) { throw 'The row does not say Private' }
      Note 'the row says Private'
      [Hand]::Move(512, 90)
      Start-Sleep 1
      Look 'row-private'
      NoteWords (DaylensWindow)
      & $point
      Look 'row-private-pointed-at'
      MustPress '^Undo keeping .*payroll.* private$'
      if (!(Until { & $says 'Orchard Hotels' } 20)) { throw 'Undo did not bring the client back' }
      Note 'the row says Orchard Hotels again'
      Look 'row-after-undo'
    }
    Keys '{ESC}'
    Start-Sleep 2
    FirmHas
    MustPress '^My timesheet'
    Start-Sleep 8
    LooksLike 'timesheet' { DaylensWindow }
    Check "today's work goes tomorrow, with Send now" {
      if (!(Until { if (FindRead 'goes to Hillgate Partners tomorrow' (DaylensWindow)) { $true } else { Turn -4 } } 30)) { throw 'Nothing says it goes tomorrow' }
      LooksLike 'timesheet-today' { DaylensWindow }
      if (!(FindControl '^Send now$' (DaylensWindow))) { throw 'There is no Send now' }
    }
    $open = 'Monday 28 December', 'Tuesday 29 December', 'Wednesday 30 December', 'Thursday 31 December'
    $stopped = {
      param($label)
      Told 'Every entry needs a project and its time, in quarter hours\.'
      LooksLike $label { DaylensWindow }
      $now = SheetStatus
      Note "the week at the firm: $now"
      if ($now -ne 'not saved' -or (FindRead 'Waiting for approval' (DaylensWindow))) { throw 'The week went' }
    }
    Check 'Send for approval stops the week' {
      $had = TodaySeconds
      MustPress '^Send for approval$'
      & $stopped 'week-stopped'
      Note "today at the firm: $had seconds before, $(TodaySeconds) after"
    }
    Check "each day's Lakeside time is an entry without a project" {
      foreach ($day in $open) {
        $at = Reach "^Project for entry 2 on $day$"
        $read = @(ReadScreen (DaylensWindow) | Where-Object { [Math]::Abs(($_.Words[0].Y + $_.Words[0].Bottom) / 2 - $at.Y) -lt 14 }) | ForEach-Object { $_.Text }
        Note "$day, entry 2 reads: $($read -join ' | '); hours: $(Hours "entry 2 on $day")"
        if (($read -join ' ') -notmatch 'Lakeside Breweries.{1,3}Choose') { throw "$day does not say Lakeside Breweries and Choose a project" }
        if ((Hours "entry 2 on $day") -ne '4') { throw "$day does not have its 4 hours" }
      }
      Look 'entries-to-choose'
    }
    Check 'Send again still stops the week' {
      MustPress '^Send for approval$'
      & $stopped 'week-stopped-again'
    }
    Check "Lakeside's projects come first in the list" {
      $at = Reach "^Project for entry 2 on $($open[0])$"
      [Hand]::Click($at.X, $at.Y)
      Start-Sleep 1
      LooksLike 'project-list' { DaylensWindow }
      $list = @(Controls (DaylensWindow) | Where-Object { $_.Type -eq 'MenuItem' -or ($_.Type -in 'Group', 'Text' -and $_.Name -in 'Lakeside Breweries', 'Orchard Hotels', 'Hillgate') })
      Note "the list: $(($list | ForEach-Object { "$($_.Type) $($_.Name)" }) -join '; ')"
      $projects = @($list | Where-Object { $_.Type -eq 'MenuItem' })
      if (!$projects.Count) { throw 'No list opened' }
      $find = FindControl '^Find a client or project$' (DaylensWindow)
      Note "$($projects.Count) projects in view; search field: $([bool]$find)"
      if ($projects[0].Name -notin 'Monthly bookkeeping', 'Year-end audit') { throw "The first project is $($projects[0].Name)" }
    }
    Check 'a project is found by its old Odoo name, which never shows' {
      try {
        if (FindRead 'S09999' (DaylensWindow)) { throw 'The old name shows before the search' }
        Fill '^Find a client or project$' 'old books'
        LooksLike 'project-search' { DaylensWindow }
        $found = @(Controls (DaylensWindow) | Where-Object { $_.Type -eq 'MenuItem' } | ForEach-Object { $_.Name })
        Note "typed old books, found: $($found -join '; ')"
        if ($found.Count -ne 1 -or $found[0] -ne 'Monthly bookkeeping') { throw 'It did not find only Monthly bookkeeping' }
        if ((FindRead 'S09999' (DaylensWindow)) -or @(Controls (DaylensWindow) | Where-Object { $_.Name -match 'S09999' }).Count) { throw 'The old name shows' }
        MustPress '^Monthly bookkeeping$'
        Look 'project-found'
      } catch { Keys '{ESC}'; throw }
    }
    Check 'every entry has a project, but one that is removed' {
      foreach ($day in $open[0..2]) {
        $at = Reach "^Project for entry 2 on $day$"
        $line = { (@(ReadScreen (DaylensWindow) | Where-Object { [Math]::Abs(($_.Words[0].Y + $_.Words[0].Bottom) / 2 - $at.Y) -lt 14 }) | ForEach-Object { $_.Text }) -join ' | ' }
        if ((& $line) -match 'Choose') {
          [Hand]::Click($at.X, $at.Y)
          Start-Sleep 1
          MustPress '^Monthly bookkeeping$'
        }
        $read = & $line
        Note "$day, entry 2 reads: $read"
        if ($read -match 'Choose' -or $read -notmatch 'Lakeside') { throw "$day still has no project" }
      }
      Look 'projects-chosen'
      $x = Reach "^Remove entry 2 on $($open[3])$"
      [Hand]::Click($x.X, $x.Y)
      Note "clicked '$($x.Name)'"
      Start-Sleep 1
      if ($null -ne (Hours "entry 2 on $($open[3])")) { throw 'The entry is still there' }
      LooksLike 'entry-removed' { DaylensWindow }
    }
    Check 'the week is sent, with today' {
      MustPress '^Send for approval$'
      try { Told '^Sent for approval\.$' 30 } catch { Controls (DaylensWindow) | Where-Object { $_.Type -eq 'Text' } | ForEach-Object { Note "  says: $($_.Name)" }; LooksLike 'not-sent' { DaylensWindow }; throw }
      Turn 40
      LooksLike 'week-sent' { DaylensWindow }
      if (!(Until { FindRead 'Waiting for approval' (DaylensWindow) } 20)) { throw 'The week does not say Waiting for approval' }
      if ((SheetStatus) -ne 'submitted') { throw 'The firm does not have the week' }
      Turn -40
      LooksLike 'week-sent-today' { DaylensWindow }
      if (FindRead 'goes to Hillgate Partners tomorrow' (DaylensWindow)) { throw 'Some of today still waits' }
    }
    Check 'only the removed entry is missing from what was sent' {
      $each = @(Compared)
      $recorded = ($each | Measure-Object Recorded -Sum).Sum
      $sent = ($each | Measure-Object Sent -Sum).Sum
      Note "the week: recorded $([Math]::Round($recorded, 2))h, sent ${sent}h"
      foreach ($d in $each) {
        $gap = $d.Recorded - $d.Sent - $(if ($d.Date -eq '2026-12-31') { 4 } else { 0 })
        if ([Math]::Abs($gap) -gt 0.25) { throw "$($d.Date) is out by $([Math]::Round($gap, 2))h" }
      }
      if ($each[-1].Entries -notmatch 'Payroll') { throw 'The sent week has no entry for today' }
    }
    Check 'the approver sees the same week' {
      $chrome = { Panes '^chrome$' | Where-Object { $_.Width -gt 250 } }
      Start-Process "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" '--force-renderer-accessibility http://localhost:3000/sign-in' -WindowStyle Maximized
      Start-Sleep 12
      Skip $chrome
      SignInOnSite 'eric+clerk_test@hillgate.example.com' $chrome
      LooksLike 'approver-in' $chrome
      Start-Process "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" 'http://localhost:3000/timesheets?date=2026-12-28'
      Start-Sleep 10
      if (!(Find '^Approve week$' (& $chrome))) { MustPress 'Aline Hill' 30 $chrome; Start-Sleep 4 }
      for ($i = 0; $i -lt 4; $i++) { Keys '^-' }
      Start-Sleep 2
      LooksLike 'approver-week' $chrome
      if (!(Find '^Approve week$' (& $chrome))) { throw 'The week is not there to approve' }
    }
    FirmHas
    if ($missed.Count) { throw "Not seen: $($missed -join '; ')" }
  }
  Note "Done: $Route"
} catch {
  Note "stopped: $($_.Exception.Message) (line $($_.InvocationInfo.ScriptLineNumber))"
  NoteWindows
  Shot 'stopped'
  throw
} finally { Publish }
