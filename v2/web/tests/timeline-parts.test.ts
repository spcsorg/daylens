import { describe, expect, it } from "vitest";
import type { Block } from "@/lib/domain/model";
import { timeline } from "@/lib/domain/timeline";

const START = Date.parse("2031-03-03T09:00:00Z");
const MIN = 60_000;

function block(from: number, to: number, fields: Partial<Block>): Block {
  return { id: `b${from}`, orgId: "org", memberId: "m", deviceId: "d", revision: 1, start: START + from * MIN, end: START + to * MIN, kind: "work", deleted: false, ...fields };
}

describe("the hour card's parts", () => {
  it("keeps every block joined into one piece of work, in order, with its app, title and times", () => {
    const work = { label: "Invented cut-off testing", projectId: "p1" };
    const [entry, ...rest] = timeline([
      block(0, 55, { ...work, app: "Excel", title: "Invented workbook" }),
      block(55, 80, { ...work, app: "CaseWare", title: "Invented audit file" }),
      block(80, 90, { ...work, app: "Outlook" }),
    ]);
    expect(rest).toEqual([]);
    expect(entry!.kind === "work" && entry!.parts).toEqual([
      { app: "Excel", title: "Invented workbook", start: START, end: START + 55 * MIN },
      { app: "CaseWare", title: "Invented audit file", start: START + 55 * MIN, end: START + 80 * MIN },
      { app: "Outlook", title: "Outlook", start: START + 80 * MIN, end: START + 90 * MIN },
    ]);
  });
});
