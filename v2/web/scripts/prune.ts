import { parseArgs } from "node:util";
import { pruneOrgs } from "../lib/data/retention";
import { connect } from "../lib/db/client";

const usage = "Usage: npm run db:prune -- [--apply]\nWithout --apply it only counts what each firm's retention setting would delete.";
let apply: boolean | undefined;
try {
  apply = parseArgs({ options: { apply: { type: "boolean" } } }).values.apply;
} catch {
  console.error(usage);
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL to the firm database's Postgres connection string.");
  process.exit(1);
}

const { db, pool } = connect(process.env.DATABASE_URL);
try {
  await pruneOrgs(db, {
    apply,
    report: (r) => console.log("skipped" in r ? `${r.org}: skipped. ${r.skipped}`
      : `${r.org}: activity before ${r.activityBefore}, timesheets before ${r.timesheetsBefore}: ${r.blocks} blocks, ${r.rollups} daily totals, ${r.timesheets} timesheets, ${r.asks} logged Reports questions`),
  });
  console.log(apply ? "Deleted." : "Dry run: nothing was deleted. Run again with --apply to delete it.");
} finally {
  await pool.end();
}
