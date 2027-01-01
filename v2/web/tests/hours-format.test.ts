import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { askReports } from "@/lib/data/askReports";
import { toCsv } from "@/lib/export";
import { clock, hoursText, hrs, longDate, roundHours, usd } from "@/lib/format";
import { Hours, hours, peopleTable } from "@/lib/tables";

const root = path.resolve(__dirname, "..");

function sources(dir: string): string[] {
  return readdirSync(path.join(root, dir)).flatMap((name) => {
    const rel = path.join(dir, name);
    if (statSync(path.join(root, rel)).isDirectory()) return name === "db" ? [] : sources(rel);
    return /\.tsx?$/.test(name) ? [rel] : [];
  });
}

/** Hand-written ways to turn seconds into text. Time is written through lib/format.ts only. */
const STRAY = [
  /toFixed\(/,
  /Fraction[A-Za-z]*Digits/,
  /\}\s?(?:h|hrs|min|mins|minutes)\b(?!=)/,
  /[0-9]\s?(?:h|hrs|min|mins)\b/,
  /Math\.round\([^)]*\/\s*(?:3600|360|60|36)\b/,
  /\/\s*60\s*\/\s*60\b/,
  /\/\s*(?:3_?600|HOUR|SECONDS_PER_HOUR)\b/,
  /\}\s?hr\b/,
  /\{(?![^}]*\bhoursText\()[^}]*\}\s+hours\b/,
  /\{(?![^}]*\bhoursText\()[^}]*\}\s*<small>h<\/small>/,
];

const ALLOWED: [file: string, line: string][] = [
  ["lib/tables.ts", "toFixed(2)"],
  ["lib/data/seed.ts", "Math.round((r.seconds / 3600) * 4) / 4"],
  ["app/(admin)/attendance/AttendanceScreen.tsx", "color-mix"],
  ["lib/data/queries.ts", "tracked: trackedSeconds.map((seconds) => seconds / 3600),"],
];

const strays = (file: string, text: string) =>
  text.split("\n").flatMap((line, i) => {
    if (file === "lib/format.ts" || /^\s*(\/\/|\*|\/\*)/.test(line)) return [];
    if (ALLOWED.some(([f, part]) => f === file && line.includes(part))) return [];
    return STRAY.some((re) => re.test(line)) ? [`${file}:${i + 1}: ${line.trim()}`] : [];
  });

describe("hours format", () => {
  it("formats each firm's local clock after a zone change and keeps calendar dates in UTC", () => {
    const instant = Date.UTC(2030, 0, 1, 23, 15);
    expect(clock(instant, "UTC")).toBe("11:15 PM");
    expect(clock(instant, "Africa/Kigali")).toBe("1:15 AM");
    expect(clock(instant, "UTC")).toBe("11:15 PM");
    expect(longDate("2030-01-01")).toBe("Tuesday 1 January");
  });

  it("writes decimal hours with two places everywhere, rounded once", () => {
    expect(hrs(46_550)).toBe("12.93 h");
    expect(hrs(0)).toBe("0.00 h");
    expect(hrs(900)).toBe("0.25 h");
    expect(hrs(4_445_820)).toBe("1,234.95 h");
    expect(hoursText(108_900)).toBe("30.25");
    expect(roundHours(46_550)).toBe(12.93);
  });

  it("gives an export the same figure the screen shows", () => {
    expect(String(hours(46_550))).toBe("12.93");
    const table = { name: "Hours", columns: ["Person", "Hours"], rows: [["Grace", new Hours(12.9)], ["Eric", hours(108_900)]] };
    expect(toCsv(table)).toContain("Grace,12.90\r\n");
    expect(toCsv(table)).toContain("Eric,30.25\r\n");
  });

  it("writes the People export in the same hours as the People screen", () => {
    const row = { name: "Grace Uwase", title: "Partner", teams: ["Advisory"], seconds: 46_550, idleSeconds: 900, unattributedSeconds: 108_900, billableShare: 0.5, timesheet: null };
    const [cells] = peopleTable([row as never], "week").rows;
    expect([cells![3], cells![5], cells![6]].map(String)).toEqual([hoursText(46_550), hoursText(900), hoursText(108_900)]);
  });

  it("does not call a change of seconds a change of hours in an Ask answer", () => {
    const acme = { id: "c1", name: "Acme", billable: true, seconds: 7210, previousSeconds: 7200, projects: [], contributors: [] };
    const data = { previousWeekStart: "2031-06-02", previousThrough: "2031-06-04", current: { seconds: 7210, billableSeconds: 7210, approved: 0, unattributedSeconds: 0 }, previous: { seconds: 7200, billableSeconds: 7200, approved: 0, unattributedSeconds: 0 }, clients: [acme], people: [] } as never;
    const hours = askReports(data, "How many hours did the firm record this week?");
    expect(askReports(data, "Compare that with last week", hours).text).toBe("Recorded time was the same as at this point last week.");
    expect(askReports(data, "Which client grew most this week?").text).toBe("None of the clients recorded more hours than at this point last week.");
    expect(askReports(data, "Which client had the most hours?").text).toBe("Acme accounted for 2.00 h in both weeks.");
    expect(askReports(data, "How many hours did the firm record this week?").text).toBe(`The team recorded ${hrs(7210)} this week.`);
    expect(askReports(data, "How much time had no client?").text).toBe("0.00 h had no client, compared with 0.00 h at this point last week.");
  });

  it("finds a hand-written time format", () => {
    for (const line of ["`${hours} h`", "{Math.round(s / 3600)} h", "`${h} h ${m} min`", "x.toFixed(1)", "maximumFractionDigits: 1", "Over 45 h", "Math.round(s / 60)", "`${(s / 3600).toLocaleString(\"en-GB\")} hours`", "{total(o) / 3600}<small>h</small>", "`${s / 3_600} hours`", "const h = s / 3600;", "`${x} hr`", "`${n} hours`", "<span>{n} hours</span>", "{n}<small>h</small>", "const h = s / HOUR;", "Math.round(seconds / 36) / 100", "const h = seconds / 60 / 60;"]) {
      expect(strays("app/x.tsx", line), line).toHaveLength(1);
    }
    for (const line of ["{hrs(s)}", "`${hoursText(s)} hours are still waiting`", "{hoursText(s)}<small>h</small>", "<input min={startsOn} />", "// 4 h 43 min"]) {
      expect(strays("app/x.tsx", line), line).toHaveLength(0);
    }
  });

  it("has no hand-written time format in the screens, summaries or exports", () => {
    const found = [...sources("app"), ...sources("lib")].flatMap((file) => strays(file.split(path.sep).join("/"), readFileSync(path.join(root, file), "utf8")));
    expect(found).toEqual([]);
  });
});

it("keeps sub-cent usage visible and shows whole dollars with cents", () => {
  expect(usd(0.000001)).toBe("$0.000001");
  expect(usd(10)).toBe("$10.00");
});
