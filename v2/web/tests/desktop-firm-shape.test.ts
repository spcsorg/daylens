import { expect, it } from "vitest";
import type { getCatalog, getDirectory, getPeople, getPerson, getTimesheetReview, getTimesheets } from "@/lib/data";
import type { MyWeek, WeekInput } from "@/lib/data/my-week";
import type { Reports } from "@/lib/data/reports";
import type { Firm } from "@/lib/desktop-firm";
import type { Firm as AppFirm, FirmAnswers, FirmChange } from "../../app/shared/firm.ts";

type Sent<T extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<T>>;
type Pages = {
  "my-week": MyWeek;
  approvals: Sent<typeof getTimesheets>;
  approval: Sent<typeof getTimesheetReview>;
  clients: Sent<typeof getCatalog>;
  people: Sent<typeof getPeople>;
  person: Sent<typeof getPerson>;
  reports: Reports;
  directory: Sent<typeof getDirectory>;
};

// The desktop app can't import these from here, so it keeps its own copy of the parts it shows. The typecheck fails
// when the server stops sending one of them.
const answers = (sent: Pages): FirmAnswers => sent;
const firm = (sent: Firm): AppFirm => sent;
const week = (asked: Extract<FirmChange, { change: "my-week" }>["body"]): WeekInput => asked;

it("sends the desktop app every part of the firm's pages it shows", () => {
  expect([answers, firm, week].every((same) => typeof same === "function")).toBe(true);
});
