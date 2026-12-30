import { and, eq, sql } from "drizzle-orm";
import { appDb, type Db } from "../db/client";
import { members, orgs } from "../db/schema";
import { addDays, dayStart, localDate } from "../domain/time";
import { period } from "../period";
import { AccessError, type Session } from "./access";
import { validDate } from "./catalog";

export function getUsage(session: Session, date?: string, now = Date.now(), db: Db = appDb()) {
  return db.transaction(async (tx) => {
    const [owner] = await tx.select({ id: orgs.id, policy: orgs.policy }).from(members)
      .innerJoin(orgs, eq(orgs.id, members.orgId))
      .where(and(eq(members.id, session.memberId), eq(members.status, "active"), eq(members.role, "owner"), eq(members.support, false)));
    if (!owner) throw new AccessError("Only the firm’s owner can see usage.");
    const zone = owner.policy.timeZone;
    const month = period("month", date && validDate(date) ? date : undefined, localDate(now, zone));
    const from = new Date(dayStart(month.from, zone));
    const end = new Date(dayStart(addDays(month.to, 1), zone));
    const { rows } = await tx.execute<{
      calls: number; cost: number; pending: number; limit: number; personal: number;
      staff: number; joined: number; active: number; users: number;
    }>(sql`
      select count(*)::int as calls, count(distinct member_id)::int as users,
        coalesce(sum(cost) filter(where input_tokens is not null and output_tokens is not null), 0)::float8 as cost,
        coalesce(sum(cost) filter(where input_tokens is null or output_tokens is null), 0)::float8 as pending,
        coalesce((select firm_cents from chat_caps where org_id = ${owner.id}), 0) as "limit",
        coalesce((select person_cents from chat_caps where org_id = ${owner.id}), 0) as personal,
        (select count(*)::int from members where org_id = ${owner.id} and status = 'active' and not support) as staff,
        (select count(distinct d.member_id)::int from devices d join members m on d.member_id = m.id
          where d.org_id = ${owner.id} and m.org_id = d.org_id and m.status = 'active' and not m.support) as joined,
        (select count(distinct member_id)::int from daily_rollups
          where org_id = ${owner.id} and date between ${month.from} and ${month.to} and seconds > 0) as active
      from chat_calls where org_id = ${owner.id} and at >= ${from} and at < ${end}`);
    return { ...rows[0]!, month, hosted: owner.policy.ai === "hosted" || owner.policy.ai === "claude-first" };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
