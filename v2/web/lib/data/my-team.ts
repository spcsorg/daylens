import { sql } from "drizzle-orm";
import { appDb, asAdmin, type Db } from "../db/client";
import { AccessError, type Session } from "./access";
import { ValidationError } from "./catalog";

/**
 * A function lead sets up their own people (FR-8): an approver names one team, then picks from their department. The people stay in the
 * department too, so its director and the owner still see them. The checks and audit rows are in drizzle/0027_access_rights.sql.
 */
export type MyTeam = {
  id: string | null;
  name: string | null;
  department: string | null;
  people: { id: string; name: string; title: string; joined: boolean; otherTeam: string | null }[];
};

export function getMyTeam(session: Session, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const { rows } = await tx.execute<{ team: MyTeam | null }>(sql`select app_my_team() as team`);
    if (!rows[0]?.team) throw new AccessError("Only function leads set up a team");
    return rows[0].team;
  });
}

const REFUSED: Record<string, ValidationError> = {
  name: new ValidationError({ name: "Enter a team name of up to 120 characters." }),
  taken: new ValidationError({ name: "There’s already a team with that name." }),
  "no department": new ValidationError({ form: "You aren’t in a department yet. Ask the firm’s owner to put you in one." }),
};

export function startTeam(session: Session, name: string, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const { rows } = await tx.execute<{ result: string }>(sql`select app_start_team(${name}) as result`);
    const result = rows[0]!.result;
    if (result !== "ok") throw REFUSED[result] ?? new AccessError("Only function leads set up a team");
  });
}

export function pickPerson(session: Session, memberId: string, joining: boolean, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const { rows } = await tx.execute<{ result: string }>(sql`select app_pick_person(${memberId}, ${joining}) as result`);
    const result = rows[0]!.result;
    if (result === "taken") throw new ValidationError({ form: "They’re already on another lead’s team." });
    if (result !== "ok") throw new AccessError("You can pick employees from your own department");
  });
}
