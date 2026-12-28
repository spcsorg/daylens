import Overview from "@/app/(admin)/overview/page";
import People from "@/app/(admin)/people/page";
import Person from "@/app/(admin)/people/[id]/page";
import Reports from "@/app/(admin)/reports/page";
import Intelligence from "@/app/(admin)/intelligence/page";
import Clients from "@/app/(admin)/clients/page";
import Check from "@/app/(admin)/clients/check/page";
import Summary from "@/app/(admin)/clients/summary/page";
import Settings from "@/app/(admin)/settings/page";
import Timesheets from "@/app/(admin)/timesheets/page";
import Attendance from "@/app/(admin)/attendance/page";
import Directory from "@/app/(admin)/directory/page";
import Team from "@/app/(admin)/team/page";
import Totals from "@/app/(admin)/totals/page";
import MyWeek from "@/app/my-week/page";
import Setup from "@/app/setup/page";
import SetupPeople from "@/app/setup/people/page";
import SetupAccess from "@/app/setup/access/page";
import SetupClients from "@/app/setup/clients/page";
import SetupFirm from "@/app/setup/firm/page";
import SetupReady from "@/app/setup/ready/page";
import SetupShare from "@/app/setup/share/page";
import HowItWorks from "@/app/how-it-works/page";
import Firms from "@/app/firms/page";

export const list: [string, unknown, Record<string, string>?][] = [
  ["overview", Overview], ["people", People], ["person", Person], ["reports", Reports], ["intelligence", Intelligence], ["clients", Clients], ["clients/check", Check],
  ["clients/summary", Summary], ["settings", Settings], ["settings", Settings, { tab: "members" }], ["settings", Settings, { tab: "access" }], ["settings", Settings, { tab: "odoo" }],
  ["settings", Settings, { tab: "audit" }], ["settings", Settings, { tab: "claude" }], ["timesheets", Timesheets], ["timesheets", Timesheets, { tab: "all" }], ["attendance", Attendance, { date: "2026-11-19" }],
  ["directory", Directory], ["team", Team], ["totals", Totals], ["my-week", MyWeek], ["setup", Setup], ["setup/people", SetupPeople], ["setup/access", SetupAccess], ["setup/clients", SetupClients],
  ["setup/firm", SetupFirm], ["setup/ready", SetupReady], ["setup/share", SetupShare], ["how-it-works", HowItWorks], ["firms", Firms],
];
