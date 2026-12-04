import { and, eq } from "drizzle-orm";
import { appDb, type Db } from "../db/client";
import * as s from "../db/schema";
import { AccessError, requireMemberInScope, type Session } from "./access";
import { asWriter, audit } from "./catalog";

/** Signs one of a person's computers out of the firm: its token stops working at once. Row-level security checks the admin's scope again. */
export function revokeDevice(session: Session, deviceId: string, db: Db = appDb(), now = Date.now()) {
  return asWriter(session, db, async (tx, t, access) => {
    const [device] = await tx.select().from(s.devices).where(and(eq(s.devices.id, deviceId), eq(s.devices.orgId, access.org.id)));
    if (!device) throw new AccessError("That computer is outside your admin scope");
    requireMemberInScope(t, access, device.memberId);
    if (device.revokedAt) return;
    const member = t.members.find((m) => m.id === device.memberId)!;
    await tx.update(s.devices).set({ revokedAt: new Date(now) }).where(eq(s.devices.id, deviceId));
    await audit(tx, access, "device.revoked", `device:${deviceId}`, `${member.name}’s ${device.name}`);
  });
}
