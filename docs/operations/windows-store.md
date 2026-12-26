# Windows Store package

Personal Daylens reaches Windows as an [installer](windows-installer.md) and through the Microsoft Store. The Store package is a full-trust MSIX whose only restricted capability is `runFullTrust`. The Store signs what is uploaded and installs its updates. The [Enterprise pilot](windows-enterprise.md) has its own installer.

The package builds and passes the App Certification Kit in CI under a throwaway identity. It has not been submitted to the Store, has no Partner Center identity yet, and hasn't been tested on a Windows 11 client.

## Building it

On Windows x64, from `v2/`, with the three identity values from Partner Center:

```powershell
$env:DAYLENS_STORE_IDENTITY_NAME = '<Package/Identity/Name>'
$env:DAYLENS_STORE_PUBLISHER = '<Package/Identity/Publisher>'
$env:DAYLENS_STORE_PUBLISHER_DISPLAY_NAME = '<Package/Properties/PublisherDisplayName>'
npm run app:package
```

The build stops and names any value that is missing. It writes `build/release/Daylens-<version>-win-x64.msix`, unsigned, which is the file to upload. `--dir` and `--test` stop at the app folder and need no identity.

Set `DAYLENS_SENTRY_DSN` too for it to send crash reports, and `DAYLENS_POSTHOG_KEY` and `DAYLENS_POSTHOG_HOST` for it to count usage ([what is sent](../privacy-and-security.md#crash-reports-and-usage-in-personal-daylens)).

## Partner Center values

All three are on the app's **Product management › Product identity** page, which appears once the name is reserved.

| Variable | Partner Center field | Looks like |
|---|---|---|
| `DAYLENS_STORE_IDENTITY_NAME` | Package/Identity/Name | `12345Publisher.Daylens` |
| `DAYLENS_STORE_PUBLISHER` | Package/Identity/Publisher | `CN=00000000-0000-0000-0000-000000000000` |
| `DAYLENS_STORE_PUBLISHER_DISPLAY_NAME` | Package/Properties/PublisherDisplayName | the publisher name on the developer account |

The Store refuses a package whose identity differs from these. The package version is the app's version with a fourth part of `0`, as the Store requires, so every submission needs a higher app version than the last.

## What the package declares

The manifest is `v2/app/package/appxmanifest.xml`; the logos are `v2/app/package/appx/`, drawn from `build/icon.png` by `appx.py`.

- `runFullTrust`, the only capability.
- A startup task, which Windows enables at the first launch. Settings › General sends the person to Windows Settings › Apps › Startup, because only Windows can turn a startup task back on.
- The capture helper, `daylens-capture-windows.exe`, as a full-trust process.
- The app execution alias `daylens.exe`. Settings › Assistants starts the MCP server through it: its path survives updates, while the install folder changes with each version, and it runs inside the package, so the server reads the record the app writes there. Windows keeps the package's writes under `%APPDATA%` inside the package too, so Claude and VS Code, whose MCP settings live there, aren't connected in one click; they take the copied setup.
- The `daylens:` link scheme, which a Store package can register only in its manifest.

Updates come from the Store, so the built-in updater stays off in this package. The browser extension connects over `127.0.0.1` rather than native messaging (see [System design](../system-design.md)).

## How CI proves it

The `windows-store` job in `.github/workflows/e2e.yml` builds the package with a throwaway identity (`Daylens.Test`, `CN=Daylens Test`) signed by a self-signed certificate trusted only on the runner. It runs the Windows App Certification Kit and fails on anything but an overall pass, installs the package with `Add-AppxPackage`, starts it from Start, checks that the capture helper runs from the package, and asks the MCP server for `get_status` through the alias (`v2/app/package/checkStore.ts`).

## `runFullTrust` justification

Paste into Partner Center's submission options, under **Restricted capabilities**:

> Daylens stores a calendar of app and window activity on the person’s computer. It needs runFullTrust to run the capture helper included in the package. The helper uses Win32 foreground-window, window-text and WinEvent APIs to read the active app and window title and report changes in focus, title, idle, lock and sleep state. It cannot distinguish private or incognito windows on Windows, so it reads their app and window title too. Daylens discards window titles for recognised browsers. Browser pages come from the history Chrome, Edge and Firefox keep, which holds nothing from private or incognito windows, and from the extension, which cannot run in them. People can pause or limit recording at any time. This personal edition shares activity only when the person chooses an AI to write summaries or answer questions (Claude Code or Codex on their computer, or their own Anthropic API key), or connects an assistant that reads their day.

## The account

An individual account and a company account are both free, opened at `storedeveloper.microsoft.com`. An individual account can't become a company one later.

| | Individual | Company |
|---|---|---|
| For | someone publishing under their own name, not as a business | a registered business |
| Needs | a personal Microsoft account, a government ID and a selfie | a D-U-N-S number or registration documents, and a work email on the company's domain |
| Takes | not stated | minutes when it checks out by itself, otherwise 2 to 5 business days |

Sources: [opening an account](https://learn.microsoft.com/en-us/windows/apps/publish/partner-center/open-a-developer-account), and Microsoft's last [list of countries](https://github.com/MicrosoftDocs/windows-dev-docs/blob/731dedb82f/hub/apps/publish/partner-center/account-types-locations-and-fees.md), which has Rwanda for both. That page was taken down in April 2026 when the fees went, and nothing has replaced the list.

## The listing

- **Name:** Daylens
- **Category:** Productivity
- **Price:** free
- **Website and support contact:** the ones on the Daylens site
- **Search terms:** calendar, time tracking, work log, activity, productivity, timesheet, history

**Short description**

> A calendar of what you did. Daylens notes the apps, windows and web pages you use and turns them into your day, on your own computer.

**Description**

> Daylens is a calendar of what you did.
>
> It notes the apps, windows and web pages you use and turns them into your day, week and month. Open any part of a day to see what you worked on and for how long. Search for a page or a file the way you remember it.
>
> If you use Claude Code or Codex, ask about your days: “When did I work on the budget report?” These answers are written by generative AI. They show what they came from, and they can be wrong. Daylens works without AI too.
>
> Your history stays on your computer. Daylens never records what you type or what you do in private browser windows. Pause it, leave out an app or a site, or delete anything, whenever you like. Daylens can share crash reports and usage with us, never what's in your history. You see the switch in setup.

**Pictures,** PNG, at least 1366 × 768, on an invented day: Today, a session open, Apps, the week, Chat with an answer, Settings › Recording & privacy.

**Personal information:** yes, Daylens accesses it. Privacy policy: `https://christian-tonny.dev/daylens/privacy`.

**Age rating:** a productivity app. It has no violence, sexual content, gambling, purchases, or way to talk to other people. It does show answers from generative AI.

**Notes for certification**

> No account or sign-in is needed. Choose Open Today on the first screen, use any two apps for a few minutes, and Today shows them. Closing the window leaves Daylens recording from its icon beside the clock; click it to pause or quit. Chat and written summaries use live generative AI, only if Claude Code, Codex or an Anthropic API key is set up on the computer. Everything else works without them.
>
> To report an AI answer: under every answer in Chat, beside Copy and Retry, the flag button named Report opens an email to the developer, hello@christian-tonny.dev, in the person's own email app. Daylens also shows the address with a Copy button, for a computer with no email app.

## Before submitting

- **Someone reads hello@christian-tonny.dev.** [Store policy 11.16](https://learn.microsoft.com/en-us/windows/apps/publish/store-policies) asks any app with live generative AI for a way to report an answer, along with the disclosure in the description and in Partner Center. Report under each answer writes to that address.
- **The privacy policy still says the beta is Mac only.** It has to cover Windows first.
