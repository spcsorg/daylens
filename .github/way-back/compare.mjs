import { readFileSync } from "node:fs";

const [mode, a, b] = process.argv.slice(2);
const read = (f) => JSON.parse(readFileSync(f, "utf8"));
/** Lists in any order, and numbers to a thousandth, since Postgres may add them up in another order. */
const flat = (x) => Array.isArray(x) ? x.map(flat).map((v) => JSON.stringify(v)).sort()
  : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : 1)).map(([k, v]) => [k, flat(v)]))
  : typeof x === "number" ? Math.round(x * 1000) / 1000 : x;
const left = read(a);
let wrong = 0;
const fail = (text) => { wrong++; console.log("FAIL " + text); };
const broken = (all) => { for (const [who, seen] of Object.entries(all)) for (const [page, v] of Object.entries(seen)) if (typeof v === "string" && v.startsWith("BROKEN")) fail(`${who} ${page}: ${v}`); };
broken(left);

if (mode === "same") {
  const right = read(b);
  broken(right);
  let pages = 0, answered = 0;
  for (const who of new Set([...Object.keys(left), ...Object.keys(right)])) {
    for (const page of Object.keys(left[who] ?? right[who])) {
      // The new dashboard also says which day timesheets are due.
      if (page === "me" && left[who]?.me?.org && !("dueDay" in left[who].me.org)) delete right[who]?.me?.org?.dueDay;
      const [x, y] = [JSON.stringify(flat(left[who]?.[page])), JSON.stringify(flat(right[who]?.[page]))];
      pages++;
      if (page !== "role" && left[who]?.[page] !== "refused") answered++;
      if (x !== y) {
        let i = 0;
        while (x?.[i] === y?.[i]) i++;
        fail(`${who} ${page}\n  before ${x?.slice(Math.max(0, i - 80), i + 160)}\n  after  ${y?.slice(Math.max(0, i - 80), i + 160)}`);
      }
    }
  }
  console.log(`${Object.keys(left).length} people, ${pages} answers compared, ${answered} of them with something to see, ${wrong} different.`);
  // Everyone's own week, and at least three people with every other page.
  if (answered < 70) fail("Too little was compared to mean anything");
} else {
  // After access changed on the new dashboard, the older one may show those three less, never more.
  for (const who of ["Diane Ingabire", "Mercy Atieno", "Kwame Mensah"]) {
    const seen = left[who];
    console.log(who, seen.role, Object.entries(seen).map(([k, v]) => `${k}: ${v === "refused" ? "refused" : Array.isArray(v) ? v.length : "opens"}`).join(", "));
  }
  const diane = left["Diane Ingabire"];
  // Everyone sees themselves.
  const others = diane.people === "refused" ? [] : diane.people.filter((p) => p.name !== "Diane Ingabire");
  if (others.length) fail(`Diane still sees ${others.length} other people`);
  if (JSON.stringify(diane.timesheets).includes("Grace Mukamana")) fail("Diane still sees a timesheet");
}
process.exit(wrong ? 1 : 0);
