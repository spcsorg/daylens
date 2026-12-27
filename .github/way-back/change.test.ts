import { expect, it } from "vitest";
import { getPeople, setAccess } from "@/lib/data";
import { startTeam } from "@/lib/data/my-team";
import { connect } from "@/lib/db/client";

/** Changes access on the new dashboard, for the older one to be looked at afterwards. */
it("changes access", async () => {
  const { db, pool } = connect(process.env.DATABASE_URL!);
  const none = { firm: null, teams: {}, leave: false, approve: false, export: false, add: false };
  try {
    const id = async (name: string) => (await pool.query("select id from members where name = $1", [name])).rows[0].id as string;
    const owner = { memberId: await id("Paul Mwangi") };
    // Someone who saw teams in full keeps only totals, and someone new sees the whole firm.
    await setAccess(owner, await id("Diane Ingabire"), { ...none, firm: "statistics" }, db);
    await setAccess(owner, await id("Mercy Atieno"), { ...none, firm: "everything" }, db);
    await startTeam({ memberId: await id("Kwame Mensah") }, "Deals", db);
    expect((await getPeople({ memberId: await id("Mercy Atieno") }, { from: "2026-12-14", to: "2026-12-20" }, Date.now(), db)).length).toBeGreaterThan(30);
  } finally {
    await pool.end();
  }
});
