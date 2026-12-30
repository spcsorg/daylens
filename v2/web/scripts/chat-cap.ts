import { parseArgs } from "node:util";
import { chatUse, setChatCap } from "../lib/chat";
import { ValidationError } from "../lib/data/catalog";
import { connect } from "../lib/db/client";

const usage = `Usage: npm run db:chat-cap
         Lists each firm's caps and what its Chat has cost this month.
       npm run db:chat-cap -- --name "Exact firm name" --firm 50 --person 5 [--apply]
         Sets the most the firm, and each person in it, can spend on Chat in a month, in US dollars. 0 turns Chat off.
         Without --apply it changes nothing.`;
function stop(): never {
  console.error(usage);
  process.exit(1);
}
let v: { name?: string; firm?: string; person?: string; apply?: boolean };
try {
  v = parseArgs({ options: { name: { type: "string" }, firm: { type: "string" }, person: { type: "string" }, apply: { type: "boolean" } } }).values;
} catch {
  stop();
}
const given = [v.name, v.firm, v.person].filter((x) => x?.trim()).length;
if (given !== 3 && (given || v.apply)) stop();
if (!process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL to the firm database's Postgres connection string.");
  process.exit(1);
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const { db, pool } = connect(process.env.DATABASE_URL);
try {
  if (given) await setChatCap(db, { name: v.name!, firm: Number(v.firm), person: Number(v.person) }, !!v.apply);
  for (const f of await chatUse(db)) {
    if (given && f.org !== v.name) continue;
    console.log(`${f.org}: ${f.firmCents && f.personCents ? `${dollars(f.firmCents)} a month, ${dollars(f.personCents)} each` : "Chat is off"}. This month: ${dollars(f.spentCents)} in ${f.calls} calls.`);
  }
  if (given) console.log(v.apply ? "Saved." : `Would set ${v.name} to $${v.firm} a month, $${v.person} each. Run again with --apply to save it.`);
} catch (e) {
  if (!(e instanceof ValidationError)) throw e;
  for (const message of Object.values(e.fields)) console.error(message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
