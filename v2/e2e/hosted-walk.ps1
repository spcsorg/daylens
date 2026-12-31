$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Hosted runner only' }
$setup = @(Get-ChildItem 'pilot\Daylens-Enterprise-pilot-*-win-x64.exe')
if ($setup.Count -ne 1 -or $setup[0].Name -notmatch 'beta\.4') { throw 'Expected hosted beta 4' }
$file = $setup[0]
$out = (New-Item -ItemType Directory hosted).FullName
function Note($value) { Add-Content "$out\observations.txt" "$([DateTime]::UtcNow.ToString('o')) $value" }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
function Shot($name) {
  $s = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bitmap = New-Object System.Drawing.Bitmap($s.Width, $s.Height)
  $g = [System.Drawing.Graphics]::FromImage($bitmap)
  try {
    $g.CopyFromScreen($s.Location, [System.Drawing.Point]::Empty, $s.Size)
    $bitmap.Save("$out\$name.png", [System.Drawing.Imaging.ImageFormat]::Png)
  } catch { Note 'Desktop capture unavailable' }
  finally { $g.Dispose(); $bitmap.Dispose() }
}
Note (Get-CimInstance Win32_OperatingSystem).Caption
$digest = (Get-FileHash $file.FullName).Hash
Note "Artifact SHA256 $digest; Authenticode $((Get-AuthenticodeSignature $file.FullName).Status)"
$download = Join-Path "$env:USERPROFILE\Downloads" $file.Name
$server = Start-Process node -ArgumentList "v2/e2e/serve-pilot.mjs $($file.FullName)" -PassThru -WindowStyle Hidden
try {
  Start-Sleep 2
  Start-Process 'msedge.exe' 'http://127.0.0.1:3259/setup'
  Start-Sleep 6
  Shot '01-edge'
  Start-Sleep 16
  Shot '02-download'
} finally { if (!$server.HasExited) { $server.Kill() } }
if (Test-Path $download) {
  if ((Get-FileHash $download).Hash -ne $digest) { throw 'Download mismatch' }
  $zone = Get-Content -LiteralPath $download -Stream Zone.Identifier -ErrorAction SilentlyContinue | Where-Object { $_ -match '^ZoneId=\d+$' }
  Note "Edge file present, SHA256 matches, $zone"
  $launch = $download
} else {
  Note 'No completed Edge download observed. Separate test: launch CI artifact directly, not a browser install.'
  $launch = $file.FullName
}
$receipt = Join-Path $env:APPDATA 'Daylens V2 Shell Enterprise\installed'
Note "Before: receipt=$(Test-Path $receipt)"
Note 'Opening setup without arguments'
$setupProcess = Start-Process -FilePath $launch -PassThru
Start-Sleep 2
Shot '03-setup'
Start-Sleep 6
Shot '04-setup'
Start-Sleep 18
Shot '05-first-open'
if ($setupProcess.HasExited) { Note "Setup exit $($setupProcess.ExitCode)" }
$installed = Join-Path $env:LOCALAPPDATA 'Programs\daylens-enterprise\Daylens Enterprise.exe'
Note "Installed application=$(Test-Path $installed)"
if (Test-Path $installed) { Note "Version $((Get-Item $installed).VersionInfo.ProductVersion)" }
foreach ($p in @(Get-Process 'Daylens Enterprise' -ErrorAction SilentlyContinue | Where-Object MainWindowHandle)) {
  Note "App start UTC $($p.StartTime.ToUniversalTime().ToString('o'))"
}
$helpers = @(Get-Process 'daylens-capture-windows' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq (Join-Path (Split-Path $installed) 'resources\daylens-capture-windows.exe') })
Note "Signed-out helper count=$($helpers.Count)"
Start-Sleep 9
Shot '06-welcome'
Note "After: receipt=$(Test-Path $receipt)"
if (Test-Path $receipt) { Note "Receipt UTC $((Get-Item $receipt).LastWriteTimeUtc.ToString('o'))" }
if (!$setupProcess.HasExited -or $setupProcess.ExitCode -ne 0 -or !(Test-Path $installed)) { throw 'Installer did not complete successfully' }
$main = @(Get-Process 'Daylens Enterprise' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $installed -and $_.MainWindowHandle -ne 0 })
if ($main.Count -ne 1 -or $helpers.Count -or (Test-Path (Join-Path (Split-Path $receipt) 'work-session'))) { throw 'Expected one signed-out Daylens window' }
$renderers = @(Get-CimInstance Win32_Process -Filter "Name='Daylens Enterprise.exe'" | Where-Object {
  $_.ExecutablePath -eq $installed -and $_.CommandLine -match ' --type=renderer ' -and $_.ParentProcessId -eq $main[0].Id
})
Note "Signed-out renderer count=$($renderers.Count)"
if ($renderers.Count -ne 1) { throw 'Expected a single test renderer' }
$renderer = Get-Process -Id $renderers[0].ProcessId
if ($renderer.Path -ne $installed) { throw 'Renderer mismatch' }
Note 'One synthetic renderer exit'
$renderer.Kill()
Start-Sleep 12
Shot '07-after-exit'
Note 'End of observation'
if (!(Test-Path $receipt)) { throw 'No installation receipt' }
