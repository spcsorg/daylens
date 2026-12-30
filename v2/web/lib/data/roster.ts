import { sql } from "drizzle-orm";
import { appDb, type Db } from "../db/client";
import { addDays, localDate, mondayOf } from "../domain/time";
import { AccessError, type Access, type Session } from "./access";
import { asWriter, validDate } from "./catalog";

function requireRoster({ member }: Access) {
  if (member.support || (!member.hr && member.role !== "owner")) throw new AccessError("Only HR and owners can manage staff.");
}

type Person = {
  id: string; name: string; email: string; active: boolean; editable: boolean;
  joined: boolean; sent: boolean; hours: number;
};

export function getRoster(session: Session, date?: string, db: Db = appDb()) {
  return asWriter(session, db, async (tx, _, access) => {
    requireRoster(access);
    const thisWeek = mondayOf(localDate(Date.now(), access.org.policy.timeZone));
    const week = date && validDate(date) && date <= thisWeek ? mondayOf(date) : addDays(thisWeek, -7);
    const people = (await tx.execute<Person>(sql`select * from app_roster(${week}::date)`)).rows;
    return { week, earlier: addDays(week, -7), later: week < thisWeek ? addDays(week, 7) : null, people };
  });
}

export function setStaffActive(session: Session, person: string, active: boolean, db: Db = appDb()) {
  return asWriter(session, db, async (tx, _, access) => {
    requireRoster(access);
    const result = await tx.execute<{ changed: boolean }>(sql`select app_staff_active(${person}, ${active}) as changed`);
    if (!result.rows[0]?.changed) throw new AccessError("That account can’t be changed here. Reload the list and try again.");
  }, { memberId: person });
}
