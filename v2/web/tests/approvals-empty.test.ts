import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { TimesheetsScreen } from "@/app/(admin)/timesheets/TimesheetsScreen";

vi.mock("next/navigation", () => ({ usePathname: () => "/timesheets", useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) }));

it("tells an approver with nothing sent this week just that, not that no one is assigned to them", () => {
  // An approver's queue lists only the people who sent them a week, so an empty one can't mean no one is assigned.
  const queue = { people: [], waitingElsewhere: [], due: Date.parse("2026-12-25T16:00:00Z") };
  const week = { from: "2026-12-21", to: "2026-12-27", label: "21–27 December" };
  const html = renderToStaticMarkup(createElement(TimesheetsScreen, {
    queue, review: null, problem: null, tab: "all", week, timeZone: "Africa/Kigali", teams: null, odoo: false,
  } as unknown as Parameters<typeof TimesheetsScreen>[0]));
  expect(html).toContain("No one has sent you a timesheet for this week.");
  expect(html).not.toContain("No one is assigned to you");
});
