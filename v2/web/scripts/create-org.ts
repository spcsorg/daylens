import { parseArgs } from "node:util";
import { ValidationError } from "../lib/data/catalog";
import { createOrg } from "../lib/data/invite";
import { connect } from "../lib/db/client";

const usage = `Usage: npm run db:create-org -- --name "Firm name" [--short-name "Firm"] --domains firm.com,firm.rw --time-zone Africa/Kigali --owner-name "Owner name" --owner-email owner@firm.com [--apply]
Without --apply it only checks and prints what it would create.`;
const DAYS = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

let v;
try {
  v = parseArgs({
    options: {
      name: { type: "string" }, "short-name": { type: "string" }, domains: { type: "string" }, "time-zone": { type: "string" },
      "owner-name": { type: "string" }, "owner-email": { type: "string" }, apply: { type: "boolean" },
    },
  }).values;
} catch {
  fail(usage);
}
if (!v.name || !v.domains || !v["time-zone"] || !v["owner-name"] || !v["owner-email"]) fail(usage);
if (!process.env.DATABASE_URL) fail("Set DATABASE_URL to the firm database's Postgres connection string.");

const { db, pool } = connect(process.env.DATABASE_URL);
try {
  const plan = await createOrg({
    name: v.name, shortName: v["short-name"], domains: v.domains.split(","), timeZone: v["time-zone"], ownerName: v["owner-name"], ownerEmail: v["owner-email"],
  }, db, { apply: v.apply });
  const { org, owner } = plan;
  const p = org.policy;
  console.log([
    plan.applied ? `Created ${org.name} (${plan.orgId}).` : "Would create:",
    `  Firm: ${org.name}, shown as ${org.shortName}`,
    `  Email domains: ${org.domains.join(", ")}`,
    `  Policy: ${p.timeZone}, core hours ${hhmm(p.coreStart)} to ${hhmm(p.coreEnd)}, Monday to Friday, timesheets due ${DAYS[p.deadlineDay]} ${hhmm(p.deadlineTime)}`,
    `  Leave types: ${p.leaveTypes.join(", ")}`,
    `  Retention: activity ${org.retention.activityMonths} months, approved timesheets ${org.retention.timesheetYears} years`,
    `  Owner: ${owner.name} <${owner.email}>, with a Clerk account for that email, created if there isn't one`,
    plan.applied ? `${owner.name} can now sign in with ${owner.email} and add the rest of the firm from Directory.` : "Dry run: nothing was written. Run again with --apply to create it.",
  ].join("\n"));
} catch (e) {
  if (!(e instanceof ValidationError)) throw e;
  for (const message of Object.values(e.fields)) {
    console.error(message.startsWith("Set up work email sign-in") ? `${message} Set NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY.` : message);
  }
  process.exitCode = 1;
} finally {
  await pool.end();
}
