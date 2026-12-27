# Certificates, names, database, dashboard and stand-ins, all on this computer. Run from v2/.
$ErrorActionPreference = 'Stop'
$dir = $env:PROOF_DIR; New-Item -ItemType Directory -Force $dir | Out-Null
$ssl = 'C:\Program Files\Git\usr\bin\openssl.exe'
$names = 'work.daylens.test', 'clerk.daylens.test', 'api.clerk.com', 'installers.storage.daylens.test'
Push-Location $dir
& $ssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -days 30 -subj '/CN=Daylens proof' -addext 'basicConstraints=critical,CA:TRUE' 2>$null
& $ssl req -newkey rsa:2048 -nodes -keyout leaf.key -out leaf.csr -subj '/CN=work.daylens.test' 2>$null
"subjectAltName=$(($names | ForEach-Object { "DNS:$_" }) -join ',')`nbasicConstraints=CA:FALSE`nextendedKeyUsage=serverAuth" | Set-Content -Encoding ascii leaf.ext
& $ssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -out leaf.pem -days 30 -extfile leaf.ext 2>$null
if (!(Test-Path leaf.pem)) { throw 'no certificate' }
Import-Certificate -FilePath ca.pem -CertStoreLocation Cert:\LocalMachine\Root | Out-Null
Pop-Location
foreach ($n in $names) { Add-Content "$env:SystemRoot\System32\drivers\etc\hosts" "`r`n127.0.0.1 $n" }
# Daylens restarts itself after an update, so what it needs is set for the whole account.
[Environment]::SetEnvironmentVariable('NODE_EXTRA_CA_CERTS', "$dir\ca.pem", 'User')
"NODE_EXTRA_CA_CERTS=$dir\ca.pem" >> $env:GITHUB_ENV
$env:NODE_EXTRA_CA_CERTS = "$dir\ca.pem"

$pg = Get-Service 'postgresql*' | Select-Object -First 1
Set-Service $pg.Name -StartupType Manual; Start-Service $pg.Name
$env:PGPASSWORD = 'root'
& "$env:PGBIN\createdb.exe" -h 127.0.0.1 -U postgres daylens
$env:DATABASE_URL = 'postgres://postgres:root@127.0.0.1:5432/daylens'
"DATABASE_URL=$env:DATABASE_URL" >> $env:GITHUB_ENV
Push-Location web
npm ci --no-audit --no-fund; if ($LASTEXITCODE) { throw 'npm ci' }
npm run db:migrate; if ($LASTEXITCODE) { throw 'migrate' }
npm run db:seed; if ($LASTEXITCODE) { throw 'seed' }
Copy-Item ..\proof\people.mjs people.mjs; node people.mjs; if ($LASTEXITCODE) { throw 'people' }
Pop-Location

$bucket = @{ INSTALLER_BUCKET_ENDPOINT = 'https://storage.daylens.test'; INSTALLER_BUCKET = 'installers'; INSTALLER_BUCKET_REGION = 'auto'; INSTALLER_BUCKET_KEY_ID = 'proof-key'; INSTALLER_BUCKET_SECRET = 'proof-secret' }
foreach ($k in $bucket.Keys) { Set-Item "env:$k" $bucket[$k]; "$k=$($bucket[$k])" >> $env:GITHUB_ENV }
Start-Process node -ArgumentList 'proof/server.mjs' -RedirectStandardOutput "$dir\standins.out" -RedirectStandardError "$dir\standins.err" -WindowStyle Hidden
$env:DAYLENS_WEB_URL = 'https://work.daylens.test'; $env:CLERK_SECRET_KEY = 'sk_live_proof'; $env:NODE_ENV = 'production'; $env:PORT = '3000'; $env:HOSTNAME = '0.0.0.0'
Start-Process node -ArgumentList 'web/server.js' -WorkingDirectory "$PWD\dashboard" -RedirectStandardOutput "$dir\dashboard.out" -RedirectStandardError "$dir\dashboard.err" -WindowStyle Hidden
foreach ($k in 'NODE_ENV', 'PORT', 'HOSTNAME', 'CLERK_SECRET_KEY') { Remove-Item "env:$k" }
for ($i = 0; $i -lt 60; $i++) { try { $r = Invoke-WebRequest https://work.daylens.test/sign-in -TimeoutSec 5; if ($r.StatusCode -eq 200) { break } } catch { Start-Sleep 1 } }
if (!$r) { Get-Content "$dir\*.err", "$dir\*.out"; throw 'the dashboard did not start' }
'the real dashboard answers over HTTPS'
