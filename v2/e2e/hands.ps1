# Real mouse and keyboard on a hosted Windows desktop. Finds things by UI Automation, then by reading the screen.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Hosted runner only' }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes, System.Runtime.WindowsRuntime
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class Pane { public IntPtr Handle; public string Title; public string Class; public int Pid; public string Process; public int X, Y, Width, Height; }
public static class Hand {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect rect);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int size);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  public static void Move(int x, int y) { SetCursorPos(x, y); mouse_event(1, 1, 0, 0, UIntPtr.Zero); mouse_event(1, -1, 0, 0, UIntPtr.Zero); }
  public static void Wheel(int turns) { mouse_event(0x0800, 0, 0, unchecked((uint)(turns * 120)), UIntPtr.Zero); }
  public static void Click(int x, int y) {
    Move(x, y); System.Threading.Thread.Sleep(350);
    mouse_event(2, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(80); mouse_event(4, 0, 0, 0, UIntPtr.Zero);
  }
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  public static void Front(IntPtr h) { keybd_event(18, 0, 0, UIntPtr.Zero); SetForegroundWindow(h); keybd_event(18, 0, 2, UIntPtr.Zero); }
  public static void RightClick(int x, int y) {
    Move(x, y); System.Threading.Thread.Sleep(350);
    mouse_event(8, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(80); mouse_event(16, 0, 0, 0, UIntPtr.Zero);
  }
  public static List<Pane> Windows() {
    var found = new List<Pane>();
    EnumWindows((h, l) => {
      int cloaked = 0; DwmGetWindowAttribute(h, 14, out cloaked, 4);
      Rect r;
      if (!IsWindowVisible(h) || IsIconic(h) || cloaked != 0 || !GetWindowRect(h, out r) || r.right - r.left < 20 || r.bottom - r.top < 20) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      var title = new StringBuilder(256); GetWindowTextW(h, title, 256);
      var cls = new StringBuilder(256); GetClassNameW(h, cls, 256);
      string name = ""; try { name = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch {}
      found.Add(new Pane { Handle = h, Title = title.ToString(), Class = cls.ToString(), Pid = (int)pid, Process = name, X = r.left, Y = r.top, Width = r.right - r.left, Height = r.bottom - r.top });
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
[void][Hand]::SetProcessDPIAware()
$out = Join-Path $env:GITHUB_WORKSPACE 'hosted'
[void](New-Item -ItemType Directory -Force $out)
$script:step = 0
function Note($value) {
  $line = "$([DateTime]::UtcNow.ToString('HH:mm:ss')) $value"
  Write-Host $line
  Add-Content -Encoding utf8 "$out\observations.txt" $line
}
function Area($pane) {
  $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  if (!$pane) { return $screen }
  return [System.Drawing.Rectangle]::Intersect($screen, [System.Drawing.Rectangle]::new($pane.X, $pane.Y, $pane.Width, $pane.Height))
}
function Grab($r) {
  $bitmap = [System.Drawing.Bitmap]::new($r.Width, $r.Height)
  $g = [System.Drawing.Graphics]::FromImage($bitmap)
  try { $g.CopyFromScreen($r.Location, [System.Drawing.Point]::Empty, $r.Size) } finally { $g.Dispose() }
  return $bitmap
}
function Shot($label, $pane) {
  CloseRunnerWindow
  Start-Sleep -Milliseconds 500
  $r = Area $pane
  if ($r.IsEmpty) { return }
  $script:step++
  $file = '{0:d2}-{1}' -f $script:step, $label
  $bitmap = Grab $r
  try { $bitmap.Save("$out\$file.png", [System.Drawing.Imaging.ImageFormat]::Png) } finally { $bitmap.Dispose() }
  Note "picture $file"
}
function Front { $h = [Hand]::GetForegroundWindow(); $p = [Hand]::Windows() | Where-Object { $_.Handle -eq $h } | Select-Object -First 1; if ($p) { "[$($p.Process)] $($p.Title)" } else { 'no listed window' } }
# Everything noted, on the run's public page. No address, email or key goes there.
function Publish {
  $text = (Get-Content "$out\observations.txt" -Encoding utf8) -replace '\S+@\S+', '(email)' -replace 'https?://\S+|\S*(localhost|127\.0\.0\.1)\S*|\S*challenge=\S*', '(address)'
  $part = 0
  for ($i = 0; $i -lt $text.Count -and $part -lt 9; $i += 60) {
    $part++
    $lines = $text[$i..([Math]::Min($i + 59, $text.Count - 1))] | ForEach-Object { $_.Substring(0, [Math]::Min(170, $_.Length)) }
    Write-Host ("::notice title=Seen ${part}::" + (($lines -join "`n") -replace '%', '%25' -replace "`r", '' -replace "`n", '%0A'))
  }
}
# Front to back.
function Panes($process) { @([Hand]::Windows() | Where-Object { !$process -or $_.Process -match $process }) }
function NoteWindows { foreach ($p in Panes) { Note "window [$($p.Process)] '$($p.Title)' $($p.Class) $($p.X),$($p.Y) $($p.Width)x$($p.Height)" } }

$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Foundation, ContentType = WindowsRuntime]
$asTask = @([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($operation, $type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  if (!$task.Wait(20000)) { throw 'Reading the screen took too long' }
  return $task.Result
}
$ocr = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
# Lines of text on the screen, with where each word is.
function ReadScreen($pane) {
  $r = Area $pane
  if (!$ocr -or $r.IsEmpty) { return }
  $small = Grab $r
  $big = [System.Drawing.Bitmap]::new($small, $r.Width * 2, $r.Height * 2)
  $temp = Join-Path $env:RUNNER_TEMP 'read.png'
  try { $big.Save($temp, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $small.Dispose(); $big.Dispose() }
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($temp)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $image = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $read = Await ($ocr.RecognizeAsync($image)) ([Windows.Media.Ocr.OcrResult])
  } finally { ([IDisposable]$stream).Dispose() }
  foreach ($line in $read.Lines) {
    $words = @($line.Words | ForEach-Object { $b = $_.BoundingRect; [PSCustomObject]@{ Text = $_.Text; X = $r.X + $b.X / 2; Y = $r.Y + $b.Y / 2; Right = $r.X + ($b.X + $b.Width) / 2; Bottom = $r.Y + ($b.Y + $b.Height) / 2 } })
    [PSCustomObject]@{ Text = ($words.Text -join ' '); Words = $words }
  }
}
function FindRead($pattern, $pane) {
  foreach ($line in @(ReadScreen $pane)) {
    $match = [regex]::Match($line.Text, $pattern, 'IgnoreCase')
    if (!$match.Success) { continue }
    $at = 0
    $hit = @()
    foreach ($word in $line.Words) {
      if ($at + $word.Text.Length -gt $match.Index -and $at -lt $match.Index + $match.Length) { $hit += $word }
      $at += $word.Text.Length + 1
    }
    return [PSCustomObject]@{ Name = $match.Value; How = 'read from the screen'; X = [int](($hit[0].X + $hit[-1].Right) / 2); Y = [int](($hit[0].Y + $hit[0].Bottom) / 2) }
  }
}
function Controls($pane) {
  try {
    $from = [System.Windows.Automation.AutomationElement]::FromHandle($pane.Handle)
    $nodes = $from.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  } catch { return }
  foreach ($node in $nodes) {
    try {
      $c = $node.Current
      if ($c.Name -and !$c.IsOffscreen -and $c.BoundingRectangle.Width -gt 0) {
        [PSCustomObject]@{ Name = $c.Name; Type = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''; Enabled = $c.IsEnabled; Rect = $c.BoundingRectangle }
      }
    } catch { continue }
  }
}
$pressable = 'Spinner|Button|MenuItem|Hyperlink|SplitButton|ListItem|TabItem|CheckBox|Edit|RadioButton'
function FindControl($pattern, $pane) {
  foreach ($c in @(Controls $pane)) {
    if (($c.Name -replace '&', '') -match $pattern -and $c.Type -match "^($pressable)$" -and $c.Enabled) {
      return [PSCustomObject]@{ Name = $c.Name; How = "UI Automation $($c.Type)"; X = [int]($c.Rect.X + $c.Rect.Width / 2); Y = [int]($c.Rect.Y + $c.Rect.Height / 2) }
    }
  }
}
function Find($pattern, $panes) {
  foreach ($pane in @($panes)) { if ($pane) { $hit = FindControl $pattern $pane; if ($hit) { return $hit } } }
  foreach ($pane in @($panes)) { if ($pane) { $hit = FindRead $pattern $pane; if ($hit) { return $hit } } }
}
# A real mouse click on the thing a person would see. False when it isn't there.
function Press($pattern, $panes) {
  CloseRunnerWindow
  $hit = Find $pattern $panes
  if (!$hit) { return $false }
  [Hand]::Click($hit.X, $hit.Y)
  Note "clicked '$($hit.Name)' at $($hit.X),$($hit.Y) ($($hit.How))"
  Start-Sleep -Milliseconds 900
  return $true
}
function Keys($keys) { [System.Windows.Forms.SendKeys]::SendWait($keys); Note "keys $keys"; Start-Sleep -Milliseconds 700 }
function NoteWords($pane) { foreach ($line in @(ReadScreen $pane)) { Note "  reads: $($line.Text)" } }
function NoteControls($pane) { foreach ($c in @(Controls $pane)) { Note "  control: $($c.Type) '$($c.Name)'" } }
function Reg($path, $name) { try { (Get-ItemProperty -LiteralPath $path -Name $name -ErrorAction Stop).$name } catch { 'not set' } }
function NoteWindowsVersion {
  $info = Get-ComputerInfo -Property OsName, OsBuildNumber, OsArchitecture, WindowsEditionId, OSDisplayVersion
  Note "$($info.OsName), $($info.WindowsEditionId) $($info.OSDisplayVersion), build $($info.OsBuildNumber).$(Reg 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' 'UBR'), $($info.OsArchitecture)"
  Note "SmartScreen for apps: $(Reg 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer' 'SmartScreenEnabled'); policy: $(Reg 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\System' 'EnableSmartScreen'), level $(Reg 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\System' 'ShellSmartScreenLevel')"
  Note "Smart App Control (0 off, 1 on, 2 evaluating): $(Reg 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy' 'VerifiedAndReputablePolicyState')"
  Note "User Account Control: $(Reg 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' 'EnableLUA'); SaveZoneInformation: $(Reg 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\Attachments' 'SaveZoneInformation')"
  try { $mp = Get-MpComputerStatus; Note "Defender real-time: $($mp.RealTimeProtectionEnabled); Smart App Control in Defender: $($mp.SmartAppControlState)" } catch { Note 'Defender status unavailable' }
  $s = Area
  Note "Screen $($s.Width)x$($s.Height); screen reading: $(if ($ocr) { $ocr.RecognizerLanguage.LanguageTag } else { 'none' })"
}
# Windows 11 opens Start by itself after a first sign-in, over whatever comes next.
function StartIsOpen { [bool](FindRead 'for apps, settings|Search the web|^Best match' $null) }
# The runner's own account asks to install Linux a minute in, over whatever is in front. No laptop has that; it goes.
function CloseRunnerWindow {
  foreach ($w in @(Panes | Where-Object { $_.Process -in 'WindowsTerminal', 'wsl' -and $_.Title -match 'wsl' })) {
    Stop-Process -Id $w.Pid -Force -ErrorAction SilentlyContinue
    Note "closed the runner's own Linux window (test setup only)"
    Start-Sleep 1
  }
  Stop-Process -Name wsl, SystemPropertiesPerformance -Force -ErrorAction SilentlyContinue
}
function CloseStart {
  CloseRunnerWindow
  if (!(StartIsOpen)) { return $false }
  Shot 'start-opened-by-itself'
  Note "Start is open; in front: $(Front)"
  $ways = [ordered]@{
    'Escape' = { Keys '{ESC}'; Keys '{ESC}' }
    'a click on the Start button' = { $b = FindControl '^Start$' (Panes 'explorer' | Where-Object { $_.Class -eq 'Shell_TrayWnd' } | Select-Object -First 1); if ($b) { [Hand]::Click($b.X, $b.Y) } }
    'a click beside it' = { [Hand]::Click(60, 600) }
    'ending StartMenuExperienceHost (test setup only)' = { Stop-Process -Name StartMenuExperienceHost -Force -ErrorAction SilentlyContinue }
  }
  foreach ($way in $ways.Keys) {
    & $ways[$way]
    Start-Sleep 2
    if (!(StartIsOpen)) { Note "Start closed by $way; in front: $(Front)"; return $true }
    Note "Start stayed open after $way"
  }
  return $true
}
# A new Windows account is asked about privacy once, over everything else. Answer it as offered, then clear the desk.
function SettleDesktop {
  # Every start of the runner's Linux prompt ends at once instead of taking the keyboard. Test setup, not a security setting.
  $wsl = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\wsl.exe'
  [void](New-Item -Path $wsl -Force)
  Set-ItemProperty -Path $wsl -Name Debugger -Value "$env:SystemRoot\System32\systray.exe"
  Note "the runner's own Linux prompt is turned off (test setup only)"
  for ($i = 0; $i -lt 8; $i++) {
    $button = if (FindRead 'privacy settings|Microsoft puts you in control' $null) { FindRead '^(Next|Accept)$' $null }
    if (!$button) { break }
    [Hand]::Click($button.X, $button.Y)
    Note "Windows' own first questions: $($button.Name)"
    Start-Sleep 2
  }
  for ($i = 0; $i -lt 10; $i++) { if (CloseStart) { break }; Start-Sleep 1 }
  (New-Object -ComObject Shell.Application).MinimizeAll()
  Start-Sleep 1
  NoteWindows
}
function Until($ready, $seconds = 60) {
  $end = [DateTime]::UtcNow.AddSeconds($seconds)
  while ([DateTime]::UtcNow -lt $end) { $found = & $ready; if ($found) { return $found }; Start-Sleep -Milliseconds 700 }
}
# Daylens' own windows, newest in front. Its message boxes belong to the same process.
function DaylensPanes { Panes '^Daylens Enterprise$' }
function DaylensWindow { DaylensPanes | Where-Object { $_.Class -eq 'Chrome_WidgetWin_1' -and $_.Width -gt 500 } | Select-Object -First 1 }
function MustPress($pattern, $seconds = 30, $panes = { DaylensPanes }) {
  if (Until { [void](CloseStart); Press $pattern (& $panes) } $seconds) { return }
  NoteWindows
  NoteWords
  throw "Nothing on the screen says $pattern"
}
function EnterText($text) { [System.Windows.Forms.SendKeys]::SendWait(($text -replace '([+^%~(){}\[\]])', '{$1}')); Note "typed $text"; Start-Sleep -Milliseconds 700 }
function OpenFromStart {
  Keys '^{ESC}'
  Start-Sleep 2
  EnterText 'Daylens Enterprise'
  Start-Sleep 3
  Shot 'start-menu'
  Keys '{ENTER}'
  if (Until { DaylensWindow } 45) { return }
  Shot 'start-menu-did-nothing'
  Note 'Start search did not open Daylens; opening its Start menu shortcut instead'
  Keys '{ESC}'
  Start-Process (Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs" -Recurse -Filter 'Daylens Enterprise.lnk' | Select-Object -First 1).FullName
  if (!(Until { DaylensWindow } 45)) { throw 'Daylens did not open' }
}
# The icon beside the clock, behind the arrow on a new Windows 11. Leaves its menu open.
function OpenTray {
  $bar = { Panes | Where-Object { $_.Class -in 'Shell_TrayWnd', 'TopLevelWindowForOverflowXamlIsland', 'TopLevelWindowForXamlOverflowWindow', 'NotifyIconOverflowWindow' } }
  $icon = FindTray $bar
  if (!$icon) {
    $arrow = foreach ($pane in @(& $bar)) { FindControl 'hidden icons' $pane }
    if (!$arrow) { foreach ($pane in @(& $bar)) { NoteControls $pane }; throw 'No arrow for hidden icons' }
    [Hand]::Click(@($arrow)[0].X, @($arrow)[0].Y)
    Start-Sleep 2
    Shot 'hidden-icons'
    $icon = FindTray $bar
  }
  if (!$icon) { foreach ($pane in @(& $bar)) { NoteControls $pane }; throw 'Daylens is not beside the clock' }
  [Hand]::RightClick($icon.X, $icon.Y)
  Note "right-clicked '$($icon.Name)' beside the clock"
  Start-Sleep 2
}
function FindTray($bar) { foreach ($pane in @(& $bar)) { foreach ($c in @(Controls $pane)) { if ($c.Name -match '^\W*Daylens' -and $c.Name -notmatch 'running window|pinned' -and $c.Rect.Width -lt 60) { return [PSCustomObject]@{ Name = $c.Name; X = [int]($c.Rect.X + $c.Rect.Width / 2); Y = [int]($c.Rect.Y + $c.Rect.Height / 2) } } } } }
# Windows draws its warning in a window with no title, so its words say which one it is.
function Warning {
  foreach ($p in @(Panes | Where-Object { $_.Process -eq 'smartscreen' -or $_.Class -in 'ApplicationFrameWindow', '#32770' })) {
    if ($p.Title -match 'Open File - Security Warning' -or (FindRead 'Windows protected your PC|Microsoft Defender SmartScreen|Unknown publisher' $p)) { return $p }
  }
}
function OpenSettings {
  [void](CloseStart)
  if (!(Press '^Settings$' (DaylensPanes))) {
    MustPress '^Aline Hill'
    Shot 'profile-menu'
    MustPress '^Settings'
  }
  Start-Sleep 2
}
# What a field holds now, or null once the page has moved on and the field is gone.
function FieldSays($field, $panes) {
  foreach ($pane in @(& $panes)) {
    try { $nodes = [System.Windows.Automation.AutomationElement]::FromHandle($pane.Handle).FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)) } catch { continue }
    foreach ($node in $nodes) {
      try { if ($node.Current.Name -match $field) { return [string]$node.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value } } catch { continue }
    }
  }
  return $null
}
# Types into a field the person clicked, and looks that the words landed there and not in Start.
function Fill($field, $text, $panes = { DaylensWindow }) {
  for ($i = 0; $i -lt 5; $i++) {
    [void](CloseStart)
    if (!(Press $field (& $panes))) { Start-Sleep 2; continue }
    if (StartIsOpen) { continue }
    Keys '^a'
    EnterText $text
    Start-Sleep 1
    $says = FieldSays $field $panes
    if (!(StartIsOpen) -and ($null -eq $says -or $says.Contains($text))) { return }
    Note "the words did not land; the field has $($says.Length) letters; in front: $(Front)"
  }
  NoteWindows
  NoteWords
  throw "Could not type into $field"
}
# Brings a window the person already has open to the front, as the taskbar does.
function SwitchTo($panes) {
  $pane = Until { & $panes | Where-Object { $_.Width -gt 500 } | Select-Object -First 1 } 30
  if (!$pane) { NoteWindows; throw 'That window is not open' }
  [Hand]::Front($pane.Handle)
  Start-Sleep 1
  Note "in front: $(Front)"
}
function LooksLike($label, $panes) { $p = & $panes | Where-Object { $_.Width -gt 500 } | Select-Object -First 1; Shot $label $p; NoteWords $p }
function Look($label) { $w = DaylensWindow; if ($w) { Shot $label $w } else { Shot $label } }
function SignInOnSite($who, $panes) {
  Fill '^Work email$' $who $panes
  MustPress '^Continue$' 30 $panes
  if (!(Until { FindRead 'Check your email' (& $panes | Select-Object -First 1) } 60)) { LooksLike 'no-code-step' $panes; throw 'The site did not ask for the code' }
  Fill '^6-digit code$' '424242' $panes
  Start-Sleep 6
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
