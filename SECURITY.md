# Security Policy

Daylens is a local-first desktop application. Your activity data stays on your
machine in a local SQLite database, and AI provider API keys are encrypted with
the operating system's secret store (Electron's safeStorage), never in the
repository or in plain files. Daylens Enterprise adds a web dashboard and a
Postgres database that hold the work blocks, timesheets, leave and audit log
of a firm's staff. We take the
security of that data seriously.

## Supported versions

Security fixes are released against the latest published version. Please update
to the most recent release before reporting an issue.

| Version                | Supported |
| ---------------------- | --------- |
| Latest release (2.x)   | Yes       |
| Older releases         | No        |

## Reporting a vulnerability

Please do not open a public issue for security vulnerabilities.

Report privately through GitHub's built-in flow:

1. Go to the repository's **Security** tab.
2. Choose **Report a vulnerability** to open a private security advisory.
3. Include a description, reproduction steps, affected version, and impact.

If you cannot use the GitHub flow, email the maintainer at
**hello@christian-tonny.dev** with the same details.

## What to expect

- An acknowledgement within a few days.
- An initial assessment of severity and scope.
- Coordinated disclosure once a fix is available. We will credit you in the
  release notes unless you prefer to remain anonymous.

## Scope

In scope:

- The Daylens desktop application (main process, renderer, preload).
- The Enterprise dashboard in `v2/web`: sign-in, the check that each request
  comes from an active member, per-firm and per-team scope, and the sync API.
- The local data model and how activity data is captured, stored, and exported.
- Handling of AI provider credentials and outbound requests.

Out of scope:

- Vulnerabilities in third-party AI providers themselves.
- Issues that require a compromised local OS account, which already has full
  access to the local database.
