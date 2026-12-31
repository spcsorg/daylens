# Windows installer

People install personal Daylens on Windows from a normal installer on the GitHub release, or from the [Microsoft Store](windows-store.md) once it is published there. Install one, not both: each records on its own.

**Moving from DaylensWindows.** The older installer named DaylensWindows is a different app. Quit it from its tray menu before first opening Daylens and turn off its entry in Windows Startup Apps. Leave its data folder in place. The new installer does not quit, uninstall, or disable the old one. Daylens brings the earlier activity across once; it does not keep the two calendars in sync. If both apps run, they record separately. Later time recorded only in DaylensWindows stays there, and pausing or changing an exclusion in one app does not affect the other.

## From the download to the first answer

What a new person does, on a Windows 11 computer with nothing of Daylens on it:

1. **Download** `Daylens-<version>-win-x64.exe`. Chrome just downloads it. Edge holds it back: in its Downloads list, point at the file, then **⋯ › Keep**, the arrow beside **Delete**, and **Keep anyway**.
2. **Open it.** Windows says "Windows protected your PC". Choose **More info**, then **Run anyway**. Daylens installs and opens by itself, with no admin prompt.
3. **Choose an AI,** or **Open Today** without one. Recording, Today, Apps and Search all work with no AI.
   - **Claude Code** needs a paid Claude plan. **Install** opens Anthropic's page. Follow it, then come back: the button has turned to **Sign in**, which finishes in the browser.
   - **Codex** works the same way, with a ChatGPT account.
4. **Choose Use** beside the AI, then **Open Today**. Daylens is already recording.
5. **Work for a few minutes,** then open **Chat** and ask "What did I do today?". The answer names its sources.

Walked through on GitHub's Windows 11 (ARM) and Windows Server 2025 (x64) computers, starting from no data, with real Edge, Claude Code and Codex installers. Daylens was open within 45 seconds of Run anyway, each AI installed in under 15 seconds, and Today was open about four minutes after the download began. Two parts were stood in for: the sign-in, and the service that answers, which took under four seconds. Edge's last Keep anyway couldn't be pressed by a script.

## Building it

On Windows x64, from `v2/`:

```powershell
npm run app:package -- --installer
```

The run on `main` takes `DAYLENS_POSTHOG_KEY`, `DAYLENS_POSTHOG_HOST` and `DAYLENS_SENTRY_DSN` from the repository's secrets; set them yourself for a release made by hand. Without the Sentry one the build sends no crash reports, and without the two PostHog ones it counts no usage ([what is sent](../privacy-and-security.md#crash-reports-and-usage-in-personal-daylens)).

It writes `Daylens-<version>-win-x64.exe` and `latest.yml` into `build/release`. A release needs both: installed copies read `latest.yml` to find an update.

## Releasing it

Write what's new for the version in `v2/app/whatsNew.json`, up to six short lines in the words the owner approved. The build puts them in `latest.yml`, and Daylens shows them with the update. A version with no lines is offered without any.

Every run on `main` leaves the tested pair in the `windows-installer` artifact, kept 30 days. Attach that pair from the commit being released to a GitHub pre-release tagged `v<version>`, in one go, then download it from the release page and open it once before the site links to it.

Installed copies look only at the newest release on the page, by its tag. So every release after the first carries the Windows pair, even one made for the Mac, and its tag starts with `v`. Without `latest.yml` there, no Windows copy updates until the next release that has it.

`v2/app/package/checkUpdateFiles.ts` checks the tag and the SHA-512 of the installer Windows selects from `files` in `latest.yml`. It uses the top-level `path` and `sha512` only when the list is absent or empty. A release without an x64 installer is refused. The `Release files` workflow runs it on every release as it's published or changed. With the `v2` dependencies installed, run it on the draft first from the repo root. Set `tag` to the draft's tag.

```sh
(
  tag='v<version>'
  files=$(mktemp -d) || exit 1
  trap 'rm -rf "$files"' EXIT
  gh release download "$tag" --dir "$files" &&
    node v2/app/package/checkUpdateFiles.ts "$tag" "$files"
)
```

## What it does

- Installs for one person into `%LOCALAPPDATA%\Programs\daylens-v2`, with no admin prompt, adds Start menu and desktop shortcuts, and opens Daylens.
- Replaces Daylens V1, which has the same app ID, in V1's folder.
- Finishing onboarding adds a startup entry, `"…\Daylens.exe" --at-login`. Opened that way Daylens records without showing its window. Settings › General turns it off and on.
- Checks the releases of `spcsorg/daylens` 10 seconds after it opens and every 4 hours, downloads an update in the background, checks it against the SHA-512 in `latest.yml`, says once what's new in it, and installs it when Daylens quits, or at once from that message, Settings › General or the tray. A download carries on from where the connection was lost. After a failure it tries again in 1, 5 and 15 minutes, on waking, and then every 4 hours, and reports only the third failure in a row.
- Uninstalling removes the app, its shortcuts and its startup entry. The record in `%APPDATA%\Daylens V2` stays, so installing again carries on from it, without onboarding, and Daylens opens at login again if it did before.

## It isn't signed

Edge holds the download back and Windows shows "Windows protected your PC"; [steps 1 and 2](#from-the-download-to-the-first-answer) get past both. The warnings go as enough people install a version, and start again with the next one. A computer with Smart App Control on blocks unsigned apps with no way to allow one, so those people need the Store. Microsoft signs what the Store ships.

## How CI proves it

The `windows-installer` job in `.github/workflows/e2e.yml` (`v2/e2e/windows-installer.spec.ts`) takes the installer people download to a clean Windows Server 2025 desktop. It installs, goes through onboarding, records a window, edits the hour, checks that Chat offers to choose an AI, searches, including pages open in Chrome, Edge and Firefox before Daylens was installed, quits from the tray, reopens, starts from the startup entry, updates to a later version both ways, uninstalls and installs again. V1's installer isn't public, so replacing V1 is a laptop check. Its screenshots and the installer are in the `windows-installer` artifact.

## On a real laptop

Windows Server can't show what these do. Run them once per release on Windows 11, about ten minutes:

1. **Download** the installer in Edge and open it, following [the steps](#from-the-download-to-the-first-answer). Keep anyway keeps the file. Note if Windows blocks it with no Run anyway: that is Smart App Control. If Daylens V1 was installed, only the new one is left in Settings › Apps.
2. **Onboarding:** choose Open Today. No admin prompt appeared, and the window is sharp and the right size.
3. **Record:** use two apps and a web page for three minutes. The hour names all three.
4. **Private window:** open an InPrivate window on a page you'd recognise. Search for it in Daylens: nothing.
5. **Ask each AI:** install Claude Code from Daylens's own button, sign in with a paid Claude plan, choose it in Chat, ask "What did I do this morning?", and get an answer that names its sources. Do the same with Codex, with a `config.toml` that lists a server in its folder. Then press Stop halfway through an answer: it stops. Press Report under an answer: with an email app set up, an email to us opens, and the address shows in Daylens. CI can't sign in to either, so this is the only place a real answer is tested on Windows. Try Codex with a free ChatGPT account too, and note whether it answers: nobody has.
6. **Tray:** the blue icon is under the ^ beside the clock. Drag it out: it's clear on the taskbar. Click it, pause for an hour, then resume.
7. **Lock** with Win+L for a minute, then **close the lid** for two. Neither counts as time in an app.
8. **Restart Windows.** After signing in, Daylens is in the tray, no window opened, and today is still there.
9. **Second screen,** if you have one: drag the window across. Text stays sharp.
10. **Uninstall** from Settings › Apps, install again, and today is still there.
11. **Real files:** edit a Word document and an Excel sheet. The hour names both.
12. **A browser Daylens doesn't know,** such as qutebrowser or Falkon, installed in a very big folder: Daylens knows a browser by the files beside it, and these have none it looks for. Note whether its page titles are recorded, in a normal window and in a private one.
