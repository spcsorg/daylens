$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_REF -ne 'refs/heads/test/windows-week-walk' -or $env:DAYLENS_LOCAL_DASHBOARD -ne '1') { throw 'Fixture only' }
$fixture = Join-Path $PSScriptRoot 'updater-fixture.mjs'
$folder = Join-Path $env:LOCALAPPDATA 'Programs\daylens-enterprise'
$exe = Join-Path $folder 'Daylens Enterprise.exe'
$archive = 'resources\app.asar'
$installed = Join-Path $folder $archive
$old = (Get-FileHash "earlier\v2\build\enterprise\win-unpacked\$archive").Hash
$new = (Get-FileHash "later\v2\build\enterprise\win-unpacked\$archive").Hash
$ready = Join-Path $env:RUNNER_TEMP 'practice-ready'
$served = Join-Path $env:RUNNER_TEMP 'practice-served'
$failed = Join-Path $env:RUNNER_TEMP 'practice-stage'
$offered = Join-Path $env:RUNNER_TEMP 'practice-offered'
$route = Join-Path $env:RUNNER_TEMP 'practice-restart'
if ($old -eq $new -or (Test-Path $folder) -or (Test-Path $ready) -or (Test-Path $served) -or (Test-Path $offered) -or (Test-Path $route) -or (Test-Path $failed)) { throw 'Expected fresh fixture' }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$all = [System.Windows.Automation.Condition]::TrueCondition
function Shot($window,$name) {
  Start-Sleep -Milliseconds 500
  $r = $window.Current.BoundingRectangle
  $frame = [System.Drawing.Rectangle]::Intersect([System.Windows.Forms.Screen]::PrimaryScreen.Bounds, [System.Drawing.Rectangle]::new($r.X,$r.Y,$r.Width,$r.Height))
  if ($frame.IsEmpty) { throw 'No visible window' }
  $bitmap = [System.Drawing.Bitmap]::new($frame.Width,$frame.Height)
  $g = [System.Drawing.Graphics]::FromImage($bitmap)
  try {
    $g.CopyFromScreen($frame.Location, [System.Drawing.Point]::Empty, $frame.Size)
    $bitmap.Save((Join-Path $env:GITHUB_WORKSPACE "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  } finally { $g.Dispose(); $bitmap.Dispose() }
}
node $fixture seed
if ($LASTEXITCODE) { throw 'Practice data not ready' }
$server = Start-Process (Get-Command node.exe).Source -ArgumentList "`"$fixture`" serve" -PassThru -WindowStyle Hidden
try {
  for ($i=0; $i -lt 20 -and !(Test-Path $ready); $i++) { Start-Sleep 1 }
  if ($server.HasExited -or !(Test-Path $ready)) { throw 'Missing loopback fixture' }
  $installer = Get-Item 'earlier\v2\build\enterprise\Daylens-Enterprise-local-2.0.0-beta.3-win-x64.exe'
  $setup = Start-Process $installer.FullName -ArgumentList '/S' -PassThru
  if (!$setup.WaitForExit(120000) -or $setup.ExitCode -ne 0 -or (Get-FileHash $installed).Hash -ne $old) { throw 'Beta 3 install failed' }
  $env:DAYLENS_PRACTICE_UPDATE = '1'
  $app = Start-Process $exe -WorkingDirectory $folder -PassThru
  Remove-Item Env:DAYLENS_PRACTICE_UPDATE
  $invoked = $false
  $focus = New-Object -ComObject WScript.Shell
  for ($i=0; $i -lt 100; $i++) {
    Start-Sleep 1
    if (Test-Path $route) { break }
    if ($app.HasExited -or $server.HasExited) { throw 'Beta 3 or loopback fixture exited early' }
    if (Test-Path $failed) { throw 'Updater reported a failure' }
    if (!(Test-Path $served)) { continue }
    if ($invoked) { continue }
    try {
      [void]$focus.AppActivate($app.Id)
      if (!(Test-Path $offered) -or [DateTime]::UtcNow -gt (Get-Item $offered).LastWriteTimeUtc.AddSeconds(15)) { continue }
      Start-Sleep -Milliseconds 250
      foreach ($window in $root.FindAll([System.Windows.Automation.TreeScope]::Children, $all)) {
        if ($window.Current.ProcessId -ne $app.Id -or $window.Current.IsOffscreen) { continue }
        $controls = @($window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $all))
        $button = @($controls | Where-Object { ($_.Current.Name -replace '&','') -eq 'Restart to Update' -and $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button })
        if ($button.Count -ne 1 -or !($controls | Where-Object { ($_.Current.Name -replace '&','') -eq 'Later' })) { continue }
        Shot $window 'update-prompt'
        Write-Host 'Beta 3 received the complete loopback installer and offered Restart to Update'
        $button[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        $invoked = $true
        break
      }
    } catch { Write-Host 'App controls unavailable' }
  }
  if (!(Test-Path $served) -or !(Test-Path $offered) -or (Get-Content $offered -Raw) -ne '2.0.0-beta.4') { throw 'No matching onReady callback' }
  if (!(Test-Path $route) -or (Get-Content $route -Raw) -notin 'button','fixture' -or !$app.WaitForExit(60000)) { throw 'No updater-driven restart' }
  $after = $null
  for ($i=0; $i -lt 150; $i++) {
    Start-Sleep 1
    $after = Get-Process 'Daylens Enterprise' -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $app.Id -and $_.Path -eq $exe -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if ($after -and (Get-FileHash $installed).Hash -eq $new) { break }
  }
  if (!$after -or (Get-FileHash $installed).Hash -ne $new) { throw 'No automatic relaunch of beta 4' }
  Start-Sleep 5
  if ($after.HasExited) { throw 'Beta 4 did not remain open' }
  try { Shot ([System.Windows.Automation.AutomationElement]::FromHandle($after.MainWindowHandle)) 'update-reopened' } catch { Write-Host 'No app window image' }
  Write-Host 'Restarted in a fresh process with the exact beta 4 app archive'
  node $fixture verify
  if ($LASTEXITCODE) { throw 'Record verification failed' }
} finally {
  if (Test-Path $failed) {
    $stage = (Get-Content -LiteralPath $failed -Raw)
    if ($stage -in 'check','download','install') { Write-Host "Updater failure stage: $stage" }
  }
  Write-Host "Loopback transfer complete: $(Test-Path $served); onReady received: $(Test-Path $offered)"
  if (Test-Path $route) {
    $chosen = Get-Content $route -Raw
    if ($chosen -in 'button','fixture') { Write-Host "Restart path: $chosen" }
  }
  if (!$server.HasExited) { $server.Kill() }
}
