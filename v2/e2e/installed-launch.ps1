$ErrorActionPreference = 'Stop'
$status = Join-Path $PSScriptRoot 'status.txt'
function Write-InstallStage([string]$Text) {
  [System.IO.File]::AppendAllText($status, $Text + [Environment]::NewLine)
}
function Invoke-FixtureInstaller([string]$File) {
  $p = Start-Process -FilePath $File -ArgumentList '/S' -WorkingDirectory $PSScriptRoot -PassThru
  if (!$p.WaitForExit(90000)) { throw 'Installer did not finish.' }
  if ($p.ExitCode) {
    Write-InstallStage "installer exit $($p.ExitCode)"
    throw 'Installer failed.'
  }
}
try {
  Write-InstallStage 'check non-admin account'
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $me = [Security.Principal.WindowsPrincipal]::new($identity)
  if ($me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 11 }
  Write-InstallStage 'prepare user profile'
  # Secondary logon inherits the runner's folder variables. Resolve the loaded profile by its actual SID.
  $profileKey = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\' + $identity.User.Value
  $env:USERPROFILE = Get-ItemPropertyValue -LiteralPath $profileKey -Name ProfileImagePath
  if (!$env:USERPROFILE -or !(Test-Path -LiteralPath $env:USERPROFILE)) { exit 18 }
  $env:USERNAME = $identity.Name.Split('\')[-1]
  $env:HOME = $env:USERPROFILE
  $env:HOMEDRIVE = $env:USERPROFILE.Substring(0, 2)
  $env:HOMEPATH = $env:USERPROFILE.Substring(2)
  $env:LOCALAPPDATA = Join-Path $env:USERPROFILE 'AppData\Local'
  $env:APPDATA = Join-Path $env:USERPROFILE 'AppData\Roaming'
  $env:TEMP = Join-Path $env:LOCALAPPDATA 'Temp'
  $env:TMP = $env:TEMP
  [void][IO.Directory]::CreateDirectory($env:TEMP)
  $folder = Join-Path $env:LOCALAPPDATA 'Programs\daylens-enterprise'
  $executable = Join-Path $folder 'Daylens Enterprise.exe'
  $installer = Join-Path $PSScriptRoot 'Daylens-fixture.exe'
  if (Test-Path -LiteralPath $folder) { exit 12 }
  Write-InstallStage 'clean install'
  $previous = Join-Path $PSScriptRoot 'Daylens-previous.exe'
  $upgrade = Test-Path -LiteralPath $previous
  if ($upgrade) { Invoke-FixtureInstaller $previous } else { Invoke-FixtureInstaller $installer }
  if (!(Test-Path -LiteralPath $executable)) { exit 13 }

  # Only the app sees the invented home. NSIS uses the same real standard user profile for every operation.
  $world = Join-Path $env:TEMP ('daylens-world-' + [Guid]::NewGuid().ToString('N'))
  $isolated = Join-Path $world 'home'
  $roaming = Join-Path $isolated 'AppData\Roaming'
  $local = Join-Path $isolated 'AppData\Local'
  New-Item -ItemType Directory -Path $roaming,$local -Force | Out-Null
  $archive = Join-Path $folder 'resources\app.asar'
  $before = (Get-FileHash -LiteralPath $archive).Hash
  $database = Join-Path $roaming 'Daylens V2\daylens-v2.sqlite'
  $readRuns = @'
const { DatabaseSync } = require("node:sqlite")
const db = new DatabaseSync(process.argv[1], { readOnly: true })
console.log(JSON.stringify(db.prepare("select run from capture_runs order by id").all().map(row => row.run)))
db.close()
'@
  foreach ($attempt in 1,2,3) {
    if ($attempt -eq 3) {
      if ($upgrade) { Write-InstallStage 'older version upgrade' } else { Write-InstallStage 'same-version reinstall' }
      $saved = (Get-FileHash -LiteralPath $database).Hash
      Invoke-FixtureInstaller $installer
      if (!(Test-Path -LiteralPath $executable)) { exit 17 }
      if ($upgrade -and (Get-FileHash -LiteralPath $archive).Hash -eq $before) { exit 19 }
      if ((Get-FileHash -LiteralPath $database).Hash -ne $saved) { exit 20 }
      Write-InstallStage 'prior database unchanged by installer'
    }
    Write-InstallStage "start installed app $attempt"
    $launch = [Diagnostics.ProcessStartInfo]::new($executable)
    $launch.WorkingDirectory = $folder
    $launch.UseShellExecute = $false
    $launch.RedirectStandardOutput = $true
    $launch.Environment['USERPROFILE'] = $isolated
    $launch.Environment['HOME'] = $isolated
    $launch.Environment['DAYLENS_V2_HISTORY_HOME'] = $isolated
    $launch.Environment['APPDATA'] = $roaming
    $launch.Environment['LOCALAPPDATA'] = $local
    $launch.Environment['DAYLENS_V2_BROWSER_SOCKET'] = '\\.\pipe\daylens-' + (Split-Path -Leaf $world)
    $launch.Environment['DAYLENS_BENCH'] = '1'
    $app = [Diagnostics.Process]::Start($launch)
    $output = $app.StandardOutput.ReadToEndAsync()
    if (!$app.WaitForExit(60000)) {
      $app.Kill($true)
      exit 15
    }
    Write-InstallStage "app $attempt exit $($app.ExitCode)"
    if ($app.ExitCode -or !$output.Wait(10000) -or $output.Result -notmatch '(?m)^DAYLENS_BENCH_RUN ') { exit 16 }
    $report = $output.Result -split '\r?\n' | Where-Object { $_.StartsWith('DAYLENS_BENCH_RUN ') } | Select-Object -First 1
    $data = ($report.Substring('DAYLENS_BENCH_RUN '.Length) | ConvertFrom-Json).data_dir
    if ($data -ne (Split-Path -Parent $database)) { exit 21 }
    $json = & (Join-Path $PSScriptRoot 'node.exe') --no-warnings -e $readRuns $database
    if ($LASTEXITCODE) { exit 22 }
    $runs = @($json | ConvertFrom-Json)
    if (!$runs.Count) { exit 23 }
    if ($attempt -gt 1) {
      if ($runs.Count -le $oldRuns.Count) { exit 24 }
      foreach ($run in $oldRuns) {
        if ($runs -cnotcontains $run) { exit 25 }
      }
      Write-InstallStage 'retained earlier runs and added a new one'
    }
    $oldRuns = $runs
    Write-InstallStage "launch verified $attempt"
  }
  Write-InstallStage 'uninstall'
  Invoke-FixtureInstaller (Join-Path $folder 'Uninstall Daylens Enterprise.exe')
  # NSIS can finish from a temporary copy after its original process exits.
  for ($tick = 0; $tick -lt 120 -and (Test-Path -LiteralPath $executable); $tick++) {
    Start-Sleep -Milliseconds 250
  }
  if (Test-Path -LiteralPath $executable) { exit 14 }
  Write-InstallStage 'complete'
} catch {
  Write-InstallStage "failed $($_.Exception.GetType().Name) line $($_.InvocationInfo.ScriptLineNumber) result $($_.Exception.HResult)"
  exit 1
}
exit 0
