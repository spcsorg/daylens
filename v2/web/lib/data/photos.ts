import { and, eq } from "drizzle-orm";
import { appDb, asAdmin, type Db } from "../db/client";
import * as s from "../db/schema";
import type { Session } from "./access";
import { ValidationError } from "./catalog";

/** People's photos. Everyone at a firm may see their colleagues', and nobody else can: drizzle/0036_photos.sql checks it again. */

/** Who has a photo, and when it was saved, so a new one is fetched again. */
export function getPhotos(session: Session, db: Db = appDb()): Promise<Record<string, number>> {
  return asAdmin(db, session.memberId, async (tx) => {
    const rows = await tx.select({ id: s.photos.memberId, at: s.photos.savedAt }).from(s.photos);
    return Object.fromEntries(rows.map((r) => [r.id, r.at.getTime()]));
  });
}

export function getPhoto(session: Session, memberId: string, db: Db = appDb()): Promise<Buffer | null> {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(memberId)) return Promise.resolve(null);
  return asAdmin(db, session.memberId, async (tx) => {
    const [row] = await tx.select({ jpeg: s.photos.jpeg }).from(s.photos).where(eq(s.photos.memberId, memberId));
    return row?.jpeg ?? null;
  });
}

export type PhotoRow = { email: string; photo: string };

/** The bytes of a small JPEG, or null for anything else, such as the initials Odoo draws for someone without a photo. */
function jpeg(photo: string): Buffer | null {
  const bytes = Buffer.from(photo, "base64");
  return bytes.length <= 100_000 && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? bytes : null;
}

/** For the operator, on the server's own connection: these photos become all the photos the firm has, matched by work email. */
export function loadPhotos(db: Db, name: string, rows: PhotoRow[], { apply = false } = {}) {
  return db.transaction(async (tx) => {
    const orgs = await tx.select({ id: s.orgs.id }).from(s.orgs).where(eq(s.orgs.name, name));
    if (orgs.length !== 1) throw new ValidationError({ name: orgs.length ? `${orgs.length} firms are named “${name}”. Rename one first.` : `No firm is named “${name}”.` });
    const orgId = orgs[0]!.id;
    const people = await tx.select({ id: s.members.id, email: s.members.email }).from(s.members)
      .where(and(eq(s.members.orgId, orgId), eq(s.members.status, "active"), eq(s.members.support, false)));
    const byEmail = new Map(people.map((m) => [m.email.trim().toLowerCase(), m.id]));
    const found = new Map<string, Buffer>();
    let notPhotos = 0, strangers = 0;
    for (const { email, photo } of rows) {
      const memberId = byEmail.get(email.trim().toLowerCase());
      const bytes = jpeg(photo);
      if (!bytes) notPhotos++;
      else if (!memberId) strangers++;
      else found.set(memberId, bytes);
    }
    if (apply && !found.size) throw new ValidationError({ photos: "None of these is a photo of someone at this firm, so nothing changed." });
    if (apply) {
      await tx.delete(s.photos).where(eq(s.photos.orgId, orgId));
      await tx.insert(s.photos).values([...found].map(([memberId, bytes]) => ({ memberId, orgId, jpeg: bytes })));
      await tx.insert(s.auditLog).values({ orgId, action: "org.photos_loaded", target: `org:${orgId}`, detail: `${found.size} of ${people.length} people` });
    }
    return { people: people.length, photos: found.size, notPhotos, strangers };
  }, apply ? undefined : { accessMode: "read only" });
}
