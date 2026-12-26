import { parseArgs } from "node:util";
import { rebuildTotals } from "../lib/data/totals";
import { connect } from "../lib/db/client";
import { hrs } from "../lib/format";

const usage = "Usage: npm run db:rebuild-totals -- [--apply]\nWithout --apply it only shows how each firm's billable hours would change.";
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
  const firms = await rebuildTotals(db, {
    apply,
    report: (r) => console.log("skipped" in r ? `${r.org}: left as it was. ${r.skipped}`
      : `${r.org}: ${hrs(r.seconds)} recorded, unchanged. Billable ${hrs(r.billableBefore)} to ${hrs(r.billableAfter)}, on ${r.changed} daily totals.`),
  });
  console.log(apply ? "Rebuilt." : "Dry run: nothing was changed. Run again with --apply to change it.");
  if (firms.some((r) => "skipped" in r)) process.exitCode = 1;
} finally {
  await pool.end();
}
