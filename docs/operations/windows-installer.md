# Windows installer

People install personal Daylens on Windows from a normal installer on the GitHub release, or from the [Microsoft Store](windows-store.md) once it is published there. Install one, not both: each records on its own.

## Building it

On Windows x64, from `v2/`:

```powershell
npm run app:package -- --installer
```

It writes `Daylens-<version>-win-x64.exe` and `latest.yml` into `build/release`. A release needs both: installed copies read `latest.yml` to find an update.

## What it does

- Installs for one person into `%LOCALAPPDATA%\Programs\daylens-v2`, with no admin prompt, adds Start menu and desktop shortcuts, and opens Daylens.
- Replaces Daylens V1, which has the same app ID, in V1's folder.
- Finishing onboarding adds a startup entry, `"…\Daylens.exe" --at-login`. Opened that way Daylens records without showing its window. Settings › General turns it off and on.
- Checks the releases of `spcsorg/daylens` 10 seconds after it opens and every 4 hours, downloads an update in the background, checks it against the SHA-512 in `latest.yml`, and installs it when Daylens quits or from Restart to Update in the tray.
- Uninstalling removes the app, its shortcuts and its startup entry. The record in `%APPDATA%\Daylens V2` stays, so installing again carries on from it, without onboarding, and Daylens opens at login again if it did before.

## It isn't signed

Edge says the file isn't commonly downloaded, and Windows then shows "Windows protected your PC". **More info › Run anyway** opens it. The warning goes as enough people install a version, and starts again with the next one. A computer with Smart App Control on blocks unsigned apps with no way to allow one, so those people need the Store. Microsoft signs what the Store ships.

## How CI proves it

The `windows-installer` job in `.github/workflows/e2e.yml` (`v2/e2e/windows-installer.spec.ts`) takes the installer people download to a clean Windows Server 2025 desktop. It installs, goes through onboarding, records a window, edits the hour, asks and searches without a key, has a wrong key refused, quits from the tray, reopens, starts from the startup entry, updates to a later version both ways, uninstalls and installs again. V1's installer isn't public, so replacing V1 is a laptop check. Its screenshots and the installer are in the `windows-installer` artifact.

## On a real laptop

Windows Server can't show what these do. Run them once per release on Windows 11, about ten minutes:

1. **Download** the installer in Edge and open it. Note each warning and what it took to get past it. If Daylens V1 was installed, only the new one is left in Settings › Apps.
2. **Onboarding:** choose Open Today. No admin prompt appeared, and the window is sharp and the right size.
3. **Record:** use two apps and a web page for three minutes. The hour names all three.
4. **Private window:** open an InPrivate window on a page you'd recognise. Search for it in Daylens: nothing.
5. **Ask each AI:** with Claude Code installed and signed in, choose it in Chat, ask "What did I do this morning?", and get an answer that names its sources. Do the same with Codex, with a `config.toml` that lists a server in its folder. Then press Stop halfway through an answer: it stops. Press Report under an answer: with an email app set up, an email to us opens, and the address shows in Daylens. CI can't sign in to either, so this is the only place they are tested on Windows.
6. **Tray:** the blue icon is under the ^ beside the clock. Drag it out: it's clear on the taskbar. Click it, pause for an hour, then resume.
7. **Lock** with Win+L for a minute, then **close the lid** for two. Neither counts as time in an app.
8. **Restart Windows.** After signing in, Daylens is in the tray, no window opened, and today is still there.
9. **Second screen,** if you have one: drag the window across. Text stays sharp.
10. **Uninstall** from Settings › Apps, install again, and today is still there.
