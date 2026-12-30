import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { AccessError } from "@/lib/data/access";
import { ValidationError } from "@/lib/data/catalog";
import { setAppExclusion, updatePolicy } from "@/lib/data/settings";
import { appDb } from "@/lib/db/client";
import { desktopSync } from "@/lib/desktop-sync";
import { membership } from "@/lib/work-email";
import { seededDatabase } from "./db";

vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));

it("only owners change capture rules, which survive unrelated settings saves and cover delayed uploads", async () => {
  const { db, pool, tables, drop } = await seededDatabase();
  vi.mocked(appDb).mockReturnValue(db);
  const org = tables.orgs[0]!;
  const person = tables.members.find((m) => m.orgId === org.id && m.status === "active" && m.role === "employee")!;
  const owner = { memberId: tables.members.find((m) => m.orgId === org.id && m.role === "owner")!.id };
  const me = { memberId: person.id, orgId: org.id };
  const admin = { memberId: tables.members.find((m) => m.orgId === org.id && m.role === "admin")!.id };
  const start = Date.now();
  const now = vi.spyOn(Date, "now").mockReturnValue(start);
  try {
    await pool.query("update members set clerk_subject = 'sample' where id = $1", [me.memberId]);
    await expect(setAppExclusion(admin, "Sample editor", true, db)).rejects.toThrow(AccessError);
    await expect(setAppExclusion(me, "Sample editor", true, db)).rejects.toThrow(AccessError);
    await expect(setAppExclusion(owner, "  ", true, db)).rejects.toThrow(ValidationError);
    await setAppExclusion(owner, "  Sample editor  ", true, db);
    await expect(setAppExclusion(owner, "SAMPLE EDITOR", true, db)).rejects.toThrow(ValidationError);
    await updatePolicy(owner, { ...org.policy, leaveTypes: [...org.policy.leaveTypes, "Study day"] }, db);
    const expected = [{ name: "Sample editor", from: start }];
    expect(await desktopSync(me)).toMatchObject({ appRules: expected });
    expect(await membership({ subject: "sample", email: person.email, sessionId: "sample", signedInAt: start })).toMatchObject({ status: 200, member: { appRules: expected } });
    const deviceId = randomUUID();
    const send = (id: string, time: number) => desktopSync(me, { deviceId, platform: "windows", appVersion: "2", blocks: [{
      id, revision: 1, startMs: time, endMs: time + 60_000, kind: "work", label: "Worked on a document", summary: null,
      app: "Sample Editor", clientId: null, projectId: null, confidence: null, deleted: false,
    }] });
    await send("before", start - 60_000);
    await send("excluded", start);
    now.mockReturnValue(start + 120_000);
    await setAppExclusion(owner, "Sample editor", false, db);
    await send("arrived-late", start + 60_000);
    await send("after", start + 120_000);
    const work = await pool.query("select start from blocks where device_id = $1 and not deleted order by start", [deviceId]);
    expect(work.rows.map((row) => +row.start)).toEqual([start - 60_000, start + 120_000]);
    expect((await pool.query("select id from audit_log where actor_id = $1 and action = 'org.policy_changed' and detail like '%Sample editor%'", [owner.memberId])).rowCount).toBe(2);
  } finally {
    now.mockRestore();
    await pool.end();
    await drop();
  }
});
