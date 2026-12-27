param([string]$Title)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Hand {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
}
'@
$f = New-Object System.Windows.Forms.Form
$f.Text = $Title; $f.TopMost = $true
$click = { if (Test-Path (Join-Path $env:PROOF_DIR 'hold')) { return }; [void][Hand]::SetCursorPos($f.Left + $f.Width / 2 + (Get-Random -Maximum 20), $f.Top + $f.Height / 2); [Hand]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [Hand]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero) }
$t = New-Object System.Windows.Forms.Timer; $t.Interval = 10000; $t.Add_Tick($click)
$f.Add_Shown({ & $click; $t.Start() })
[System.Windows.Forms.Application]::Run($f)
