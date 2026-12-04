import { createHash, randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approveTimesheets, rejectTimesheet, reopenTimesheet, revokeDevice } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { asMember } from "@/lib/db/client";
import type { Db } from "@/lib/db/client";
import {
  exchange,
  getMe,
  getTimesheet,
  heartbeat,
  issueCode,
  isLoopback,
  OrgError,
  parseConnect,
  putBlocks,
  putTimesheet,
  sha256,
  signOutDevice,
  takeBack,
  type ConnectRequest,
} from "@/lib/org/api";
import { NOW, seededDatabase } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const member = (name: string) => env.tables.members.find((m) => m.name === name)!.id;
const GRACE = () => member("Grace Mukamana");

beforeAll(async () => {
  env = await seededDatabase();
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

const failure = (p: Promise<unknown>) => p.then(() => null, (e: OrgError) => e);

/** Runs the app's side of the connect flow: a real PKCE verifier, a code from the connect page, the exchange. */
async function connect(memberId: string, db: Db, deviceName = "KV-TEST-01") {
  const verifier = randomBytes(32).toString("base64url");
  const request: ConnectRequest = {
    redirectUri: "http://127.0.0.1:49152/callback",
    codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
    state: randomBytes(8).toString("base64url"),
    deviceName,
    platform: "macos",
    appVersion: "2.1.0",
  };
  const code = await issueCode(db, memberId, request, NOW);
  const out = await exchange(db, { code, code_verifier: verifier, redirect_uri: request.redirectUri }, NOW);
  return { ...out, request, verifier, bearer: `Bearer ${out.token}` };
}

const rollups = async (memberId: string, date: string) =>
  (await env.db.execute(sql`select project_id, seconds, billable_seconds, idle_seconds from daily_rollups where member_id = ${memberId} and date = ${date}`))
    .rows as { project_id: string | null; seconds: number; billable_seconds: number; idle_seconds: number }[];

const storedBlock = async (memberId: string, id: string) =>
  (await env.db.execute(sql`select revision, deleted, label, app, title, site_domain, evidence from blocks where member_id = ${memberId} and id = ${id}`)).rows[0] as
    | { revision: number; deleted: boolean; label: string | null; app: string | null; title: string | null; site_domain: string | null; evidence: string[] | null }
    | undefined;

const audits = async (action: string) =>
  (await env.db.execute(sql`select actor_id, target, detail from audit_log where action = ${action} order by at, id`)).rows as { actor_id: string; target: string; detail: string | null }[];

let seq = 0;
/** An invented block on a Tuesday nobody seeded: 2026-10-06, Kigali time. */
const block = (over: Record<string, unknown> = {}) => ({
  id: `t-${++seq}`,
  revision: 1,
  start: "2026-10-06T09:00:00+02:00",
  end: "2026-10-06T09:45:00+02:00",
  kind: "work",
  label: "Fieldwork plan for Northgate",
  summary: "Drafted the fieldwork plan.",
  app: "Word",
  title: "fieldwork-plan.docx",
  siteDomain: null,
  projectId: null,
  confidence: 0.9,
  evidence: ["keyword:NGT"],
  deleted: false,
  ...over,
});

describe("the connect link", () => {
  const good = {
    redirect_uri: "http://127.0.0.1:51234/callback",
    code_challenge: "A".repeat(43),
    code_challenge_method: "S256",
    state: "st",
    device_name: "KV-TEST-01",
    platform: "macos",
    app_version: "2.1.0",
  };

  it("accepts only a loopback redirect on an explicit port", () => {
    expect(isLoopback("http://127.0.0.1:51234/callback")).toBe(true);
    expect(isLoopback("http://[::1]:80/callback")).toBe(true);
    for (const bad of [
      "https://127.0.0.1:51234/callback",
      "http://127.0.0.1/callback",
      "http://127.0.0.1:51234/other",
      "http://127.0.0.1:51234/callback?x=1",
      "http://localhost:51234/callback",
      "http://evil.example:51234/callback",
      "http://127.0.0.1.evil.example/callback",
      "not a url",
    ]) {
      expect(isLoopback(bad), bad).toBe(false);
    }
  });

  it("accepts a well-formed request and refuses anything else", () => {
    expect(parseConnect(good)).not.toBeNull();
    const bad = (over: Record<string, string>) => expect(parseConnect({ ...good, ...over }), JSON.stringify(over)).toBeNull();
    bad({ redirect_uri: "https://example.com/callback" });
    bad({ code_challenge_method: "plain" });
    bad({ code_challenge: "too-short" });
    bad({ platform: "android" });
    bad({ app_version: "2.1" });
    bad({ device_name: "" });
  });
});

describe("connecting a computer", () => {
  it("hands a token for a one-time code, stores only its hash, and audits the connection", async () => {
    const { token, deviceId, org, member: who, bearer } = await connect(GRACE(), env.db);
    expect(token).toHaveLength(43);
    expect(org.shortName).toBe(env.tables.orgs[0]!.shortName);
    expect(who.email).toBe(env.tables.members.find((m) => m.id === GRACE())!.email);
    const [device] = (await env.db.execute(sql`select name, token_hash, revoked_at from devices where id = ${deviceId}`)).rows as { name: string; token_hash: string; revoked_at: null }[];
    expect(device!.name).toBe("KV-TEST-01");
    expect(device!.token_hash).toBe(sha256(token));
    expect(device!.revoked_at).toBeNull();
    expect(await getMe(env.db, bearer, NOW)).toMatchObject({ member: { id: GRACE() } });
    const rows = await audits("device.connected");
    expect(rows.some((r) => r.target === `device:${deviceId}` && r.actor_id === GRACE())).toBe(true);
  });

  it("refuses a wrong verifier, a wrong redirect and an expired code, and spends every code once", async () => {
    const verifier = randomBytes(32).toString("base64url");
    const request: ConnectRequest = {
      redirectUri: "http://127.0.0.1:49153/callback",
      codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
      state: "s",
      deviceName: "KV-TEST-02",
      platform: "windows",
      appVersion: "2.1.0",
    };
    const code = await issueCode(env.db, GRACE(), request, NOW);
    const wrong = randomBytes(32).toString("base64url");
    const e1 = await failure(exchange(env.db, { code, code_verifier: wrong, redirect_uri: request.redirectUri }, NOW));
    expect(e1).toMatchObject({ status: 422, code: "invalid", fields: { code_verifier: expect.stringContaining("Sign in again") } });
    // The code is spent even though the exchange failed.
    const e2 = await failure(exchange(env.db, { code, code_verifier: verifier, redirect_uri: request.redirectUri }, NOW));
    expect(e2).toMatchObject({ status: 422, fields: { code: expect.stringContaining("expired or was already used") } });

    const code2 = await issueCode(env.db, GRACE(), request, NOW);
    const e3 = await failure(exchange(env.db, { code: code2, code_verifier: verifier, redirect_uri: "http://127.0.0.1:9/callback" }, NOW));
    expect(e3).toMatchObject({ status: 422, fields: { redirect_uri: expect.stringContaining("another window") } });

    const code3 = await issueCode(env.db, GRACE(), request, NOW);
    const e4 = await failure(exchange(env.db, { code: code3, code_verifier: verifier, redirect_uri: request.redirectUri }, NOW + 61_000));
    expect(e4).toMatchObject({ status: 422, fields: { code: expect.stringContaining("expired or was already used") } });
  });

  it("tells a deactivated member their account is off", async () => {
    await env.db.execute(sql`update members set status = 'deactivated' where id = ${GRACE()}`);
    try {
      const e = await failure(connect(GRACE(), env.db));
      expect(e).toMatchObject({ status: 403, code: "deactivated" });
    } finally {
      await env.db.execute(sql`update members set status = 'active' where id = ${GRACE()}`);
    }
  });
});

describe("reading the org", () => {
  it("returns the policy, the person's projects for today and the deadline", async () => {
    const { bearer } = await connect(GRACE(), env.db);
    const me = await getMe(env.db, bearer, NOW);
    expect(me.org.policy).toEqual({ timeZone: "Africa/Kigali", coreStart: 480, coreEnd: 1020, workingDays: [1, 2, 3, 4, 5] });
    expect(me.sharing).toEqual({ titles: "full" });
    expect(me.timesheetDeadline).toEqual({ weekday: 5, minutes: 1080 });

    const ownTeams = env.tables.teamMembers.filter((r) => r.memberId === GRACE()).map((r) => r.teamId);
    const assigned = new Set(env.tables.assignments.filter((a) => (a.memberId === GRACE() || (a.teamId && ownTeams.includes(a.teamId)))).map((a) => a.projectId));
    const expected = env.tables.projects.filter((p) => !p.archivedAt && (!p.billable || assigned.has(p.id)));
    expect(me.projects.map((p) => p.id).sort()).toEqual(expected.map((p) => p.id).sort());
    const sample = me.projects.find((p) => p.billable)!;
    expect(sample.client).toMatchObject({ id: expect.any(String), name: expect.any(String), aliases: expect.any(Array), domains: expect.any(Array) });
  });

  it("signs out unknown, malformed and revoked tokens with one message", async () => {
    for (const header of [null, "Bearer nope", `Bearer ${"A".repeat(43)}`]) {
      const e = await failure(getMe(env.db, header, NOW));
      expect(e).toMatchObject({ status: 401, code: "signed_out", message: expect.stringContaining("Sign in again") });
    }
    const { bearer, deviceId } = await connect(GRACE(), env.db);
    await env.db.execute(sql`update devices set revoked_at = now() where id = ${deviceId}`);
    const e = await failure(getMe(env.db, bearer, NOW));
    expect(e).toMatchObject({ status: 401, code: "signed_out" });
  });

  it("tells a deactivated member their account is off, on every call", async () => {
    const { bearer } = await connect(GRACE(), env.db);
    await env.db.execute(sql`update members set status = 'deactivated' where id = ${GRACE()}`);
    try {
      const e = await failure(getMe(env.db, bearer, NOW));
      expect(e).toMatchObject({ status: 403, code: "deactivated" });
    } finally {
      await env.db.execute(sql`update members set status = 'active' where id = ${GRACE()}`);
    }
  });
});

describe("presence", () => {
  it("stamps the device and takes the app's version, and refuses a bad heartbeat in words", async () => {
    const { bearer, deviceId } = await connect(GRACE(), env.db);
    await heartbeat(env.db, bearer, { appVersion: "2.1.1", platform: "macos", at: new Date(NOW).toISOString() }, NOW);
    const [d] = (await env.db.execute(sql`select last_seen_at, app_version from devices where id = ${deviceId}`)).rows as { last_seen_at: Date; app_version: string }[];
    expect(d!.last_seen_at.getTime()).toBe(NOW);
    expect(d!.app_version).toBe("2.1.1");
    const e = await failure(heartbeat(env.db, bearer, { appVersion: "2.1.1", platform: "toaster" }, NOW));
    expect(e).toMatchObject({ status: 422, code: "invalid", fields: { platform: expect.stringContaining("windows, macos or linux") } });
  });
});

describe("uploading blocks", () => {
  it("upserts by revision, replays as stale, and rebuilds the day it touched", async () => {
    const { bearer } = await connect(GRACE(), env.db, "KV-TEST-03");
    const me = await getMe(env.db, bearer, NOW);
    const project = me.projects.find((p) => p.billable)!;
    const b1 = block({ projectId: project.id });
    const b2 = block({ start: "2026-10-06T09:45:00+02:00", end: "2026-10-06T10:00:00+02:00", kind: "idle", label: null, summary: null, app: null, title: null, projectId: null, confidence: null, evidence: null });

    expect(await putBlocks(env.db, bearer, { blocks: [b1, b2] })).toEqual({ accepted: 2, stale: 0 });
    let rows = await rollups(GRACE(), "2026-10-06");
    expect(rows.find((r) => r.project_id === project.id)).toMatchObject({ seconds: 2700, billable_seconds: 2700 });
    expect(rows.find((r) => r.project_id === null)).toMatchObject({ idle_seconds: 900 });

    expect(await putBlocks(env.db, bearer, { blocks: [b1, b2] })).toEqual({ accepted: 0, stale: 2 });
    expect(await putBlocks(env.db, bearer, { blocks: [{ ...b1, revision: 0 }] })).toEqual({ accepted: 0, stale: 1 });

    const b3 = block({ start: "2026-10-06T10:00:00+02:00", end: "2026-10-06T10:30:00+02:00", projectId: project.id });
    expect(await putBlocks(env.db, bearer, { blocks: [b3] })).toEqual({ accepted: 1, stale: 0 });
    rows = await rollups(GRACE(), "2026-10-06");
    expect(rows.find((r) => r.project_id === project.id)!.seconds).toBe(4500);

    // A deletion blanks the stored block and drops it from the day.
    expect(await putBlocks(env.db, bearer, { blocks: [{ ...b1, revision: 2, deleted: true }] })).toEqual({ accepted: 1, stale: 0 });
    const blank = await storedBlock(GRACE(), b1.id as string);
    expect(blank).toMatchObject({ revision: 2, deleted: true, label: null, app: null, title: null, site_domain: null, evidence: null });
    rows = await rollups(GRACE(), "2026-10-06");
    expect(rows.find((r) => r.project_id === project.id)!.seconds).toBe(1800);

    // A moved block rebuilds the day it left as well as the day it joined.
    expect(await putBlocks(env.db, bearer, { blocks: [{ ...b3, revision: 2, start: "2026-10-07T10:00:00+02:00", end: "2026-10-07T10:30:00+02:00" }] })).toEqual({ accepted: 1, stale: 0 });
    rows = await rollups(GRACE(), "2026-10-06");
    expect(rows.find((r) => r.project_id === project.id)).toBeUndefined();
    rows = await rollups(GRACE(), "2026-10-07");
    expect(rows.find((r) => r.project_id === project.id)!.seconds).toBe(1800);

    expect((await audits("blocks.uploaded")).length).toBeGreaterThan(0);
  });

  it("drops titles while the firm minimises them, and keeps the rest", async () => {
    const { bearer } = await connect(GRACE(), env.db);
    const me = await getMe(env.db, bearer, NOW);
    await env.db.execute(sql`update orgs set title_sharing = 'minimised' where id = ${env.tables.orgs[0]!.id}`);
    try {
      expect((await getMe(env.db, bearer, NOW)).sharing.titles).toBe("minimised");
      const b = block({ projectId: me.projects[0]!.id, siteDomain: "northgate.example" });
      await putBlocks(env.db, bearer, { blocks: [b] });
      const stored = await storedBlock(GRACE(), b.id as string);
      expect(stored).toMatchObject({ title: null, app: "Word", site_domain: "northgate.example" });
    } finally {
      await env.db.execute(sql`update orgs set title_sharing = 'full' where id = ${env.tables.orgs[0]!.id}`);
    }
  });

  it("refuses bad blocks by name, and too many at once", async () => {
    const { bearer } = await connect(GRACE(), env.db);
    const e1 = await failure(putBlocks(env.db, bearer, { blocks: [block({ start: "2026-10-06T23:30:00+02:00", end: "2026-10-07T00:15:00+02:00" })] }));
    expect(e1).toMatchObject({ status: 422, fields: { "blocks.0.end": expect.stringContaining("midnight") } });
    const e2 = await failure(putBlocks(env.db, bearer, { blocks: [block({ end: "2026-10-06T11:00:00+02:00" })] }));
    expect(e2).toMatchObject({ status: 422, fields: { "blocks.0.end": expect.stringContaining("at most an hour") } });
    const e3 = await failure(putBlocks(env.db, bearer, { blocks: [block({ projectId: randomUUID() })] }));
    expect(e3).toMatchObject({ status: 422, fields: { "blocks.0.projectId": expect.stringContaining("log time to") } });
    const dup = block();
    const e4 = await failure(putBlocks(env.db, bearer, { blocks: [dup, { ...dup }] }));
    expect(e4).toMatchObject({ status: 422, fields: { "blocks.1.id": expect.stringContaining("same id") } });
    const e5 = await failure(putBlocks(env.db, bearer, { blocks: Array.from({ length: 501 }, () => block()) }));
    expect(e5).toMatchObject({ status: 413, code: "too_many" });
  });
});

describe("timesheets", () => {
  const WEEK = "2026-10-05";
  let bearer: string;
  let project: string;

  beforeAll(async () => {
    ({ bearer } = await connect(GRACE(), env.db, "KV-TEST-04"));
    project = (await getMe(env.db, bearer, NOW)).projects.find((p) => p.billable)!.id;
  });

  const line = (over: Record<string, unknown> = {}) => ({ date: "2026-10-06", projectId: project, hours: 7.5, description: "Drafted the audit plan", ...over });
  const stored = async () =>
    (await env.db.execute(sql`select id, version, status from timesheets where member_id = ${GRACE()} and week_start = ${WEEK}`)).rows[0] as { id: string; version: number; status: string };

  it("starts missing, then saves a draft, submits, takes back and resubmits, with versions throughout", async () => {
    expect(await getTimesheet(env.db, bearer, WEEK)).toEqual({ status: "missing", version: 0, reviewNote: null, submittedAt: null, lines: [] });

    const draft = await putTimesheet(env.db, bearer, WEEK, { version: 0, lines: [line()] }, NOW);
    expect(draft).toMatchObject({ status: "draft", version: expect.any(Number), lines: [line()] });
    expect((await getTimesheet(env.db, bearer, WEEK)).lines).toEqual([line()]);

    const stale = await failure(putTimesheet(env.db, bearer, WEEK, { version: 0, lines: [line()] }, NOW));
    expect(stale).toMatchObject({ status: 409, code: "conflict", message: expect.stringContaining("changed since") });

    const sent = await putTimesheet(env.db, bearer, WEEK, { version: draft.version, lines: [line()], submit: true }, NOW);
    expect(sent).toMatchObject({ status: "submitted", submittedAt: expect.any(String), reviewNote: null });

    const sentAgain = await failure(putTimesheet(env.db, bearer, WEEK, { version: sent.version, lines: [line()] }, NOW));
    expect(sentAgain).toMatchObject({ status: 409, message: expect.stringContaining("Take it back first") });

    const back = await takeBack(env.db, bearer, WEEK, { version: sent.version });
    expect(back).toMatchObject({ status: "draft", submittedAt: null });
    expect((await audits("timesheet.taken_back")).length).toBe(1);

    const again = await putTimesheet(env.db, bearer, WEEK, { version: back.version, lines: [line()], submit: true }, NOW);
    expect(again.status).toBe("submitted");
    expect((await audits("timesheet.submitted")).length).toBe(2);
  });

  it("locks an approved week, and lets a sent-back week be fixed and sent again", async () => {
    const owner = { memberId: member("Paul Mwangi") };
    let sheet = await stored();
    await approveTimesheets(owner, [{ id: sheet.id, version: sheet.version }], env.db);
    const approved = await getTimesheet(env.db, bearer, WEEK);
    expect(approved.status).toBe("approved");
    const locked = await failure(putTimesheet(env.db, bearer, WEEK, { version: approved.version, lines: [line()] }, NOW));
    expect(locked).toMatchObject({ status: 409, message: expect.stringContaining("approved and locked") });
    const noTakeBack = await failure(takeBack(env.db, bearer, WEEK, { version: approved.version }));
    expect(noTakeBack).toMatchObject({ status: 409, message: expect.stringContaining("already approved") });

    sheet = await stored();
    await reopenTimesheet(owner, { id: sheet.id, version: sheet.version }, "The client re-billed the week", env.db);
    const reopened = await getTimesheet(env.db, bearer, WEEK);
    const back = await takeBack(env.db, bearer, WEEK, { version: reopened.version });
    const fixed = await putTimesheet(env.db, bearer, WEEK, { version: back.version, lines: [line({ hours: 8 })], submit: true }, NOW);
    sheet = await stored();
    await rejectTimesheet(owner, { id: sheet.id, version: fixed.version }, "Friday is missing", env.db);
    const rejected = await getTimesheet(env.db, bearer, WEEK);
    expect(rejected).toMatchObject({ status: "rejected", reviewNote: "Friday is missing" });

    const resent = await putTimesheet(env.db, bearer, WEEK, { version: rejected.version, lines: [line(), line({ date: "2026-10-09", hours: 4 })], submit: true }, NOW);
    expect(resent).toMatchObject({ status: "submitted", reviewNote: null, lines: [line(), line({ date: "2026-10-09", hours: 4 })] });
  });

  it("refuses bad weeks, hours, dates and projects in words", async () => {
    const e1 = await failure(getTimesheet(env.db, bearer, "2026-10-06"));
    expect(e1).toMatchObject({ status: 422, fields: { weekStart: expect.stringContaining("Monday") } });
    const cases: [unknown, string, string][] = [
      [{ version: 0, lines: [line({ hours: 0.3 })] }, "lines.0.hours", "quarter hours"],
      [{ version: 0, lines: [line({ hours: 25 })] }, "lines.0.hours", "quarter hours"],
      [{ version: 0, lines: [line({ hours: 12 }), line({ projectId: randomUUID(), hours: 12.5 })] }, "lines.1.hours", "more than 24"],
      [{ version: 0, lines: [line({ date: "2026-10-12" })] }, "lines.0.date", "in this week"],
      [{ version: 0, lines: [line(), line()] }, "lines.1.projectId", "already a line"],
      [{ version: 0, lines: [line({ projectId: randomUUID() })] }, "lines.0.projectId", "log time to"],
      [{ version: 0, lines: [], submit: true }, "lines", "Add your hours"],
      [{ lines: [line()] }, "version", "version"],
    ];
    for (const [body, field, words] of cases) {
      const e = await failure(putTimesheet(env.db, bearer, "2026-10-12", body, NOW));
      expect(e, JSON.stringify(body)).toMatchObject({ status: 422, code: "invalid" });
      expect(e!.fields![field], field).toContain(words);
    }
  });
});

describe("signing computers out", () => {
  it("Sign out in the app revokes its own token at once", async () => {
    const { bearer, deviceId } = await connect(GRACE(), env.db);
    await signOutDevice(env.db, bearer, NOW);
    const e = await failure(getMe(env.db, bearer, NOW));
    expect(e).toMatchObject({ status: 401, code: "signed_out" });
    const [d] = (await env.db.execute(sql`select revoked_at from devices where id = ${deviceId}`)).rows as { revoked_at: Date }[];
    expect(d!.revoked_at).not.toBeNull();
    const rows = await audits("device.revoked");
    expect(rows.some((r) => r.target === `device:${deviceId}`)).toBe(true);
  });

  it("an admin signs a computer out from the person's page, only inside their scope", async () => {
    const { bearer, deviceId } = await connect(GRACE(), env.db);
    await revokeDevice({ memberId: member("Paul Mwangi") }, deviceId, env.db, NOW);
    const e = await failure(getMe(env.db, bearer, NOW));
    expect(e).toMatchObject({ status: 401, code: "signed_out" });

    // Diane admins Audit and Tax, not Advisory, so Tomás's computer is out of reach.
    const tomas = env.tables.devices.find((d) => d.memberId === member("Tomás Herrera"))!;
    await expect(revokeDevice({ memberId: member("Diane Ingabire") }, tomas.id, env.db, NOW)).rejects.toThrow(AccessError);
    // Grace is in her teams.
    const graceDevice = env.tables.devices.find((d) => d.memberId === GRACE())!;
    await revokeDevice({ memberId: member("Diane Ingabire") }, graceDevice.id, env.db, NOW);
    const [d] = (await env.db.execute(sql`select revoked_at from devices where id = ${graceDevice.id}`)).rows as { revoked_at: Date }[];
    expect(d!.revoked_at).not.toBeNull();
  });
});

describe("member isolation in Postgres", () => {
  it("shows a member only their own blocks, timesheets and devices, whatever the query", async () => {
    const other = member("Tomás Herrera");
    const count = (query: string) =>
      asMember(env.db, other, async (tx) => ((await tx.execute(sql.raw(query))).rows[0] as { n: number }).n);
    expect(await count(`select count(*)::int as n from blocks where member_id = '${GRACE()}'`)).toBe(0);
    expect(await count(`select count(*)::int as n from timesheets where member_id = '${GRACE()}'`)).toBe(0);
    expect(await count(`select count(*)::int as n from devices where member_id = '${GRACE()}'`)).toBe(0);
    expect(await count(`select count(*)::int as n from members`)).toBe(1);
    expect(await count(`select count(*)::int as n from orgs`)).toBe(1);
  });

  it("stops a member writing another member's rows, with raw SQL", async () => {
    const other = member("Tomás Herrera");
    const orgId = env.tables.orgs[0]!.id;
    const deviceId = env.tables.devices.find((d) => d.memberId === other)!.id;
    await expect(
      asMember(env.db, other, (tx) =>
        tx.execute(sql`insert into blocks (id, org_id, member_id, device_id, revision, start, "end", kind, deleted)
          values ('stolen', ${orgId}, ${GRACE()}, ${deviceId}, 1, now(), now(), 'work', false)`),
      ),
    ).rejects.toThrow(/row-level security/);
    const updated = await asMember(env.db, other, async (tx) =>
      (await tx.execute(sql`update timesheets set status = 'approved' where member_id = ${GRACE()} returning id`)).rows,
    );
    expect(updated).toEqual([]);
    await expect(asMember(env.db, other, (tx) => tx.execute(sql`select count(*) from connect_codes`))).rejects.toThrow(/permission denied/);
  });
});
