import { parseArgs } from "node:util";
import { ValidationError } from "../lib/data/catalog";
import { createOrg } from "../lib/data/invite";
import { connect } from "../lib/db/client";

const usage = `Usage: npm run db:create-org -- --name "Firm name" [--short-name "Firm"] --domains firm.com,firm.rw --time-zone Africa/Kigali --owner-name "Owner name" --owner-email owner@firm.com [--apply]
       npm run db:create-org -- --from-env [--apply]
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
      "owner-name": { type: "string" }, "owner-email": { type: "string" }, apply: { type: "boolean" }, "from-env": { type: "boolean" },
    },
  }).values;
} catch {
  fail(usage);
}
if (v["from-env"]) {
  if (Object.keys(v).some((k) => k !== "from-env" && k !== "apply")) fail("Use --from-env on its own or with --apply.");
  const required = ["DAYLENS_FIRM_NAME", "DAYLENS_FIRM_DOMAINS", "DAYLENS_TIME_ZONE", "DAYLENS_OWNER_NAME", "DAYLENS_OWNER_EMAIL"];
  const missing = required.filter((key) => !process.env[key]?.trim());
  if (missing.length) fail(`Set ${missing.join(", ")} before running setup.`);
  v.name = process.env.DAYLENS_FIRM_NAME;
  v["short-name"] = process.env.DAYLENS_FIRM_SHORT_NAME;
  v.domains = process.env.DAYLENS_FIRM_DOMAINS;
  v["time-zone"] = process.env.DAYLENS_TIME_ZONE;
  v["owner-name"] = process.env.DAYLENS_OWNER_NAME;
  v["owner-email"] = process.env.DAYLENS_OWNER_EMAIL;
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
  if (v["from-env"]) {
    console.log(plan.applied ? "Created the firm and its owner. Sign in with the owner's work email." : "Dry run complete. No changes made. Add --apply to create the firm and its owner.");
  } else console.log([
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
  if (v["from-env"]) {
    const fields = e instanceof ValidationError ? Object.keys(e.fields).join(", ") : "database connection and migrations";
    if (e instanceof ValidationError && e.fields.form?.startsWith("Set up work email sign-in")) {
      console.error("Set NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY to enable work sign-in.");
    } else console.error(`Setup failed. Check ${fields} and confirm the firm and owner are available.`);
  } else {
    if (!(e instanceof ValidationError)) throw e;
    for (const message of Object.values(e.fields)) {
      console.error(message.startsWith("Set up work email sign-in") ? `${message} Set NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY.` : message);
    }
  }
  process.exitCode = 1;
} finally {
  await pool.end();
}
