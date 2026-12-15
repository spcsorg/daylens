# Windows Enterprise pilot

Daylens Enterprise is an unsigned per-user x64 installer for internal testing. It installs `Daylens Enterprise.exe` in `%LOCALAPPDATA%\Programs\daylens-enterprise` with app ID `com.daylens.enterprise`. It uses `%APPDATA%\Daylens V2 Shell Enterprise` and keeps each work account in a separate member folder. It can coexist with the [personal Store app](windows-store.md). Updates are manual.

## Build and verify

Use Windows x64 with Node 24, the .NET 10 SDK and the native build tools for SQLite. From `v2/` in PowerShell 7, set the two **public** values for the intended environment. Keep the Clerk secret on the server. The Windows installer ignores the web app’s local environment file.

```powershell
$env:VITE_DAYLENS_ENTERPRISE = '1'
$env:DAYLENS_WEB_URL = '<bare HTTPS origin of the Daylens web app>'
$env:NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = '<Clerk publishable key>'
npm ci && npm run build:sqlite
npm run app:package -- --dir && node app/package/checkRelease.ts && npm run app:package -- --prepackaged
```

Keep the same environment through all three packaging steps. The last step wraps the checked folder in `build/enterprise/Daylens-Enterprise-pilot-<version>-win-x64.exe`. The installer leaves the app closed. Open Daylens Enterprise from Start. Sign-in needs a provisioned work email on the configured server.

If either public value is missing, both are left blank. The output is labelled `unconfigured-test` and cannot sign in. CI builds only this version. It installs silently, checks the installed app under a temporary home with the native capture helper, then uninstalls it. The `windows-enterprise-x64-unconfigured-test` artifact stays in Actions for seven days.

Packaging does not sign or publish. Keep these builds out of public releases.
