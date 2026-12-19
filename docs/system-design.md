# System design

Daylens V2 is one desktop app on Windows, macOS and Linux. A small native helper on each platform records activity. Everything else is shared code: storage, the engine that writes the day, search, the MCP server, AI access, billing and the interface.

This document describes the design. Parts that aren't built yet are marked **Not built yet**. Today there are helpers for macOS, Windows and Linux; the Linux helper sees windows on X11, and under Wayland only on GNOME or KDE once the user turns on Daylens's extension or script, and ships only in a nightly `.deb` that CI builds and doesn't publish. There is no billing service. What the code stores and sends is listed in the [data inventory](privacy-and-security.md#data-inventory).

## Budgets

Speed is the first requirement. These budgets are ceilings, measured on every platform for every change that could affect them; the goal is to be well under them.

| Measure | Budget |
|---|---|
| Cold launch to the calendar on screen | Under 2 seconds |
| Opening the calendar, any day, week or month | First paint under 200 ms, from local facts only |
| Search results | Under 100 ms for typical queries |
| Everything Daylens runs in the background | Event-driven, never busy polling. Averages under 0.5% CPU on a mid-range laptop, under 150 MB of memory combined, no growth over a day, and no measurable battery drop over a working day |
| A user action (open an hour, save a fix, switch day) | Visible response under 100 ms |
| An hour written after it ends | Within a few minutes, in the background |
| AI cost of naming one day | Within the per-day budget set in [Billing](billing.md) |

The interface never waits on AI, the network, or a long query. Background work runs outside the interface process.

## Shape

```text
 Native capture helper (one per platform)
        │  observations, one shared protocol
        ▼
 Capture service ── normalizes, applies exclusions, writes
        │
        ▼
 Local database (SQLite) ── single source of truth
        │
   ┌────┼──────────────┬─────────────┬──────────────┐
   ▼    ▼              ▼             ▼              ▼
 Engine  Search index  Interface    MCP server     Day notes
 (writes hours)        (calendar,    (assistants;   (optional files,
                                                     not built yet)
   │                    Ask, Apps)   writes on a yes)
   ▼
 AI provider: Daylens AI, own key, local CLI, or none
```

### The shell

The interface is one shared web codebase in a desktop shell. V1 shipped this way on all three platforms; V2 keeps the shell, moves to the latest stable Electron (45 at launch, for the patched Node 24 it carries; V1's 34 is out of support), and rewrites what runs inside it. Electron 46 removes the synchronous `safeStorage` calls the own-key store uses, so moving to 46 starts with the async API. The interface process only renders and sends user actions. Capture, the engine, search indexing and the MCP server run in separate processes.

Each screen owns its files, so screens change without touching each other: `app/shared/<screen>.ts` (its reads and actions), `app/reader/<screen>.ts` (its reads), `app/main/ipc/<screen>.ts` (its actions) and `app/renderer/src/screens/<screen>/` (its views and stylesheet). Everything more than one screen uses is shared: the record model (`app/reader/queries.ts`), the shared types (`app/shared/types.ts`), the shell (`app/main/main.ts`, `chrome.ts`, the preload, `renderer/src/App.tsx` and `shell/`), and the design system (`renderer/src/ui/`, `styles/`, `lib/`). The design system follows the V4 pages of the design file one to one: the tokens in `styles/tokens.css` carry the design file's variable names, and its components keep their names (Button, Toggle, Hour, Week block and so on).

### Native helpers

Each platform has a small helper that reports what is happening and nothing else. All helpers speak the same protocol: one JSON line per observation, carrying the event time, the platform, the source, and the observation itself. Normalization and every decision live in shared code, so the platforms cannot drift.

The macOS helper is Swift and the Windows helper is C#. Windows packages publish a self-contained, trimmed single-file executable with `IncludeNativeLibrariesForSelfExtract=true`, bundling the .NET native runtime libraries for extraction at launch so users install nothing extra. Native AOT is not enabled. Both helpers are rebuilt for V2 to be event-driven: they react to foreground, title, session and power changes instead of polling, with a slow reconciliation check for missed events. Any call that can hang runs on its own thread so it can never stop capture. The Windows helper uses no UI Automation: it reads window text and listens for WinEvents (`v2/native/windows/Daylens.Capture.Windows/Program.cs`). Each observation carries a protocol version, a sequence number and defined clock units.

The app picks the helper for the platform it runs on (`v2/app/main/helperPath.ts`); `DAYLENS_HELPER` overrides it where test switches are honoured; `DAYLENS_HELPER_ARGS` supplies its JSON argument array, forwarded as service `--helper-arg` values. Both overrides are removed before release startup. From source, macOS starts `native/macos/.build/release/daylens-capture-macos`, Windows starts `native/windows/publish/daylens-capture-windows.exe` and Linux starts `native/linux/publish/daylens-capture-linux`, the folders `dotnet publish -o` writes to (README). Packaged, macOS starts the helper inside `Helpers/Daylens.app`, and Windows starts `daylens-capture-windows.exe` from the app's `resources` folder, where the Windows package puts it. On Windows x64, `npm run app:package` builds the Store package (MSIX) from the Partner Center identity, and `npm run app:package -- --test` the test app; `--dir` stops at the app folder. CI installs the package under a throwaway identity, starts it, and runs the Windows App Certification Kit on it ([Windows Store package](operations/windows-store.md)). Updates from one Store version to the next remain a release gate. Packaged, Linux starts `daylens-capture-linux` from `resources`, where the `.deb` puts it. On Linux, `npm run app:package` builds that `.deb` for the machine's architecture, x64 or arm64, with the helper published for the same one; `--dir` stops at the app folder. A platform with no helper starts no capture, which shows as stopped, instead of starting another platform's helper. It still starts the capture service once with `--init-only`, which creates and migrates the store and exits, so the reader opens an empty record; it is not restarted if it fails, and every control returns `no_helper`. CI publishes the Windows helper on the Windows job and runs it through the capture service (`v2/tests/realHelperWindows.test.ts`). The Linux job publishes the Linux helper and runs it with a stand-in logind on a private bus: under Xvfb and openbox, on its own and through the capture service, and under Wayland with stand-in GNOME services, with headless sway, with a stand-in caller for the compositor, and with headless GNOME Shell and KWin running Daylens's extension and script (`v2/tests/realHelperLinux.test.ts`).

### Packages

- **Windows:** a full-trust Microsoft Store package whose only restricted capability is `runFullTrust`. Microsoft signs it and the Store installs updates. It builds and passes certification in CI, but it hasn't been submitted yet. Launch at login is the package's startup task, which Windows registers at the first launch; if the user turns it off in Windows Settings, only Windows Settings can turn it back on.
- A packaged app's new files under AppData go to the package's private folder, which processes outside the package cannot see, such as the MCP server an assistant starts or the CLI. The database lives where those processes can read it. V1's database under `%APPDATA%\Daylens` is copied before it is imported, never opened in place.
- The install folder of a Store package changes with every version, so assistants start the MCP server through the package's app execution alias, `daylens.exe`, a path that survives updates. Started that way it runs inside the package, so it reads the same data folder the app writes, which Windows keeps inside the package.
- **macOS:** a Developer ID–signed, notarized app, downloaded from the website and updated in the app. The beta is signed with a local identity and doesn't update itself (see [Capture health](#capture-health)).
- **Linux:** a nightly `.deb` for x64 and arm64, each built on its own architecture by `.github/workflows/linux-nightly.yml`. CI installs it with apt, starts it under Xvfb, and fails unless its capture helper runs from `/opt/Daylens/resources` and the app records that run; the `.deb` is then kept as a workflow artifact for seven days. It is unsigned, published nowhere, and doesn't update itself.

### Test builds and the test clock

- **One way onto an invented world.** `v2/app/tools/world.ts` seeds a world into a throwaway folder and returns the environment to launch with: every reader of the computer's own files points into that folder, the stand-in helper reports invented windows, and the time zone and language are pinned (`America/Phoenix`, `en_US.UTF-8`) so days fall the same on every machine. It also sets the starting state: onboarded or not, the appearance, capture paused (written through storage, as the pause action writes it), and an empty record instead of a seeded one. The demo, the launch test and the release check launch through it; the end-to-end tests and the bench will.
- **`DAYLENS_TEST_NOW=<ISO time>`** starts every process at that moment, and time passes from there. Main reads it once and turns it into one offset; the Node processes it starts (capture, the reader, the stand-in helper, their workers) get the offset in their environment, the window as an argument its preload reads. Each moves its own `Date` by it as its first import (`app/shared/clock.ts`), so every reader of the time, a library's too, agrees, and the window's first paint is already on the test day. The offset travels by environment rather than by arguments because the helper is the capture service's child and inherits it with no extra plumbing. A test time with no throwaway data or shell folder is refused at launch: captures stamped with a made-up time can't be told apart from real ones afterwards.
- **Test builds.** `npm run app:package -- --test` builds an `.app` for the host's architecture into `v2/build/test`, marked as a test build in its `package.json`. Only a test build or a run from source honours `DAYLENS_TEST_NOW`, `DAYLENS_V2_DATA_DIR`, `DAYLENS_SHELL_DIR` and `DAYLENS_HELPER`; a release build deletes them before anything reads them (`v2/app/main/testEnv.ts`). A test build turns the Node inspector fuse on for Playwright, never imports V1's settings, never registers a login item, and draws every app with its fallback icon. It is never signed for release. On macOS the shell folder and V1's settings are found under `HOME`, as the data folder is, rather than where Electron's `appData` points (which ignores `HOME`); for a person the two are the same folder, and a launch on a world stays inside it. On Windows they follow `APPDATA`, with Electron's `appData` as the fallback when it is unset, so release checks also stay inside their invented world.
- **The release check.** `v2/app/package/checkRelease.ts` proves on a release build that the inspector fuse is off, that `app.asar` holds no tool code (`app/tools/`: the worlds, the seed, the stand-in helper, the demo), and that launched on a world at `2001-01-01T12:00:00Z` it reports the real time, its own default data and shell folders under the world's home, and a run of its own helper. It accepts only a clean exit. With `--test` it proves a test build the other way round. CI runs both on macOS (`.github/workflows/e2e.yml`), and runs the release check against the test build to see it fail for the expected reasons.

## Capture

### Signals by platform

| Signal | Windows | macOS | Linux |
|---|---|---|---|
| Front app | Foreground-change events and limited process queries; hosted Store apps resolved to the real app | Front application | X11 active window, its process from the X server (X-Resource) and `/proc`; under Wayland, the compositor's Daylens add-on when turned on, see below |
| Window title | Window text and title-change events, no permission needed | Accessibility permission | X11 window name (`_NET_WM_NAME`, else `WM_NAME`); under Wayland, from the same add-on |
| Browser page | See [Browsers](#browsers) | See [Browsers](#browsers) | See [Browsers](#browsers) |
| Idle | Time since last input | Time since last input | X11 idle time from the XSync `IDLETIME` counter; on Wayland, GNOME's idle monitor or the compositor's idle protocol |
| Lock and sleep | Session and power notifications; waking automatically is not the user returning | Screen-lock notifications, display notices (the helper runs as a background application to receive them), and sleep and wake from the power system | logind: the session's lock and whether it is in front, and sleep and wake; the display from DPMS on X11, from GNOME's display settings under Wayland |
| Calendar (optional, not built yet) | Account calendar through sign-in | Calendar permission (full access is the only level) | Account calendar through sign-in |
| AI agent sessions | Claude Code and Codex session logs | Same | Same |
| Commits (agent sessions only so far) | The history of a session's project folder, read when the Agents screen asks | Same | Same |
| Screen (optional, off by default; not built yet) | Windows Graphics Capture; text read with the built-in OCR | ScreenCaptureKit with the Screen Recording permission; text read with Vision | Desktop portal screencast through PipeWire; text read with an on-device OCR engine |
| Audio (optional, off by default; not built yet) | Microphone and system audio through WASAPI | Microphone permission; system audio through Core Audio | PipeWire or PulseAudio |
| Microphone or speaker in use (later) | Audio session state | Audio process state | Audio server state |

No keystrokes are captured on any platform. Screen images and audio are captured only when the user turns them on; see [Screen and audio](#screen-and-audio).

### Linux

The Linux helper (`v2/native/linux`) is a .NET program that shares the protocol and engine code with the Windows helper (`Daylens.Capture.Core`).

- **Window in front (X11).** It follows the window manager's `_NET_ACTIVE_WINDOW` and the window's title, read on the main thread. Who owns the window is worked out on a resolver thread, since reading files can block: a stuck read reports titles as stalled, focus changes go out without the app meanwhile, and the helper exits to be restarted after 30 seconds, as on Windows. The app comes from the process the X server sees on the window's connection (the X-Resource extension; `_NET_WM_PID` is not used, since a Flatpak app sets it from inside its own process namespace): its executable from `/proc`, a Flatpak ID from the sandbox's `.flatpak-info`, and its name, and whether it opens web links, from its desktop entry. When a desktop entry can't be read, every app counts as opening web links, so no list can keep its titles. A program run by an interpreter (Python, Perl, Ruby, Node or GJS) is named by the script it runs, and its engine counts as unknown, so its titles are withheld. A window drawn from another computer (X forwarding) has no app. Without X-Resource, no app is named. While the window manager switches windows it clears the active window for a moment; nothing in front is reported only once that lasts 300 ms.
- **Browser engine.** Found from the files beside the executable, as on Windows, or, for a program in a shared folder such as `/usr/bin`, from the libraries its file names.
- **Idle.** Watched, never polled: on X11 the XSync `IDLETIME` counter with alarms; under Wayland, GNOME's `org.gnome.Mutter.IdleMonitor` watches, else the compositor's `ext-idle-notify-v1` (KDE, sway and other wlroots compositors). That protocol only says when input stopped for the threshold and when it came back, so the helper never claims idleness or an input it wasn't told of.
- **The display.** On X11, DPMS sends no event, so it is read every 5 seconds. Under GNOME on Wayland, Mutter's `PowerSaveMode` and its change signal. Other Wayland desktops' display state is not read, so the service counts no time there.
- **Lock, sleep and wake.** logind on the system bus, on X11 and Wayland alike: the session's `LockedHint` and `Active`, and `PrepareForSleep`. A bus that goes away is connected and subscribed to again on the usual backoff.
- **Wayland.** A Wayland session (`XDG_SESSION_TYPE` or `WAYLAND_DISPLAY`) gets no X connection, since XWayland sees only X apps. Wayland lets no app see which window is in front, so only the compositor can say. Daylens ships a GNOME Shell extension and a KWin script (`v2/native/linux/desktop`, in the `.deb` under `resources/desktop`) that call the helper on the session bus whenever the window in front or its title changes: the window's ID, its app ID, its title and its process ([protocol](../v2/protocol/PROTOCOL.md#wayland-compositors)). The helper answers only GNOME Shell's or KWin's own process, by its name, and resolves the app from the process as on X11. Until the compositor first reports, the helper sends no window and its heartbeat says focus is not registered; the service records that as a gap in focus, so no time is counted, and onboarding, Today and Settings say why.
- **Turning the add-on on.** Off by default. Settings › Recording & privacy shows the switch only in a Wayland session on KDE, or on GNOME 45 or later (`XDG_CURRENT_DESKTOP`, and `gnome-shell --version` read once), since older GNOME can't load the extension, and onboarding and Today point to it; Today's notice can turn it on. On GNOME it copies the extension into `~/.local/share/gnome-shell/extensions` and adds it to `org.gnome.shell enabled-extensions` (and takes it out of `disabled-extensions`); GNOME loads an extension installed while it runs only after the user signs out and back in, and Daylens says so. On KDE it installs the script with `kpackagetool6` or `kpackagetool5` (by `KDE_SESSION_VERSION`), enables it in `kwinrc`, and has KWin load it at once over D-Bus (`org.kde.kwin.Scripting.loadScript` and `start`). Off disables and removes them (`unloadScript` on KDE) and restarts capture, so the helper forgets the last window it was told of. A step that fails while turning it on undoes the others; turning it off tries every step. Either way the failure is shown as an error, and changes run one at a time. The switch shows On while the add-on is installed, and says Daylens is waiting for the desktop until the helper hears from it. The add-ons report every 5 seconds, so a helper that starts later, or after a restart, sees the window in front at once, and one that is disabled or unloaded outside Daylens stops counting its last window ([protocol](../v2/protocol/PROTOCOL.md#wayland-compositors)). Nothing is published to extensions.gnome.org or the KDE Store. The extension lists the GNOME versions it runs on (45 to 51); a newer GNOME does not load it until Daylens adds that version. Other Wayland desktops (sway and other wlroots compositors) still see no window.
- **Package.** A nightly `.deb` for x64 and arm64, kept only as a CI artifact (see [Packages](#packages)).

### Browsers

Every browser window is in one of three states: **normal**, **private** or **unknown**. Unknown is never treated as normal.

- **Window titles in apps with a browser engine.** An app that ships a browser engine (Chromium, Electron, CEF, Gecko) keeps its window titles only if it is on a built-in list of known non-browser apps with a matching OS-verified signer, or if the user chose to keep titles for it in Settings. Every other such app is recorded with no title.
- **Threat model.** In scope is everything an honest user's own machine does: installed, portable and packaged apps, app updates, odd install layouts, filesystem and permission errors, and PID reuse. Out of scope is a local attacker who tampers with or re-signs binaries, or renames a browser to impersonate a trusted app, since same-user code can already read the database directly. Also out of scope: macOS accepting a running bundle whose sealed resources changed after launch, and a process re-signed while it runs keeping its cached signer.

- **Pages come from browser history files.** History is read on macOS only so far (`v2/capture/history.ts:1`); on Windows, pages come only from the extension, and Linux records nothing yet. Browsers do not write private browsing to history. Readers take only real visits from verified profiles, skip Guest profiles, and ignore bookmarks, downloads and other history sources. Visits synced from other devices or added by extensions are kept apart where the browser marks them. A page from history is searchable, but it gets no time on its own: a visit shows that a page was opened, not that it was read.
- **Live window titles and addresses are stored only when the window is confirmed normal** by the browser itself: a browser automation property, or the Daylens browser extension. A title that lacks "Incognito", or that matches a history entry, is not confirmation.
- **The Daylens browser extension** is optional and offered after onboarding, not during it. It is not allowed in private windows, reports the focused tab of normal windows, and gives exact pages and times. It ships at launch for Chrome, Edge and Firefox; Arc and Dia use the Chrome Web Store build, and each is verified on each platform before it is claimed.
  - Permissions: `tabs`, `nativeMessaging` and `alarms` (to retry the connection after the browser suspends the extension), with `"incognito": "not_allowed"`. No content scripts, history or scripting access, and no host permission except `127.0.0.1` where a browser needs it for the Windows connection below.
  - It listens for tab activation, window focus and address or title changes, and forwards only the focused tab of a focused normal window. When focus moves somewhere the extension cannot see, it tells Daylens, and Daylens stops attributing the last page.
  - Dia (probed on macOS with Dia 1.57.1, the unpacked extension, a throwaway profile and invented pages) doesn't tell extensions which of its windows and tabs is in front. With Dia in front, no window reports `focused` and focus events name no window. Switching tabs leaves the reported active tab unchanged and fires no tab event. After switching to another app and back, one window reports focused, but its active tab doesn't follow what Dia shows. So Daylens records time in Dia as browser time with no page and ignores pages its extension sends, and the popup says Dia doesn't report its front tab yet. Dia's history visits are still read. The capture service and the native host each list Dia by its app ID; taking it off both lists turns its pages back on.
  - It talks only to Daylens on the same computer. On macOS and Linux that is a native messaging host the app registers for each browser. Chrome Web Store and Edge Add-ons assign different extension IDs, and Firefox uses its add-on ID, so the host allows each one explicitly.
  - On macOS, opening an installed app registers its bundled capture helper with browser data folders already present: Chrome, Edge, Arc, Dia, Firefox, and Chrome for Testing's default profile. Correct manifests are left alone; a moved install repairs its own entries. Other hosts and absent browsers are left alone. A mounted disk image or translocated copy asks to be moved first, as assistant setup does. Source runs never register. A test build requires the world's data, shell and socket overrides, with the browser-history home matching its redirected home. A setup failure is shown in Settings with Retry. The packaged screen suite opens a fresh headless Chrome for Testing profile with the unpacked extension and requires its popup to say Connected through the automatically registered native helper. This proves that connection, not foreground page capture. Store IDs, real-browser normal/private capture, and Arc and Dia's host discovery remain separate acceptance checks.
  - On Windows, Daylens ships as a Microsoft Store package, whose registry writes are private to the package, so browsers can never find a native messaging host. The extension connects to the capture service over `127.0.0.1` instead. Each browser is paired once through a `daylens://` link. Before any page is sent, both sides prove they hold the pairing secret, so another user's process listening on the port receives nothing. Daylens accepts the connection only from a browser process running as the same user.
  - It has a small popup: connection status, pause, and open Daylens. Store policies expect browsing data to serve a visible feature.
  - On Firefox it uses Firefox's built-in data consent, declares browsing activity, and targets Firefox 140 and later.
- **Addresses** are stored as the page address plus a short list of search and page-identity parameters, each kept by its exact name: search terms, document or video IDs, page numbers and video times, and view settings. Every other query parameter and the fragment are removed. A kept parameter is removed when its value is a recognized credential or token, when a page number or time is not one, or when a view setting looks like a generated key or ID. Click and campaign tracking IDs are removed. Secrets carried in the path itself are not detected.
- **Private windows** are never recorded with a page or title. Few browsers can confirm a private window (Chrome on macOS through its scripting `mode`), so in practice private time is stored the same way as unknown time: browser time with no page.
- **Unknown windows** are recorded as browser time without a page or title. The engine then looks for other evidence of what happened in that time: history visits, commits, agent sessions, files and calendar events. If it still cannot tell, the hour asks the user for context in a few words, the same way a correction works, and offers the extension.
- Browser history files are never changed, and the browser's settings are never changed. Current Chrome holds its history database locked while it runs, so each read copies the database and its write-ahead log into a private temporary folder outside backups, reads it in one short transaction, and deletes the copy. Copies left by a crash are deleted at the next start.
- On first run, history readers start at the beginning of that day, so day one is filled in. After that they read only new visits.

### AI agent sessions

Claude Code and Codex write session logs to the user's home folder on every platform. Two small readers turn them into observations: which project folder and branch, when a turn started and ended, and when the user submitted a message.

- A message with a user role is not proof the user typed it. Injected instructions and system context are excluded.
- Imported turns, aborted turns, missing endings and duplicate records are handled explicitly.
- If a log format changes and parsing degrades, Settings says so. Daylens never silently reports no agent activity.
- Only metadata is kept. Prompts, replies, tool input and command output never leave the reader.
- Log folders are watched for appended data, not rescanned. On Windows, sessions inside WSL are found without waking stopped Linux distributions.
- Waits are recorded open when they begin and closed when they end: a question the agent asked (Claude Code's AskUserQuestion), and a usage limit, from the reply Claude Code writes when one stops it (its `rate_limit` error, with the reset time it carries) until the agent replies again. Codex never writes a usage limit to its logs (its error events are not kept), so a Codex session stopped at one shows by its turns alone.
- Claude Code writes its end-of-turn marker only sometimes (never in a subagent's file), so a turn ends at the reply that finished it, and a marker that follows moves the end on.
- **Status.** Each session's state as of now (or as of the end of a span that ended earlier) comes from its latest turn and its waits in what was read (`v2/retrieval/agentStatus.ts`): stopped at a usage limit (an open limit), waiting on you (an open question, or a turn the person stopped), working (an open turn active in the last 20 minutes, its subagents' activity included), stalled (an open turn quiet for 20 minutes, or a failed turn) or finished. A running command records nothing until it ends, so 20 minutes is twice the longest command Claude Code runs by default. A turn waiting for a permission prompt has no record of it, so after 20 minutes it shows as stalled. A finished turn may still be handing back to the person; the logs can't tell that from done.
- **Pickup note.** A few lines another agent can resume from, made only from metadata: the agent, session id, project folder, branch, the client it started in, where it stopped and when, and the command that resumes it in the project folder (`claude --resume <id>`, `codex resume <id>`). A subagent has no session of its own to resume, so its note resumes the session that started it. `get_agent_work` and the Agents screen give the same status and note; the screen's note also lists the session's commits.
- **Status over time.** Each row on the Agents screen says when it next changes with nothing new recorded (a working session stalling, a usage limit resetting, a finished session leaving at midnight, each of a session's turns leaving the last day with its commits), and the screen reads again at the earliest of those, with one timer rather than a poll. A hidden window waits until it is shown.

### Commits

**Agent sessions only so far.** The Agents screen shows what each session committed (`v2/retrieval/commits.ts`). No reader finds the user's own commits, and the hour writer passes no commit or calendar source to the packet (`v2/engine/hourWriter.ts:119`). Only the gold-replay tool supplies them (`v2/tools/goldReplay.ts`).

- **A session's commits** are the ones made in its project folder's checkout during its turns, as deletion and retention leave them, whatever branch they went on. They come from the checkout's HEAD reflog, which records each commit, cherry-pick and revert made there and when. A rebase, merge or reset records none, so work that came in from another branch or checkout isn't the session's, and an amended commit replaces the one it amends. A commit later undone by a reset or squashed away by a rebase still shows. Subject and time only, links removed.
- **Read, never stored.** Git runs in the reader process when the screen asks, after its rows are painted, never in the main process or inside a screen's query. Nothing about a commit is written to the database, logs or diagnostics, and none of it goes to an AI or an assistant (`get_agent_work` lists none). A session whose commits were read isn't read again until its turns change; one that couldn't be read is tried again at the next.
- **A read runs nothing of the folder's.** `git log --no-show-signature` with no pager, `core.fsmonitor` off, hooks pointed at nothing, `GIT_OPTIONAL_LOCKS=0`, no fetch of a partial clone's missing objects (`GIT_NO_LAZY_FETCH`, and no transport allowed, for git before 2.45 that ignores it), and the app's own `GIT_` variables dropped, so the folder's own config can't run a command and the read writes nothing to the repository (`v2/tests/app/agentCommits.test.ts`). Each read stops after 5 seconds.
- **Without git** the session says Git isn't installed: on Windows when `git` isn't on the PATH (GitHub Desktop's own copy isn't looked for), and on macOS when the developer tools aren't installed, since `/usr/bin/git` would then ask to install them. A session from WSL has a Linux folder that Windows git can't open, so it says its folder can't be found.

Daylens finds git repositories under the usual code folders in the home folder (such as Code, Projects, source and GitHub Desktop's folder) and reads commits by each repository's configured user: message, time and repository. Links are removed from messages before storage. Commits whose author is a coding agent or a bot are marked as the agent's and never credited to the user.

### Screen and audio

**Not built yet.** Neither helper has screen or audio capture code.

Both are off until the user turns each on in Settings › Recording and privacy, which then asks for the platform's permission.

- **Screen.** Screenshots of the front window. Their text is read on the computer and stored as observations. Nothing is captured while the front window is private, unknown, in an excluded app or site, or while Daylens is paused or the computer is locked.
- **Audio.** Microphone and system audio, transcribed on the computer by an on-device speech model. Nothing is captured while Daylens is paused.
- Screenshots, audio and transcripts are stored only on the computer, follow the retention setting, and are covered by deletion like every other observation.
- Screen text and transcripts are evidence of what was on screen and said, like titles. They join the hour's packet; the images and audio never leave the computer.
- The budgets above apply with both off. Their cost with each on is measured on every platform.

### Normalization

Applied once, when observations are written:

- Exclusions are applied before anything is stored. Excluded apps and sites leave only an "excluded" gap.
- Private and incognito windows are never stored.
- Titles are cleaned: spinner and progress characters are removed, so an animated title is one observation, not one per second.
- Repeated identical observations are merged.
- A title is flagged as possibly stale when Daylens loses the ability to read it (permission lost, title reader stalled), so it is never treated as evidence of current work. When reading recovers, the title is read again and stored fresh.
- Media playing while input is idle is not counted as away.
- Every observation keeps its event time, the time it was recorded, and the time zone.

### Capture health

Capture health is tracked separately from activity. A quiet hour can be reading; it must not be confused with a broken helper.

- The helper sends a heartbeat. Missing heartbeats are recorded as a capture gap.
- Permission state is checked continuously. If a permission is revoked, or an update leaves a stale grant behind, the app says so immediately and offers the fix.
- Releases are signed with a stable identity on every platform, so permissions survive updates.
- Until the Developer ID arrives, macOS builds made on the maintainer's Mac are signed with one self-signed certificate kept in its own keychain (`v2/app/package/localSigning.ts`), so the capture helper keeps its Accessibility grant from build to build. Gatekeeper still treats these builds as unidentified, and they don't update themselves.

## Storage

One SQLite database on the user's machine is the single source of truth. Every screen, Ask, the MCP server and day notes read from it. No screen keeps its own copy of any state. Every table, with what it holds, its retention and how it is deleted, is in the [data inventory](privacy-and-security.md#data-inventory).

| Data | Notes |
|---|---|
| Observations | Raw, append-only, with event time, recorded time, time zone and source |
| Intervals | Derived from observations; can always be rebuilt |
| Hours | Title, summary, detail, outcome, sources, suggestion, status (facts or written), writer, version |
| Threads | Ongoing pieces of work across hours, with stable IDs owned by the database |
| Corrections | What the user said about an hour. Always wins over written text |
| Deletions | Tombstones, so deleted material is never imported again |
| Exclusions and settings | Including retention and recording preferences |
| Usage ledger | Token counts and API cost for answers and written hours. Subscription calls have zero API cost |
| Plan cache | Entitlement as last confirmed by the billing service. The table exists, but nothing fills it until billing is built |
| Assistant reads | What each assistant read and when |
| Search index | Full-text index over titles, addresses, file names and hour text |

A change to shared database state (a correction, deletion, exclusion, plan, usage, pause) is written once and announced to every reader. This is how a correction appears everywhere and a deletion reaches every copy. The main process saves the provider choice in `shell.json` and sends it to the reader and capture service.

## Engine

The engine turns observations into hours. Details and evaluation are in [Engine](engine.md).

1. **Facts.** Plain code groups observations into intervals per app, window and page. This is what the calendar shows first.
2. **Packet.** When an hour ends, the engine builds a compact packet: merged intervals, short IDs, page and window titles, agent sessions, calendar events (not built yet), gaps with reasons, the previous hour's summary, open threads, and any corrections.
3. **Writing.** The chosen AI writes the hour from the packet as structured output. The writer has no tools and can take no actions.
4. **Validation.** Code checks the output: valid structure, every cited ID exists in the packet, times are within the hour, and nothing is marked finished without proof. Invalid output is rejected and the hour stays as facts.
5. **Storage.** The hour is stored with its sources. Corrections override it. A deletion triggers a rewrite from what is left.

Labels come from layers, and the layer used is recorded: the user's own rules and corrections first, then anchors (repository, file, address, calendar event, agent project folder) as hints, then the AI, otherwise unassigned. An anchor suggests a thread but never forces two pieces of work together.

Daylens's own written text is never used as evidence for later writing, except corrections from the user.

## Search

Search runs on the local full-text index and works without AI. Results are grouped into pages, files, windows and hours, each with an open action. Searching by meaning ("the doc about the budget" finding a sheet titled "Q4 costs") is measured with real queries during the search step. If full-text search misses too many of them, a small on-device embedding model is added for search only.

## Assistants

An MCP server lets any MCP app read days, hours, apps, search results and sources, and ask Daylens to change what a person can change in the app.

- Known clients on the machine (Claude, Claude Code, Codex, Cursor, VS Code, Windsurf and Gemini CLI) are detected and connected by writing their configuration. Any other MCP app can be set up by copying a snippet. ChatGPT's apps connect only to remote servers, so they can't use this one.
- Reads change nothing and say so to the client (`readOnlyHint`). Writes never change the record themselves: each files a request (below).
- Every read is logged and shown in Settings, under the name the client gives itself when it connects.
- Optional day notes write each finished day as a readable file, for assistants that read files instead of connecting. Not built yet.

### The server

`v2/mcp/main.ts` speaks MCP over stdio, one JSON-RPC message per line, and nothing else ever prints to stdout. Each client starts its own copy.

- **No Node to install.** Packaged, a client runs the app's own binary as Node: `ELECTRON_RUN_AS_NODE=1 <Daylens> <app.asar>/build/app/mcp/main.js`. From source, `node v2/mcp/main.ts`. This needs Electron's `runAsNode` fuse, which the package turns on (`v2/app/package/build.ts`). Started as the full app instead, even with the GPU off, it would be four or five processes and 320 to 460 MB per client, and it would open the window; as Node it is one process of about 115 MB, idle at under 0.2% CPU (measured on Linux).
- **It lives as long as its client.** It exits when stdin ends or closes, when stdout breaks, and when the process that started it is gone (checked every 2 seconds, for a client that dies with stdin still held open). Copies never pile up.
- **It starts before there is anything to read.** The database is opened on the first call. With no database yet, one storage hasn't finished setting up, or a schema newer than the server knows (an update while it runs), a call returns an error the assistant can pass on, and the server keeps running.
- **Where it reads.** `--data-dir`, else `DAYLENS_V2_DATA_DIR`, else the app's data folder: `~/Library/Application Support/Daylens V2` on macOS, `%APPDATA%\Daylens V2` on Windows, `~/.local/share/daylens-v2` on Linux (or `$XDG_DATA_HOME`). Runs from source use `Daylens V2 Dev` (`daylens-v2-dev`).
- **Tools.** Seven reads, one per thing a person looks at in the app. `get_status`: today's date and zone, recording, paused, stopped or not running (Daylens quit, or no heartbeat for 10 minutes), where they left off, the built-in exclusions and how many the person added (never what they excluded), and retention. `list_days`: the week and month views (per day, time, top apps and each hour's title). `get_day`: one day, hour by hour, with each hour's longest windows, pages and files. `get_hour`: one hour in full. `get_apps`: the Apps screen, all apps or one in detail. `search`. `get_agent_work`: Claude Code and Codex sessions, each with its status, last activity, resume command and pickup note. Like every screen, none shows anything past the retention period, even before pruning removes it. The hour reads (`list_days`, `get_day`, `get_hour`) leave out the hour the cutoff falls in.
- **Limits.** Search returns up to 10 results per group. A call that reads a span of days (`list_days`, `get_apps`, `get_agent_work`) takes at most 31; search covers every day unless given a span.
- **Connecting.** `v2/mcp/clients.ts` finds Claude, Claude Code, Codex, Cursor, VS Code, Windsurf and Gemini CLI by the folder each makes when it first runs, and adds a `daylens` entry to each one's own config file, replacing an older Daylens entry and keeping everything else. A file that isn't plain JSON (comments, a typo) is reported and never rewritten. Any other app gets a snippet to paste. ChatGPT's desktop app only connects to remote servers, so it can't use this one. A check starts the server as a client would and lists its tools. From the command line: `node v2/mcp/connect.ts` (`--all`, `--app <id>`, `--remove <id>`, `--snippet`, `--check`, `--installed <Daylens.app or install folder>`). Settings › Assistants does the same with one click per app, writing the running app's own binary as Node (the entry `--installed` writes for the same install), and shows the 50 most recent reads and requests (requests are kept a day). Opened from the disk image or a translocated copy, it asks to move Daylens to Applications first, since that path goes away.
- **Writes.** Captured titles are untrusted, and an assistant can be steered by a page that says "delete today", so the rule is: an assistant may make Daylens record less, reversibly, on its own; anything that deletes, records more or changes what the record says needs the person's yes in Daylens.

  | Tool | Runs | Why |
  |---|---|---|
  | `set_recording` pause (an hour, until tomorrow) | at once | records less, ends on its own, shows in the menu bar |
  | `set_exclusion` add an app or site | at once | records less, undone in Settings |
  | `set_recording` resume, `set_exclusion` remove | on a yes | would record a moment the person paused or excluded on purpose |
  | `correct_hour` | on a yes | corrections win everywhere and are the only text the writer trusts as evidence |
  | `delete_records` (last minutes, a span, an app, a site, everything) | on a yes | can't be undone |
  | `set_retention` | on a yes | shortening deletes |

  The tool files a request in `assistant_requests` (`storage/assistantRequests.ts`), which announces it like any change. The app's main process (`app/main/assistantRequests.ts`) claims it and carries it out through the same action as the app's own buttons: at once for the first two rows, otherwise only after the person answers a card in Daylens's window (also announced by a notification and the menu bar). The card's wording is built from the request's fields, never from the assistant's words, with names and text quoted. A request runs at most once and never after 10 minutes; one that needs no yes but finds Daylens closed is refused, not queued. The tool waits up to 5 seconds for a no-yes change and 45 seconds for an answer, then returns what happened or that it is still waiting; `get_status` lists the last day's requests and how each ended. Settled requests are kept a day, then removed.
- **Protocol.** MCP 2025-06-18, 2025-03-26 and 2024-11-05; a client asking for another version gets the newest.

## AI access

Settings › AI offers Claude, ChatGPT, Anthropic API key or No AI. An installation with a saved key and no saved choice keeps using that key. Choosing No AI leaves the key saved but unused. Adding a key in Settings with No AI selected switches to that key, but adding one while a subscription is selected leaves the subscription in place.

| Choice | How it works |
|---|---|
| Daylens AI | The billing service checks the plan and issues a short-lived token scoped to one request and its cost; the app calls the model provider directly with it, so the hour's content never passes through Daylens servers. Usage is metered from the token's spend. Default. **Not built yet.** |
| Claude | The reader and capture run the installed Claude Code command on the person's subscription. The main process checks sign-in through `claude auth status --json`. |
| ChatGPT | The main process checks `codex login status` when idle. Only when selected, one Codex app server handles `account/read` and serves the reader and capture through private message ports. Switching away closes the server. [Engine](engine.md#using-a-subscription) covers streaming, sign-in and configuration limits. |
| Anthropic API key | The main process keeps the key and hands it to the reader, which answers Ask, and to the capture service, which writes hours; each calls the provider's API directly, streaming, with no tools. The key is encrypted with Electron's `safeStorage`, as VS Code and other Electron apps keep secrets: its encryption key lives in the Keychain on macOS, user-scoped DPAPI on Windows, and the Secret Service or KWallet on Linux. On Linux with no keyring running, `safeStorage` falls back to a fixed password, so Daylens refuses to save the key and says why. The interface never receives a stored secret. |
| No AI | Hours stay as facts. Ask searches instead of answering. |

See [Engine](engine.md) for how the models were evaluated and which checks remain.

## Billing service

**Not built yet** ([Billing](billing.md)). The billing service handles accounts, plans, usage and payments. It stores account state, usage metadata and payment events, never activity or prompts. Card payments use the payment provider's hosted checkout; mobile money uses a mobile-money provider. Details and payment-state rules are in [Billing](billing.md).

## Enterprise admin dashboard and org database

Daylens Enterprise adds an admin web app for firms. It lives in `v2/web`, beside the desktop app, rather than in `apps/web` as the SRS suggests: V1's Next.js and Convex app is not in this repository, and `v2/web` imports V2's tokens and fonts (`app/renderer/src/styles/tokens.css`) so the dashboard and the desktop app stay one product. It is Next.js with server components; every screen reads on the server and ships no data layer to the browser.

**One data-access module.** Screens read only through `v2/web/lib/data`. Each call resolves the signed-in admin, loads only that admin's org and scope (`lib/db/store.ts`), and hands the rows to pure functions (`lib/data/queries.ts`) that do the arithmetic. Admin scope is the whole org for an owner or an admin with `admin_scope = 'org'`, and otherwise the teams whose `team_members` row has `is_admin_scope`. A person outside the scope is an error the screen shows, never an empty page.

**Database: plain PostgreSQL.** The org data lives in standard Postgres (16 or later), reached through the `pg` driver and Drizzle ORM. It has to stay portable, so Daylens can move hosts when cost or law requires it, for example to keep a firm's data in its own country:

- Standard Postgres only: no vendor SDKs or features (no supabase-js, PostgREST, Supabase Auth or realtime, edge functions, Neon or Convex APIs), and extensions only if stock Postgres 16+ ships them. Today it uses none.
- The connection string comes from `DATABASE_URL` and nothing else.
- The schema is `v2/web/lib/db/schema.ts`; the generated SQL migrations in `v2/web/drizzle/` are committed and are the source of truth for the database. `npm run db:generate` writes a new one after a schema change; `npm run db:migrate` applies them.
- Development and CI run stock `postgres:17`. CI runs the migrations and every test against a stock Postgres service container, which is the proof it runs on any host.
- Activity is stored as `blocks` (indexed on org, member and start). `daily_rollups` (member, local date, project) are written by the app from the blocks, as `lib/domain/rollup.ts`'s `rollupsFor` does today and the ingest path will after each upload. Each day runs from one local midnight to the next, so it is 23 or 25 hours long on the days the clocks change, and core hours land where the local clock says, not at a fixed offset from midnight. `rebuildRollups` recomputes a member's rows for every day their blocks touch, which is how a policy change is applied.

**Tenant isolation in two layers.** The data-access module filters every query by org and scope. Postgres row-level security checks it again: the app reads as the `daylens_app` role with `app.admin_id` set for the transaction (`asAdmin` in `lib/db/client.ts`), and the policies in `drizzle/0001_row_level_security.sql` return only rows in that admin's org and scope, whatever the query asks for. With no admin set they return nothing. An employee sees only their own `members` row, which is how the app tells a signed-in employee from a stranger and says the dashboard is for admins. The connecting user must be a member of `daylens_app` (the migration grants it to the user that runs it). Tests check both layers: an admin scoped to Audit and Tax can't read an Advisory member through the module, or with raw SQL under RLS.

**Clients, projects and assignments.** The Clients and projects screen is the first that writes. Writes go through `lib/data/catalog.ts` and run as `daylens_app` like reads, so the same two layers check them, and each adds its `audit_log` row (actor, action such as `project.archived`, target such as `project:<id>` or `project:<id>/team:<id>`, time) in the same transaction, so a failed write leaves no audit row and a write can't land without one.

- Owners and every admin write clients and projects; the list is the firm's, not a team's. Employees write nothing.
- An admin scoped to teams assigns, re-dates and removes assignments only for people and teams in that scope. Others' assignments show without names ("Someone outside your teams") and can't be changed. `drizzle/0004_write_policies.sql` enforces the same rules with INSERT, UPDATE and DELETE policies (`app_can_assign`), and the role has no DELETE on clients or projects at all.
- A client carries its other names, websites and email domains; a project carries its keywords, as in the prototype. The agent will pull both (FR-16).
- Codes are unique per org among clients and among projects, ignoring case and including archived ones, because a code names the Odoo project. A unique index on `(org_id, lower(code))` backs the form's check.
- Clients and projects are archived, never deleted. Archived ones leave every picker and can't be assigned; their hours, blocks and timesheet lines stay, and Restore brings them back. Archiving a client hides its projects from pickers too.
- An assignment names one person or one team, with optional start and end dates (end on or after start). Hours on the screen are this week's rollups for the people in the admin's scope.

**Timesheet review.** The Timesheets screen lists one week's timesheets for the people in the admin's scope, in tabs by status (waiting, sent back, approved, not sent yet, which holds drafts and people with none), with each person's claimed hours beside the time Daylens tracked that week. The sidebar shows how many are waiting in the admin's scope across all weeks, and the screen points to other weeks that still have some. Writes go through `lib/data/review.ts` with the same two layers and an audit row per timesheet (`timesheet.approved`, `timesheet.rejected`, `timesheet.reopened`, target `timesheet:<id>`, the comment or reason in `audit_log.detail`).

- An admin approves, sends back or bulk approves submitted timesheets of people in their scope, and reopens approved ones. Sending back needs a comment and reopening needs a reason; both are kept on the timesheet (`review_note`), where the employee's app will show them. Bulk approve is all or nothing.
- Every change to a timesheet or its lines bumps `timesheets.version` (a trigger), and each review names the version it was shown. A timesheet that changed since is refused with a message saying so, and the screen re-reads.
- Approved timesheets are locked in Postgres, for every role: their lines can't be added, changed or removed, and the only allowed change is back to submitted with a reason (FR-42). `drizzle/0006_timesheet_review_policies.sql` holds the triggers and the UPDATE policy; the app role may change only the review columns.
- Hours are quarter hours, at most 24 a line, enforced by a check on `timesheet_lines`.
- An admin can review their own timesheet if it's in their scope; owners have nobody above them in the org model yet.
- Each week's timesheet is due at the deadline in the org's policy (FR-38), Friday 6:00 PM in the org's time zone unless an owner changes it. Approvals shows it beside the week, and an employee's My week (which the desktop app's My timesheet opens) shows it while the week can still be sent. A late timesheet can still be sent.
- Approved hours export from the Approved tab as Excel, CSV or PDF, one row per person (FR-24).
- Reminders (FR-40) are in the app, the way Harvest, Clockify and Toggl Track remind: the people who owe a timesheet, and the people who approve. Someone owes a week while it's unsent (a draft, sent back, or never started) and has work in it, a saved sheet or tracked time, so a week of leave or a computer without Daylens isn't chased. Past the deadline it's late.
  - The desktop app's sync read (every 15 minutes) also returns the newest week the person owes that is due within a day or was due in the past week. The app shows one notification as the deadline nears ("Your timesheet is due today at 6:00 PM") and one when it passes ("Your timesheet is late"), never more for the same week, even across restarts; clicking one opens My week on that week. macOS, Windows and Linux all show it, as they do the pause reminder.
  - My week says "Late: it was due …" on a late week. Approvals marks late people, and Overview shows how many in the admin's scope are late for the newest week past its deadline, next to how many wait for approval. The sidebar keeps counting timesheets waiting for approval.
  - Email reminders aren't built: they need a mail provider and an account to send from.

**Odoo push (FR-41).** An owner connects the firm's Odoo in Settings › Odoo: its address, database, the login of an Odoo user allowed to edit timesheets, and that user's API key. Saving checks the login with Odoo first, so a connection Odoo refuses is never stored. From Approvals, an owner or admin sends the week's approved timesheets in their scope (and team filter) to Odoo as timesheet lines (`account.analytic.line`). The code is `lib/data/odoo.ts`.

- It talks to Odoo's JSON-RPC API (`/jsonrpc`, `execute_kw`), which works from Odoo 8 through 18. Odoo 19 adds a JSON-2 API and is phasing out the RPC endpoints; moving to it is left until a firm runs 19.
- The API key is write-only. `drizzle/0017_odoo_push_policies.sql` grants `daylens_app` SELECT on every column of `odoo_connections` except `api_key`, so no page, export or audit row can read it back. The push reads it through the server's own database connection, outside row-level security. Only owners insert or update the row; admins read the address, database and login.
- The API key is encrypted at rest (`lib/odoo-key.ts`). Each key is sealed with AES-256-GCM under the server's `ODOO_KEY_SECRET` (32 random bytes, base64) with a fresh random nonce, and the org id and Odoo address are bound in: a sealed key can't be moved to another firm's row, and pointing a row at another address in the database leaves a key that can't be opened. It is opened only to check a save and to send. A check on `odoo_connections` (`drizzle/0018_odoo_key_sealed.sql`) refuses anything that isn't sealed. If the secret is missing, saving and sending fail with a message saying so, and the key is never stored in plain text. If the secret changed, the key can't be opened and an owner is asked to paste it again. `db:migrate` seals keys saved before encryption and fails without the secret if any exist. `npm run db:rotate-odoo-key` rotates the secret. It reads the old secret from `ODOO_KEY_SECRET_OLD` and the new one from `ODOO_KEY_SECRET`, in the environment only, and refuses either if it isn't 32 bytes in standard base64, or both if they're the same. It opens every stored key with the old secret and seals it again under the new one, bound to the same firm and address, in one transaction that locks the rows, with an `org.odoo_key_rotated` audit row per firm. Without `--apply` it only counts, in a read-only transaction. A key that opens with neither secret stops the run, dry or not, with nothing changed and the firm named; keys that already open with the new secret are reported and left alone, so running it again is safe. It never prints a secret or a key. The code is `lib/data/odoo-rotate.ts`; the steps, including when to switch the dashboard to the new secret, are in the web README.
- Each Daylens project goes to the Odoo project whose analytic account has the same code (`project.project.account_id`, or `analytic_account_id` before Odoo 18), and each person to the `hr.employee` with the same work email, ignoring case. Both are looked up on every send, so a change in Odoo is picked up without a cache to clear. A person with no match, or with a line on a project Odoo has no match for, isn't sent; the screen lists who and why.
- One Odoo line per day and project, with the hours, the description (or the project name when there is none), the Odoo project and the employee. `odoo_lines` records the Odoo id each one became, as soon as Odoo creates it, so sending a week again updates those lines instead of adding copies, even after a send that failed half way. After a reopen and a change, lines that went are unlinked in Odoo and changed ones are written. A line someone deleted in Odoo is created again.
- The key goes only to the address the owner typed. Changing the address needs the key pasted again, and the push doesn't follow redirects: an address that redirects is refused, with where it points.
- Only one send runs per org at a time (an advisory lock held for the send); a second is refused until the first is done, because both would create the same lines.
- A timesheet reopened after it was sent keeps its lines in Odoo until it's approved again and the week is sent again. Odoo holds the last approved hours that were sent.
- When Odoo refuses a call, the screen shows Odoo's own message ("Odoo said: …"), so an admin can fix the user's rights or the data in Odoo. Lines sent before the refusal stay sent and recorded.
- Each change to the connection adds an `org.odoo_changed` audit row naming what changed (never the key), and each timesheet sent adds `timesheet.sent_to_odoo` with the line count and the Odoo address.
- Tests run against a mock Odoo in `tests/odoo-mock.ts`. Not proven yet: a live Odoo, Odoo Online against self-hosted, and Odoo 19.

**Attendance and leave.** The Attendance and leave screen shows one month per person in the admin's scope: a cell a working day, shaded by the hours active that day, hatched with an L for recorded leave, outlined when a past working day has neither activity nor leave, and ringed when the two don't agree. Weekends and other non-working days are left plain, today and the days after it are dots, and days before a person's first day of activity read as before they had Daylens. A day counts as worked from 15 minutes of activity, so a glance at email on a day off isn't a day worked. Below the grid, "Doesn't add up" lists the flagged days and opens the person's day, and "Leave in the month" lists what's recorded, each row opening the leave to change or remove it.

- Admins record, change and remove whole days of leave for people in their scope (FR-23): a type from the org's list, a first and a last day. There are no half days, because the design has none. Leave is stored in `leave` as a date range inclusive of both ends; only the working days inside it count as leave days.
- Leave can't overlap leave already recorded for the same person, and a range of only non-working days is refused. An admin can't record leave outside their scope, and leave of someone outside it isn't counted in their grid.
- Leave rows in the audit log are read like any other, narrowed to the admin's scope (see Audit log below).

Writes go through `lib/data/leave.ts` like every other write: they run as `daylens_app` so row-level security checks the scope again (`drizzle/0008_leave_settings_policies.sql` gives the role SELECT, INSERT, UPDATE and DELETE on `leave` and one policy over `app_can_see`), and each adds an audit row (`leave.recorded`, `leave.updated`, `leave.removed`, target `member:<id>/leave:<id>`, the type and dates in `detail`).
- There is no HR integration: admins record leave in Daylens, as agreed for the SRS.

**Settings: policy and members (FR-9, FR-10).** Owners change the org's policy, how long its data is kept, and its people. Admins read the policy and the people in their scope, and change neither. Writes go through `lib/data/settings.ts`, run as `daylens_app`, and each adds an audit row (`org.policy_changed`, `member.role_changed`, `member.teams_changed`, `member.deactivated`, `member.reactivated`).

- The policy is the org's time zone, core hours (in 5-minute steps), working days, leave types and when timesheets are due: a day from the Monday of the week the timesheet covers to the Sunday after, and a time in 5-minute steps. Employees and approvers can't read the org row, so `app_my_week` and `app_reviewer` hand them the deadline. Changing the time zone, core hours or working days rebuilds every member's `daily_rollups` from their blocks under the new policy, so core-hours coverage on Overview and People, and every day on Person, follow it immediately. Renaming or removing a leave type doesn't touch leave already recorded with it, which keeps its own copy of the type.
- A member's role is employee, admin or owner. An admin admins the whole firm or chosen teams; being admin of a team puts the person in that team, as admin scope has always worked.
- Owners deactivate and reactivate people. A deactivated person leaves People, Timesheets and Attendance and, when they're an admin, can't open the dashboard; their history stays.
- An org always keeps at least one active owner, and nobody can deactivate themselves, so a firm can't lock itself out. The module refuses to demote or deactivate the last one with a message naming them, and a trigger on `members` refuses it in Postgres for every role, the table owner included (`members_keep_an_owner`, which locks the org row first so two owners can't step down at once).
- The role may change only `orgs.policy`, `members.role`/`admin_scope`/`status`, `team_members` rows and `daily_rollups` rows it rebuilds, each behind an owner-only policy; an admin's attempt changes nothing.

**Audit log (FR-11).** Settings › Audit log lists one month of the audit log, newest first: when (in the firm's time zone), who, what, what it was about in words, and the detail, with the ids in it shown as names. It filters by person (rows they did or rows about them) and by action, lists the newest 500, and exports every matching row to Excel or CSV. `lib/data/audit.ts` reads it.

- Owners and firm-wide admins see every row. A team-scoped admin sees rows about people in their teams (a person, their leave, their timesheets, their project assignments), assignments of their teams, and rows about the firm, its clients, projects and teams. Someone outside their teams who did something shows as "Someone outside your teams".
- Two layers again: the module filters rows by scope, and `drizzle/0020_audit_scope.sql` replaces the read policy on `audit_log` with `app_can_see_audit(target)`, which applies the same rule in the database. Named approvers keep reading the review history of the timesheets they approve.
- Rows written by an operator script (`org.created`, `org.pruned`) have no actor and show as Daylens.
- Each question an admin asks in Reports is logged (FR-29) as `report.asked`, target `ask:<admin id>`, with the question in quotes and the answer in the detail. The server works the answer out again from the same report, filters and questions before it (`logReportAsk` in `lib/data/reports.ts`, `replayAsk` shared with the screen), so the log never takes an answer from the browser. It is the answer from the data at the moment of asking: if new work synced after the page loaded, it can differ from what the screen showed. Daylens logs at most 200 questions per admin a day. Only owners and the admin who asked read these rows, in the module and in `drizzle/0021_ask_log_scope.sql`. If a question can't be logged, the answer still shows and the panel says a question wasn't logged.
- Logged answers carry names and hours as text, so they are activity: `db:prune` deletes each one once the question is older than the activity retention setting, counted from when it was asked.

**Attribution report (FR-36).** Reports has an Attribution section for the chosen week, the admin's scope and the team and client filters: the share of work time that was auto-attributed, corrected and unattributed, with the hours, firm-wide and per person.

- Each synced work block says who attributed it: `attribution` in the sync payload, stored in `blocks.attribution` (`drizzle/0022_block_attribution.sql`). It is `corrected` when the person set the client or project in an hour edit, including an edit that names no assigned client or project; `auto` when Daylens matched it from assignments, names, codes, domains or past corrections; and null when nothing attributed it. Deletion markers send null. `daySnapshot` in `v2/app/main/attributeWork.ts` sets it, in the one Electron code path for macOS, Windows and Linux, and adjacent blocks merge only when it matches.
- The field is optional. A desktop that predates it keeps syncing exactly as before and its blocks are stored with null; any value other than `auto`, `corrected` or null is refused. The desktop queue hashes the field with the rest of the block, so a change to it alone goes up as a new revision and replaces the stored row. A desktop that updates rescans its kept days at start-up and sends each block once more with the field. That resend is bounded by the desktop's local retention and goes up 100 blocks a request.
- Update the server first. A server without `0022` refuses the unknown field as `invalid_batch`, so a newer desktop syncing to it shows sync as offline and keeps its queue, retrying with increasing delays up to two minutes, until the server is migrated and deployed. Run `db:migrate` and deploy the web app (or the Windows local dashboard) before handing out desktops that send attribution. The migration sets a 5-second lock timeout, so a busy `blocks` table makes it fail and leaves it to run again rather than hold up syncs.
- The report measures hours of live (not deleted) work blocks inside the week, not block counts. Unattributed means work with no client, whoever left it so; work with a client but no project counts as attributed, as it does in Hours by client. The three shares add up to the week's hours recorded, and unattributed matches the Unattributed card.
- Attributed work stored without the field (older desktops, earlier data) is inferred: confidence 1, which an edit sets, counts as corrected, anything else as auto. The section says how many hours were inferred.
- It is read in the same query as the rest of the report (`work` in `lib/data/reports.ts`), so Reports still loads in one snapshot. Since sync caps a block at 31 days, it reads only blocks that start up to 31 days before the week, which keeps the `(org, member, start)` index usable.
- The three shares are whole percents rounded by largest remainder, so they add up to 100, firm-wide and on each person's row. The per-person table is titled with its number of people, since it scrolls.

**Exports (FR-24).** People, Timesheets, the Attendance grid and the Audit log each offer Excel (.xlsx) and CSV. One helper builds both: `lib/tables.ts` turns the rows into the table a screen shows (same rows, same order, same columns), and `lib/export.ts` writes it with `write-excel-file`, a small library that has no dependencies beyond a zip writer, so the file opens as a real xlsx. `app/export/[table]/route.ts` serves it from the same URL parameters as the screen, so the export carries exactly the filters on screen, and scope is applied by the same data module that rendered it: an admin's export holds only their teams' people. Excel cells are written as text, and CSV text a spreadsheet would run as a formula starts with a quote, so an exported name can't execute.

**Backups.** `npm run db:backup` runs `pg_dump` in custom format to a timestamped file (`daylens-<UTC time>.dump`) in `BACKUP_DIR`, the first argument, or `backups/`. `npm run db:restore -- <file>` creates the `daylens_app` role if the server lacks it (roles live outside a dump) and runs `pg_restore --clean --if-exists --no-owner`. A test seeds a database, backs it up, restores into a fresh one, and compares every table's row count and a rollup. Both need `pg_dump` and `pg_restore` from Postgres 16 or later on the `PATH`, no older than the server. Scheduling and off-site copies come later.

**Moving hosts.**

1. `npm run db:backup` against the old host.
2. Create an empty database on the new host, then `DATABASE_URL=<new> npm run db:restore -- <file>`.
3. Switch `DATABASE_URL` everywhere the app runs, and retire the old database once the app reads from the new one.

**Sign-in.** Work sign-in on the web and the desktop uses Clerk email codes. On every request, Daylens checks the active Clerk session, its verified primary email and Clerk user id against an active member (`lib/work-email.ts`). A deactivated member loses the dashboard at once. Their desktop's next sync, within 15 minutes, is refused, and the app stops syncing (FR-5). A sample sign-in for local work picks a seeded member and keeps its session in the `sessions` table. It is on only with `DAYLENS_DEV_SIGN_IN=1` and no Clerk keys, and never in production. Microsoft Entra ID sign-in isn't built; members carry `entra_object_id` and orgs `entra_tenant_id` for it.

**Setting up a firm.** `npm run db:create-org` creates a firm and its first owner: name, email domains, time zone, and the owner's name and work email (`createOrg` in `lib/data/invite.ts`). It runs on the server's own connection, since the firm has no admin yet. Without `--apply` it's a dry run: it checks the input and the domains in a read-only transaction and prints what it would create, without contacting Clerk. With `--apply` it refuses a domain another firm already uses, and an owner whose Clerk account already belongs to another firm, and leaves nothing in the database when it refuses (a Clerk account it created stays, and the next run reuses it). Time zones must be IANA names, here and in Settings: Postgres reads an offset like `+02:00` with the sign flipped. The policy starts at 8:00 to 17:00, Monday to Friday, annual and sick leave, timesheets due Friday 18:00, and retention of 13 months for activity and 7 years for timesheets. The owner changes the policy in Settings and adds everyone else from Directory. An `org.created` audit row, with no actor because the operator isn't a member, names the domains and the owner.

**Retention and deleting a firm.** An owner sets how long the firm's data is kept in Settings › Policy: activity for 1 to 120 months (13 by default), and sent timesheets (approved, waiting or sent back) for 1 to 30 years (7). A save sends only the limits changed on screen, so a save from an older tab can't shorten a limit set since. A change is part of the policy save and its `org.policy_changed` audit row, through a column grant on `orgs.retention` (`drizzle/0019_retention_setting.sql`). The deleting is done by two operator scripts in `lib/data/retention.ts`. Both run on the server's own connection, and both only count and print unless given `--apply`.

- `npm run db:prune` applies each firm's setting, counting back from today in the firm's time zone. Work blocks that ended before the activity limit go, along with daily totals dated before it and draft timesheets (never sent), by whole weeks before it, and questions logged in Reports (`report.asked` audit rows) asked before it. Every timesheet that was sent (waiting, sent back, approved or reopened) goes by whole weeks before the timesheet limit, with its lines and Odoo links, so reopening an old billing record doesn't expose it to the shorter limit. Deletion markers for blocks a person deleted stay, because they stop a device re-sending the deleted block; they hold no content. Each firm's deletions run in one transaction that reads its setting under a lock on the firm row, so a limit an owner just lengthened applies, with an `org.pruned` audit row; dry runs run read-only. A firm whose retention setting isn't a usable number of months and years is skipped with a message rather than guessed at. The rest of the audit log, recorded leave and devices are the firm's records and are kept for as long as the firm is. It's meant to run daily; scheduling it is the deployment's job (see the web README). Blocks a long-offline computer uploads after their limit are removed on the next run.
- `npm run db:delete-org` removes a firm on request. It needs the firm's exact name twice (`--name` and `--confirm`) and prints the row count for every table with the firm's id, and the Clerk user ids it will remove, first. Sign-in sessions go with the members. With `--apply` it locks the firm row and deletes everything in one transaction: rows that point at the firm's projects and people without cascading go first, then the firm row cascades to the rest. After the commit it deletes the members' Clerk users and lists any it couldn't, to remove by hand. That assumes the Clerk instance serves only this database, which is how the dashboard is deployed; with Clerk keys shared between databases, it would remove sign-ins the other one uses. Backups taken before still hold the firm's data until they're deleted.

**Live data.** "Active now" means the Daylens app sent a heartbeat (`devices.last_seen_at`) in the last 5 minutes. The overview re-reads every 30 seconds; nothing pushes.
