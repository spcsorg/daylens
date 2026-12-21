import { describe, expect, it } from "vitest";
import { hrs, sentOn } from "@/lib/format";
import { sentAt, timesheetNote } from "@/lib/tables";

const phoenix = "America/Phoenix";
const kigali = "Africa/Kigali";
// Monday evening in Phoenix is already Tuesday in UTC; Monday 23:30 UTC is already Tuesday in Kigali.
const mondayEvening = Date.parse("2026-11-17T03:00:00Z");
const mondayLate = Date.parse("2026-11-16T23:30:00Z");

describe("when a timesheet was sent", () => {
  it("is the firm's day and date, not the UTC day", () => {
    expect(sentOn(mondayEvening, phoenix)).toBe("Mon 16 Nov, 8:00 PM");
    expect(sentOn(mondayLate, kigali)).toBe("Tue 17 Nov, 1:30 AM");
    expect(sentOn(mondayLate, phoenix)).toBe("Mon 16 Nov, 4:30 PM");
  });

  it("reads the same on a person's page, in Approvals and in the export", () => {
    const sheet = { status: "submitted" as const, submittedAt: mondayEvening, hours: 37.5, projects: 3 };
    expect(timesheetNote(sheet, phoenix)).toBe(`${hrs(37.5 * 3600)} across 3 projects, sent Mon 16 Nov, 8:00 PM.`);
    expect(sentAt({ status: "submitted", sheet: { submittedAt: mondayEvening } } as never, phoenix)).toBe(sentOn(mondayEvening, phoenix));
  });

  it("says a draft is still a draft and keeps the singular", () => {
    expect(timesheetNote({ status: "draft", submittedAt: null, hours: 8, projects: 1 }, phoenix)).toBe(`${hrs(8 * 3600)} across 1 project, still a draft.`);
  });
});
