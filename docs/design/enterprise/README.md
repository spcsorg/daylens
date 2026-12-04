# Daylens Enterprise: prototype v1

Exports of the Figma file "DayLens Enterprise – Prototype v1". Every frame there is editable, built with auto layout, and uses the variables and components listed below. All people, firms and numbers are invented.

## Screens

| File | Surface | What it shows |
| --- | --- | --- |
| `web-01-firm-overview.png` | Web admin, 1440 × 1024 | Stat tiles, hours by client and project, active now, unattributed time, global filters |
| `web-01b-firm-overview-dark.png` | Web admin | The same frame in the Dark variable mode |
| `web-02-employee-day.png` | Web admin | Day view of one person: summary, timeline coloured by client, idle and evening marked, breakdowns by client, project, app, site and document |
| `web-03-team-comparison.png` | Web admin | Sortable table per person (hours, billable, core-hours coverage, evening, timesheet status) with the export menu open |
| `web-04-clients-and-projects.png` | Web admin | Client list with the edit drawer open: name, code, billable, aliases, keywords, web and email domains, projects with team or person assignments and dates |
| `web-05-timesheet-approval.png` | Web admin | Approval queue with bulk select, detail grid by project and day, approve, reject with a comment, bulk approve bar |
| `web-06-ask.png` | Web admin | Ask answer with numbers, names, date ranges and citation chips that link to dashboard views |
| `web-07-attendance-and-leave.png` | Web admin | Month grid per person: active, leave, no activity, and leave days with activity flagged |
| `win-08a-sign-in.png` | Windows agent, 1200 × 800 | Sign in with Microsoft in the system browser |
| `win-08b-joined.png` | Windows agent | "You've joined Kivu Advisory" |
| `win-09-my-timesheet.png` | Windows agent | Drafted weekly grid with editable hours and descriptions, the "Needs your confirmation" queue, Submit with the Friday 18:00 deadline |
| `win-10-what-my-admin-sees.png` | Windows agent | What is shared, what never is, and a preview of the admin's view of the day |
| `components.png` | Components page | Every component and variant below |

## Foundations

Taken one to one from `v2/app/renderer/src/styles/tokens.css`, so Enterprise reads as the same product.

- Type: Hedvig Letters Serif for titles and stat numbers, Geist for everything else. Styles: Display 40/46, Title serif 28/34, Stat number 32/38, Heading 17/24 semibold, Body 14/21, Label 13/18, Caption 12/16.
- Numbers use tabular figures. Figma's plugin API can't set the OpenType feature, so set `font-variant-numeric: tabular-nums` in code wherever numbers line up in columns.
- Colour: neutral greys, one amber accent (`#d9731a`, dark `#f2994a`), ok / danger / info for status. Light and Dark modes live in the `DayLens` variable collection.
- Clients: one soft fill and one strong edge per client (`client/<name>` and `client/<name>-strong`). Lakeview blue, Nyungwe teal, Akagera violet, Virunga ochre, Gisenyi rose, Muhazi cyan, Rubavu green, Huye clay, Internal grey. Unattributed time uses the accent.
- Radius 6 / 10 / 14 / pill. Spacing on the 4-point scale from tokens.css.
- Windows: a 32 px Mica-style title bar (`mica/titlebar`) with Windows 11 caption buttons; the agent's sidebar shares that fill.

## Components

Stat tile, Filter (default, set) and Filter bar, Timeline block (one per client, plus Idle and Unattributed), Evening marker, Client chip, Status pill (Draft, Submitted, Approved, Rejected, Needs review), Table row (header, row), Citation chip, Approval actions (single, bulk), Button (primary, secondary, quiet, danger × small, regular), Icon button, Nav item, Segment, Avatar, Checkbox, Toggle, Text field, State (empty, loading, error), Title bar / Windows 11, Mark, and the V2 icon set plus overview, people, teams, clients, timesheet, download, sort, moon, sparkle, shield, send, refresh, inbox, Windows caption and Microsoft icons.

## Sample data

Kivu Advisory, 40 people in Audit, Tax, Advisory and Ops. The sample week is 16–20 November 2026; the employee day is Tuesday 17 November.

| Client | Code | Projects |
| --- | --- | --- |
| Lakeview Breweries | LKB | Statutory audit FY26, Tax compliance, Internal controls review |
| Akagera Telecom | AKT | Audit FY26, IFRS 16 advisory, Board pack |
| Nyungwe Logistics | NYL | Transfer pricing study, VAT review |
| Virunga Foods | VRF | Due diligence, Payroll audit |
| Gisenyi Hotels | GHG | Tax structuring, Audit |
| Muhazi Microfinance | MMF | Risk assessment, Regulatory reporting |
| Rubavu Energy | RBE | Feasibility study, Grant audit |
| Huye Coffee | HCC | Export readiness review, Audit |
| Kivu Advisory, internal | KVA | Training, Admin, Business development (non-billable) |

Week totals: 1,284 h recorded, 912 h billable (71%), 286 h internal, 86 h unattributed.
