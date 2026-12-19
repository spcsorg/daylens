import { parseArgs } from "node:util";
import { ValidationError } from "../lib/data/catalog";
import { deleteOrg } from "../lib/data/retention";
import { connect } from "../lib/db/client";

const usage = `Usage: npm run db:delete-org -- --name "Exact firm name" --confirm "Exact firm name" [--apply]
Without --apply it only lists what would be deleted.`;
let v;
try {
  v = parseArgs({ options: { name: { type: "string" }, confirm: { type: "string" }, apply: { type: "boolean" } } }).values;
} catch {
  v = {};
}
if (!v.name || !v.confirm) {
  console.error(usage);
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL to the firm database's Postgres connection string.");
  process.exit(1);
}

const { db, pool } = connect(process.env.DATABASE_URL);
try {
  const plan = await deleteOrg(db, { name: v.name, confirm: v.confirm });
  console.log([
    `Would delete ${plan.org}:`,
    ...Object.entries(plan.rows).filter(([, n]) => n).map(([table, n]) => `  ${table}: ${n}`),
    `  Clerk sign-ins: ${plan.clerkAccounts}${plan.clerkUsers.length ? ` (${plan.clerkUsers.join(", ")})` : ""}`,
  ].join("\n"));
  if (!v.apply) {
    console.log("Dry run: nothing was deleted. Run again with --apply to delete it.");
  } else {
    const done = await deleteOrg(db, { name: v.name, confirm: v.confirm, apply: true });
    console.log(`Deleted ${done.org}. Backups taken before now still hold its data until they're deleted.`);
    if (done.clerkLeft?.length) console.log(`Remove these Clerk users by hand: ${done.clerkLeft.join(", ")}`);
  }
} catch (e) {
  if (!(e instanceof ValidationError)) throw e;
  for (const message of Object.values(e.fields)) console.error(message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
