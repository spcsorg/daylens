# What windows-installer.spec.ts does to the Windows desktop as a person would. Each command prints one line of JSON.
param([Parameter(Mandatory)][string]$Command, [string]$Value)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class Desk {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowW(string cls, string title);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  public static void Click(int x, int y) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(200);
    mouse_event(2, 0, 0, 0, UIntPtr.Zero);
    mouse_event(4, 0, 0, 0, UIntPtr.Zero);
  }
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Each f, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr h, uint msg, IntPtr w, System.Text.StringBuilder text);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, System.Text.StringBuilder name, int size);
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect rect);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, System.Text.StringBuilder s, int n);
  public static bool UpdateButton(string label, bool click) {
    var dialog = FindWindowW("#32770", "Daylens Enterprise");
    if (!IsWindowVisible(dialog)) return false;
    uint pid; GetWindowThreadProcessId(dialog, out pid);
    if (System.Diagnostics.Process.GetProcessById((int)pid).ProcessName != "Daylens Enterprise") return false;
    var found = false;
    EnumChildWindows(dialog, (h, l) => {
      var s = new System.Text.StringBuilder(256);
      GetClassNameW(h, s, s.Capacity);
      if (!IsWindowVisible(h) || s.ToString() != "Button") return true;
      SendMessageW(h, 0x000D, (IntPtr)s.Capacity, s);
      Rect r;
      if (s.ToString().Replace("&", "") != label || !GetWindowRect(h, out r)) return true;
      if (click) Click((r.left + r.right) / 2, (r.top + r.bottom) / 2);
      found = true;
      return false;
    }, IntPtr.Zero);
    return found;
  }
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  // Raises the app's window and clicks its title bar, as a person does before using the app.
  public static bool Front(HashSet<uint> pids) {
    var done = false;
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      var s = new System.Text.StringBuilder(256); GetWindowTextW(h, s, 256);
      Rect r;
      if (!IsWindowVisible(h) || s.Length == 0 || !pids.Contains(pid) || !GetWindowRect(h, out r)) return true;
      SetWindowPos(h, (IntPtr)(-1), 0, 0, 0, 0, 0x13); SetWindowPos(h, (IntPtr)(-2), 0, 0, 0, 0, 0x13);
      Click((r.left + r.right) / 2, r.top + 20);
      done = true;
      return false;
    }, IntPtr.Zero);
    return done;
  }
  public static List<string> Visible(HashSet<uint> pids) {
    var found = new List<string>();
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      var s = new System.Text.StringBuilder(256); GetWindowTextW(h, s, 256);
      if (IsWindowVisible(h) && s.Length > 0 && pids.Contains(pid)) found.Add(s.ToString());
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
[void][Desk]::SetProcessDPIAware()

function Out($o) { ConvertTo-Json -Compress -InputObject $o }
function Processes($name) { @(Get-Process -Name $name -ErrorAction SilentlyContinue) }

switch ($Command) {
  'pids' { Out ((Processes 'daylens-capture-windows' | ForEach-Object Id) -join ',') }
  'installing' { Out ([bool](Get-Process | Where-Object { $_.Name -like 'Daylens-Enterprise*' -or $_.Name -like 'Un_*' -or $_.Name -like 'old-uninstaller*' })) }
  'front' {
    $pids = New-Object 'System.Collections.Generic.HashSet[uint32]'
    Processes 'Daylens Enterprise' | ForEach-Object { [void]$pids.Add([uint32]$_.Id) }
    Out ([Desk]::Front($pids))
  }
  'shot' {
    $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
    $bmp.Save($Value)
    Out $true
  }
  'state' {
    $app = Processes 'Daylens Enterprise'
    $pids = New-Object 'System.Collections.Generic.HashSet[uint32]'
    $app | ForEach-Object { [void]$pids.Add([uint32]$_.Id) }
    $uninstall = @(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'Daylens*' })
    $run = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -ErrorAction SilentlyContinue).'com.daylens.enterprise'
    $places = @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))
    Out @{
      app = $app.Count
      helper = (Processes 'daylens-capture-windows').Count
      windows = @([Desk]::Visible($pids))
      run = $run
      installed = @($uninstall | ForEach-Object { @{ name = $_.DisplayName; version = $_.DisplayVersion; uninstall = $_.UninstallString } })
      shortcuts = @(Get-ChildItem -Path $places -Recurse -Filter 'Daylens*.lnk' | ForEach-Object { $_.FullName })
    }
  }
  # What a window's X and Alt+F4 send it. A page's own window.close() would destroy it instead.
  'close' {
    $window = [Desk]::FindWindowW([NullString]::Value, $Value)
    if ($window -eq [IntPtr]::Zero) { throw "no $Value window" }
    Out ([Desk]::PostMessageW($window, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero))
  }
  # The message Windows sends Electron when someone clicks its tray icon (notify_icon_host.cc). The menu opens at the pointer.
  'tray' {
    $host_ = [Desk]::FindWindowW('Electron_NotifyIconHostWindow', $null)
    if ($host_ -eq [IntPtr]::Zero) { throw 'no tray icon' }
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    [void][Desk]::SetCursorPos($b.Right - 260, $b.Bottom - 20)
    [void][Desk]::PostMessageW($host_, 0x8001, [IntPtr]3, [IntPtr]0x0201)
    Out $true
  }
  'menu' {
    $is = [System.Windows.Automation.AutomationElement]
    $byName = New-Object System.Windows.Automation.PropertyCondition $is::NameProperty, $Value
    $item = $null
    for ($i = 0; $i -lt 40 -and !$item; $i++) {
      $item = $is::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Descendants, (New-Object System.Windows.Automation.AndCondition $byName, (New-Object System.Windows.Automation.PropertyCondition $is::ControlTypeProperty, ([System.Windows.Automation.ControlType]::MenuItem))))
      if (!$item) { Start-Sleep -Milliseconds 250 }
    }
    if (!$item) { throw "no $Value in the menu" }
    $r = $item.Current.BoundingRectangle
    [Desk]::Click([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
    Out $true
  }
  'update' {
    $label = if ($Value) { $Value } else { 'Restart to Update' }
    Out ([Desk]::UpdateButton($label, [bool]$Value))
  }
  # An invented window from a signed program, whose titles capture keeps. Clicking it puts it in front and says a person
  # is there: a test's clicks inside Daylens never reach Windows, which counts the desktop idle.
  'window' {
    $f = New-Object System.Windows.Forms.Form
    $f.Text = $Value
    $f.TopMost = $true
    $f.Add_Shown({ [Desk]::Click($f.Left + $f.Width / 2, $f.Top + $f.Height / 2) })
    [System.Windows.Forms.Application]::Run($f)
  }
}
