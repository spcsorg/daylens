import { sql } from "drizzle-orm";
import { connect } from "../lib/db/client";
import { replaceAll } from "../lib/db/store";
import { seedTables } from "../lib/data/seed";
import { ORG } from "../lib/domain/firm";

function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("Set DATABASE_URL to a Postgres connection string.");
  return url;
}

if (process.env.NODE_ENV === "production") throw new Error("The seed replaces every org's data; it never runs in production.");
const { db, pool } = connect(databaseUrl());
const t = seedTables(Date.now());
try {
  // Operators run scripts from a checkout, where NODE_ENV isn't set, so the database itself has to say it holds no real firm.
  await replaceAll(db, t, async (tx) => {
    // Without the lock, a firm added between the check and the replace would be deleted with the rest.
    await tx.execute(sql`lock table orgs in exclusive mode`);
    const { rows: [real] } = await tx.execute<{ name: string }>(sql`select name from orgs where domains <> array[${ORG.domain}] limit 1`);
    if (real) throw new Error(`This database holds ${real.name}, which isn’t the sample firm. The seed replaces every firm’s data, so it only runs on an empty database or one that holds the sample firm alone.`);
  });
} finally {
  await pool.end();
}
console.log(`Seeded ${t.members.length} people, ${t.blocks.length} blocks and ${t.dailyRollups.length} rollup rows.`);
