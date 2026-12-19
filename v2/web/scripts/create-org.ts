import { parseArgs } from "node:util";
import { ValidationError } from "../lib/data/catalog";
import { createOrg } from "../lib/data/invite";
import { connect } from "../lib/db/client";

const usage = `Usage: npm run db:create-org -- --name "Firm name" [--short-name "Firm"] --domains firm.com,firm.rw --time-zone Africa/Kigali --owner-name "Owner name" --owner-email owner@firm.com`;
const url = process.env.DATABASE_URL;
if (!url) throw new Error("Set DATABASE_URL to a Postgres connection string.");
const { values: v } = parseArgs({
  options: {
    name: { type: "string" }, "short-name": { type: "string" }, domains: { type: "string" }, "time-zone": { type: "string" },
    "owner-name": { type: "string" }, "owner-email": { type: "string" },
  },
});
if (!v.name || !v.domains || !v["time-zone"] || !v["owner-name"] || !v["owner-email"]) {
  console.error(usage);
  process.exit(1);
}

const { db, pool } = connect(url);
try {
  const { orgId } = await createOrg({
    name: v.name, shortName: v["short-name"], domains: v.domains.split(","), timeZone: v["time-zone"], ownerName: v["owner-name"], ownerEmail: v["owner-email"],
  }, db);
  console.log(`Created ${v.name.trim()} (${orgId}). ${v["owner-name"].trim()} can now sign in with ${v["owner-email"].trim().toLowerCase()} and add the rest of the firm from Directory.`);
} catch (e) {
  if (!(e instanceof ValidationError)) throw e;
  for (const message of Object.values(e.fields)) console.error(message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
