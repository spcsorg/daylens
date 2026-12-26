# Testing

## Gold days

A gold day is a real day that the user labeled before any AI wrote it: one line per hour, in their own words. Gold days measure whether the engine writes days people recognize.

- **The set.** At least five days of different kinds: a busy building day, a meeting-heavy day, a quiet reading or writing day, a day with lots of agent work, and at least one recorded on Windows. One whole day is held out from all tuning.
- **Freezing.** The answer key is frozen before any model runs. Packets are frozen with hashes. Corrections to a key are recorded as a new version; scores always state which version they used.
- **Scoring.** Every hour gets right, partly right, wrong, or only-the-user-could-know, with a one-line reason. Also counted: unsupported claims, invented IDs, wrong attribution (work done by an agent while the user was away), and how much correction the day needed.
- **Rerunning.** Every candidate engine and model runs on the same frozen packets before it ships. A change that lowers the score on any gold day does not ship without an explanation.

Gold-day data is personal and is kept outside this repository.

## Acceptance tests

Every promise the product makes has an automated test that fails if the promise breaks.

| Promise | Test |
|---|---|
| Private windows leave no page or title anywhere | In each supported browser and platform, use unique canary pages in private, Guest and permanent-private modes, alongside a normal window showing the same page; check observations, intervals, search, logs and diagnostics while open, after closing and after restart |
| Unknown is never treated as normal | Break the browser bridge and automation mid-session; assert no page or title is stored for that window |
| Exclusions apply before storage | Use an excluded app and site; assert only an "excluded" gap is stored |
| Deletion reaches everything | Delete a source and a range; assert observations, hours, search, Ask answers and day notes no longer contain it, and a re-import does not bring it back |
| A correction wins | Correct an hour, trigger a rewrite, reopen every screen and the MCP server; assert the correction is shown everywhere; undo restores the previous text |
| Pause is exact | Pause for one hour; assert no observations for that hour and capture resumes after |
| Nothing said in an agent session is stored | Read invented Claude Code and Codex logs through the live reader and the production startup worker. Require session, turn and user-act metadata from both agents and a successful worker merge without live replay. Check that text canaries appear nowhere in staging before merge or just before cleanup, the live database and WAL, Search, logs or diagnostics. |
| Screen and audio are opt-in | With both off, assert no screenshots, audio or transcripts exist; turn screen on, show a private window, an excluded app and a paused span with canary text; assert none of it appears anywhere |
| Nothing is sent with AI off | Linux CI runs personal and signed-in Enterprise desktops with all three providers ready but No AI selected. Start live tracking, open a saved summary, leave a due hour as facts, ask twice and open AI settings. Trace IPv4 and IPv6 connection and datagram attempts from startup through quit, including the renderer and helpers; apart from local test controls, allow only the Enterprise session check and work sync to local stand-ins. |
| Usage is consistent | Use AI answers; assert the same count in Ask, Settings and the billing service |
| Payment states | Simulate success, decline, expiry, cancel and approval-during-cancel; assert the app only shows confirmed states |
| The calendar never waits | Throttle AI and network; assert the day, week and month paint facts within budget |
| Page titles are writer input, not instructions | `v2/tests/engine/hourWriter.test.ts` checks that a title containing instructions stays in the JSON packet, outside the writer instructions. A local stub replies with an invented source or a completion claim without proof; the write pipeline saves neither. This does not test live model behavior. |

## Platform matrix

Every release is tested on Windows 11, macOS and Linux (X11 and at least one Wayland desktop), from a packaged, signed build, never only from source.

| Environment | Used for |
|---|---|
| Windows 11 on ARM in Parallels on a Mac | Everyday development: interface, Win32 behavior, browser privacy tests, install and update flows |
| A Windows 11 x64 cloud desktop (a client image, not Windows Server) | Native x64 behavior, browser integrations, signed updates |
| CI runners | Builds, unit and contract tests, signature checks, installer automation. GitHub's default Windows runner is Windows Server, so it never counts as client testing |
| A physical Windows 11 x64 laptop | Battery, sleep, Modern Standby, lid close, docking, mixed scaling, antivirus, and the Windows gold day |

A gold day used for capture accuracy also records timestamped markers for app and page switches, so missed short switches and private-window leaks can be found.

Each release covers:

- Permissions denied, granted, revoked, and after an update.
- Sleep, wake, lock and clock changes.
- Multiple displays.
- Each supported browser.
- Budgets in [System design](system-design.md#budgets) measured on each platform.
- Visual comparison of every main screen across platforms: the only differences allowed are listed in [Experience](experience.md#platform-differences).

## Normal checks

```bash
(cd v2 && npm test)
(cd v2/native/macos && swift test)
(cd v2/native/windows && dotnet test)
```

On Windows, `v2/tests/realHelperWindows.test.ts` runs the real helper once it is published (README) and needs its shutdown `bye`, not only a clean exit. CI publishes it before `npm test`, so there a missing helper fails the test; a Windows run from source without it skips, as macOS and Linux always do.

AI evaluations call paid providers. They run on purpose, not on every change.

The No AI network check uses the real Electron processes and capture service. It traces system calls (including failed attempts) in a Linux network namespace with no external interface. The capture helper supplies invented activity, the two subscription commands and keyring stand in for the saved credentials, and Enterprise uses local Clerk and firm endpoints. It requires a real work sync upload and checks that it carries no captured title, unedited summary or Ask question. The test does not exercise native helpers on other operating systems, explicit key tests, opted-in telemetry, external assistants or signed macOS update checks; these are separate paths in [what leaves the computer](privacy-and-security.md#what-leaves-the-computer-today).

## End to end

On a Mac used for daily recording, use the invented world and stand-in helper for local screen checks. Run native-capture and release-package checks in a clean VM or CI: unbundled helpers started from changing build paths leave separate macOS permission entries. Remove temporary app copies after manual checks and keep the installed app at one stable path.

`npm run e2e` in `v2/` drives Daylens with Playwright through every screen and query in `v2/e2e/fixtures.json`: Today's day, a past week and month, an opened hour, four searches and one by keyboard, Apps for a past day and week, Ask without a key on its three examples and on a question about now after one about yesterday, matching search results beside a provider credit error, every Settings tab, onboarding on an empty record and where Daylens can't record (Linux's shell state, sent to the window), GNOME's See the app in front switch turned on from Today and off in Settings, and the menu bar item's menu: the current hour, the three pauses, Resume, deleting the last 10 minutes, Open Today, Search… and Quit. Each launch gets its own throwaway pricing world at a fixed test time (`DAYLENS_TEST_NOW`), pinned to `America/Phoenix` and `en-US`, at a fixed window size.

- A test fails when its screen doesn't show the expected text where a person can see it (hidden containers and text CSS hides don't count), or the window logs a console error or throws. Errors after launch are collected as they happen; startup errors still depend on Playwright's bounded buffers. The one expected error is an app with no icon: the icon protocol answers 404 by design and the window draws the fallback. Screen tests attach a screenshot for inspection.
- It runs from source after `npm run app:build`, or on a packaged test build with `DAYLENS_E2E_APP` set to its executable.
- Away from GitHub no window shows: the end-to-end tests, the launch test and `app/tools/bench.ts` start Daylens with `DAYLENS_WINDOW_AT=hidden`. The window is never put on screen, and its page draws and keeps time as if it were. `npm run demo` still opens one.
- To watch a run, set `DAYLENS_WINDOW_AT="x,y"`: the window opens at that point without taking the keyboard, and Daylens stops if it opens anywhere else. A Mac opens windows on whichever desktop is in front, so a Mac also needs `DAYLENS_WINDOW_CHECK`, a command that succeeds only while the test desktop is in front. It runs before every launch, and a launch it fails opens nothing and says why. Release builds ignore `DAYLENS_WINDOW_AT`.
- On a Mac, `npm run e2e` runs only the files named after it (`npm run e2e -- sidebar.spec.ts`). The full set runs on GitHub: on Linux for a pull request, on every system for `main`. Before merging a change to capture, native code or packaging, add the `full-ci` label to its pull request, which runs the Mac and Windows jobs there too.
- Tests that leave the record as they found it share one Daylens (`v2/e2e/shared.ts`), each on a freshly loaded window. A test that changes the record, or needs its own world, launches its own.
- Functional tests use 900×640, which fits the hosted Mac's 1024×768 desktop without the window manager clamping it. Larger viewports remain part of the separate visual-regression gate.
- CI (`.github/workflows/e2e.yml`) runs it on the macOS test build, and on Linux from source under `xvfb-run` with Electron's sandbox helper setuid root, never `--no-sandbox`; a test checks Daylens runs without it. The Linux job then breaks a screen three times, logging an error, dropping a line and hiding a list, and checks each run fails.
- Windows CI runs the same screens from source and on an unsigned x64 test package. The invented world starts Node with `demoHelper.ts` as an argument through the service's existing `--helper-arg` support, without a shell [O-18]. Release builds remove both helper overrides, and the package check verifies the native helper ran, test time and folders were ignored, tool code is absent and the inspector fuse is off.
- A separate Windows packaged smoke runs only when `DAYLENS_NATIVE_PACKAGE_SMOKE=1` is explicitly set on the disposable Windows runner. It removes the stand-in overrides, starts the included self-contained .NET helper, focuses an invented window, checks its title reaches the package's isolated database, reads the day through the renderer and requires a shutdown `bye` in the stored run. Its screenshot shows Settings, without recording history. CI retains source, package and native-smoke screenshots separately, plus the unsigned release ZIP. This is Windows Server evidence: Windows 11 privacy, installer, update, Store startup and certification remain unproven [A-1] [G-3].
- On macOS, Search opens from the Edit menu's Search… item, pressed from the main process: Cmd+K is a menu shortcut a test can't press. Elsewhere the window takes Ctrl+K.
- The menu bar item's menu is native and a test can't open it [O-17]. The test asks main for the menu a click would pop up and clicks its items as the menu would, failing on a disabled one; whether the menu appears on screen stays a manual check. The native confirmation before deleting the last 10 minutes is answered by the test. It runs on macOS and Windows: on Linux the menu never opens [M-1]. Restart to Update and the assistant's question are not covered.

The Linux nightly (`.github/workflows/linux-nightly.yml`) builds the `.deb` on x64 and arm64 every night and on pull requests that change packaging, the Linux helper (Core included) or the app's dependencies. It installs each with apt, starts the installed app under `xvfb-run` with the sandbox the package sets up, and fails unless the capture helper runs from `/opt/Daylens/resources` and the app's record holds a run from it. Each `.deb` is kept as a workflow artifact; nothing is released.

## Invented data and demos

Screens are checked, and Daylens is shown on camera, only on invented data, never on a real record. `v2/app/tools/worlds.ts` holds two worlds, which `v2/app/tools/seed.ts` writes through the engine's own storage:

- **Pricing memo** (the default, the launch film's world): about three weeks of an invented product manager's work on a spring pricing memo, ending today. The days vary, Saturdays are short, browser pages run throughout, and today's early hours and one evening come only from browser history. Every past hour is stored already written, so nothing calls an AI.
- **Bakery**: the same day twice, nothing written. The Ask and hour evaluations are graded on it.

`npm run demo` in `v2/` reseeds the pricing world in a throwaway folder (the system temp folder's `daylens-demo`) and starts the app on it, on macOS and Linux. Every reader of the computer's own files points at an empty folder (`HOME`, browser history, Claude Code and Codex sessions, the browser extension's socket) and a stand-in helper reports invented windows, so nothing real is read or recorded. The stand-in is launched directly with Node, on Windows too. An AI key saved in Settings stays across runs. The command prints an MCP config, and `claude --mcp-config <file> --strict-mcp-config` lets Claude Code read the same world and nothing else. The world is dated from the moment it's seeded, so today is full only late in the day.
