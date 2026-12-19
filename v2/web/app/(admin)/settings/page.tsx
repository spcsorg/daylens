import Link from "next/link";
import { getAudit, getOdoo, getSettings } from "@/lib/data";
import { period } from "@/lib/period";
import { requireSession, today } from "@/lib/session";
import { ExportButtons } from "../../ui/ExportButtons";
import { Filters } from "../../ui/Filters";
import { Header, Steps } from "../../ui/parts";
import { AuditTab } from "./AuditTab";
import { MembersTab, OdooTab, PolicyTab } from "./SettingsScreen";

type Params = Record<string, string | undefined>;

function href(params: Params, changes: Params) {
  const next = new URLSearchParams(Object.entries({ ...params, ...changes }).filter((e): e is [string, string] => !!e[1]));
  return `/settings?${next}`;
}

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const session = await requireSession();
  const data = await getSettings(session);
  const tab = params.tab === "members" || params.tab === "odoo" || params.tab === "audit" ? params.tab : "policy";
  const month = tab === "audit" ? period("month", params.date, await today()) : null;
  const audit = month && (await getAudit(session, { from: month.from, to: month.to, person: params.person, action: params.action }));
  return (
    <>
      <Header title="Settings" sub={month ? `Audit log · ${month.label}` : data.canEdit ? "Firm policy, people and roles" : "You have read-only access to these settings."}>
        {month && audit && (
          <>
            <Steps earlier={href(params, { date: month.earlier })} later={month.later && href(params, { date: month.later })} />
            <ExportButtons table="audit" params={{ date: month.from, person: params.person, action: params.action }} disabled={!audit.rows.length} />
          </>
        )}
      </Header>
      <div className="scroll">
        <nav className="settings-tabs" aria-label="Settings">
          <Link href="/settings" aria-current={tab === "policy" ? "page" : undefined}>Policy</Link>
          <Link href="/settings?tab=members" aria-current={tab === "members" ? "page" : undefined}>
            Members <span className="faint">{data.members.filter((m) => m.active).length}</span>
          </Link>
          <Link href="/settings?tab=odoo" aria-current={tab === "odoo" ? "page" : undefined}>Odoo</Link>
          <Link href="/settings?tab=audit" aria-current={tab === "audit" ? "page" : undefined}>Audit log</Link>
        </nav>
        {tab === "policy" && <PolicyTab data={data} />}
        {tab === "members" && <MembersTab data={data} />}
        {tab === "odoo" && <OdooTab odoo={await getOdoo(session)} canEdit={data.canEdit} />}
        {month && audit && (
          <>
            <Filters
              filters={[
                { key: "person", label: "Person", all: "Everyone", options: audit.people.map((p) => ({ value: p.id, label: p.name })) },
                { key: "action", label: "Action", all: "Every action", options: audit.actions },
              ]}
            />
            <AuditTab view={audit} month={month.label} />
          </>
        )}
      </div>
    </>
  );
}
