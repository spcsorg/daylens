import { syncAllLeave } from "../lib/data/odoo-leave";
import { connect } from "../lib/db/client";

if (!process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL to the firm database's Postgres connection string.");
  process.exit(1);
}

const { db, pool } = connect(process.env.DATABASE_URL);
try {
  const firms = await syncAllLeave(db, {
    report: (r) => console.log("problem" in r ? `${r.org}: not brought in. ${r.problem}`
      : `${r.org}: ${r.result.added} added, ${r.result.changed} changed, ${r.result.removed} removed, ${r.result.skipped.length} to look at`),
  });
  if (!firms.length) console.log("No firm brings in leave from Odoo.");
  if (firms.some((r) => "problem" in r)) process.exitCode = 1;
} finally {
  await pool.end();
}
