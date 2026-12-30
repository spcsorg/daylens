param([switch]$Upgrade)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
  throw 'This check requires a fresh GitHub-hosted runner.'
}
$files = @(Get-ChildItem 'build\enterprise\Daylens-Enterprise-local-*-win-x64.exe')
if ($files.Count -ne 1) { throw 'Expected exactly one local installer.' }
$pwsh = (Get-Command pwsh.exe -CommandType Application | Select-Object -First 1).Source
$name = if ($Upgrade) { 'DaylensUpgrade' } else { 'DaylensFixture' }
$secret = ConvertTo-SecureString ('aA7!' + [Guid]::NewGuid().ToString('N')) -AsPlainText -Force
$stage = 'create account'
trap {
  Write-Output "::error::Standard user check failed at $stage ($($_.Exception.GetType().Name), line $($_.InvocationInfo.ScriptLineNumber))."
  break
}
$user = New-LocalUser -Name $name -Password $secret
try {
  $stage = 'set up local Users group'
  $users = Get-LocalGroup -SID 'S-1-5-32-545'
  if (-not (Get-LocalGroupMember -Group $users | Where-Object SID -eq $user.SID)) {
    Add-LocalGroupMember -Group $users -Member $user
  }

  $stage = 'prepare standard user workspace'
  $root = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) ('daylens-install-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $root | Out-Null
  $acl = Get-Acl -LiteralPath $root
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user.SID, 'ReadAndExecute', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
  Set-Acl -LiteralPath $root -AclObject $acl
  $script = Join-Path $root 'installed-launch.ps1'
  $status = Join-Path $root 'status.txt'
  Copy-Item -LiteralPath (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source -Destination (Join-Path $root 'node.exe')
  Copy-Item -LiteralPath $files[0].FullName -Destination (Join-Path $root 'Daylens-fixture.exe')
  if ($Upgrade) {
    $prior = @(Get-ChildItem '..\prior\v2\build\enterprise\Daylens-Enterprise-local-*-win-x64.exe')
    if ($prior.Count -ne 1) { throw 'Expected one older local installer.' }
    Copy-Item -LiteralPath $prior[0].FullName -Destination (Join-Path $root 'Daylens-previous.exe')
  }
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'installed-launch.ps1') -Destination $script
  Set-Content -LiteralPath $status -Value 'waiting for child shell'
  $acl = Get-Acl -LiteralPath $status
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user.SID, 'Modify', 'Allow'))
  Set-Acl -LiteralPath $status -AclObject $acl

  $stage = 'start secondary logon'
  Start-Service -Name seclogon
  $credentials = [PSCredential]::new("$env:COMPUTERNAME\$name", $secret)
  $stage = 'start standard user PowerShell'
  # A credentialed process cannot reliably inherit a redirected stream. Only the status file crosses accounts.
  $child = Start-Process -FilePath $pwsh -Credential $credentials -LoadUserProfile -WorkingDirectory $root -ArgumentList "-NoLogo -NoProfile -NonInteractive -File `"$script`"" -PassThru
  $stage = 'wait for standard user check'
  if (!$child.WaitForExit(480000)) {
    $child.Kill($true)
    throw 'Standard user check timed out.'
  }
  $stage = "standard user exit $($child.ExitCode)"
  if ($child.ExitCode -or (Get-Content -LiteralPath $status -Tail 1) -ne 'complete') {
    throw 'The standard user did not complete all installer checks.'
  }
} finally {
  if ($status -and (Test-Path -LiteralPath $status)) {
    foreach ($line in (Get-Content -LiteralPath $status -Tail 20)) {
      if ($line -match '^[a-zA-Z0-9 ._-]{1,180}$') { Write-Output "Standard user - $line" }
    }
  }
  Remove-LocalUser -SID $user.SID
}
