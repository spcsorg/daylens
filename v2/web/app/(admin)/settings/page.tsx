import Link from "next/link";
import { getAudit, getLeaveSync, getOdoo, getSettings } from "@/lib/data";
import { getClaude } from "@/lib/data/claude";
import { countWaiting } from "@/lib/data/waiting";
import { period } from "@/lib/period";
import { openPage, requireSession, today } from "@/lib/session";
import { webOrigin } from "@/lib/web-config";
import { ExportButtons } from "../../ui/ExportButtons";
import { Filters } from "../../ui/Filters";
import { Icon } from "../../ui/Icon";
import { Header, Steps } from "../../ui/parts";
import { Usage } from "./Usage";
import { AccessTab } from "./AccessTab";
import { AuditTab } from "./AuditTab";
import { chatAvailable } from "@/lib/chat";
import { ChatAi } from "./ChatAi";
import { ClaudeTab } from "./ClaudeTab";
import { LeaveSync } from "./LeaveSync";
import { MembersTab, OdooTab, PolicyTab } from "./SettingsScreen";

type Params = Record<string, string | undefined>;

function href(params: Params, changes: Params) {
  const next = new URLSearchParams(Object.entries({ ...params, ...changes }).filter((e): e is [string, string] => !!e[1]));
  return `/settings?${next}`;
}

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const session = await requireSession();
  const me = await openPage("/settings");
  // Someone who sees only totals but may add clients manages their own Claude here, and nothing about the firm.
  const data = me.sees.people ? await getSettings(session) : null;
  const claude = me.can.add && !me.support;
  const owner = data?.canEdit && !me.support;
  const tab = !data ? "claude" : (params.tab === "usage" && owner) || params.tab === "members" || params.tab === "access" || params.tab === "odoo" || params.tab === "audit" || (params.tab === "claude" && claude) ? params.tab : "policy";
  const origin = webOrigin();
  const month = tab === "audit" ? period("month", params.date, await today()) : null;
  const audit = month && (await getAudit(session, { from: month.from, to: month.to, person: params.person, action: params.action }));
  const leave = tab === "odoo" ? await getLeaveSync(session) : null;
  return (
    <>
      <Header title="Settings" sub={!data || data.canEdit ? me.org.name : `${me.org.name} · read only`}>
        {tab === "members" && data?.canEdit && <Link href="/directory?invite=1" className="btn primary small"><Icon name="plus" />Invite people</Link>}
        {month && audit && me.can.export && <ExportButtons table="audit" params={{ date: month.from, person: params.person, action: params.action }} disabled={!audit.rows.length} />}
      </Header>
      <div className="scroll">
        {data && <nav className="settings-tabs" aria-label="Settings">
          <Link href="/settings" aria-current={tab === "policy" ? "page" : undefined}>Policy</Link>
          <Link href="/settings?tab=members" aria-current={tab === "members" ? "page" : undefined}>
            Members <span className="faint">{data.members.filter((m) => m.active).length}</span>
          </Link>
          <Link href="/settings?tab=access" aria-current={tab === "access" ? "page" : undefined}>Access</Link>
          <Link href="/settings?tab=odoo" aria-current={tab === "odoo" ? "page" : undefined}>Odoo</Link>
          {claude && <Link href="/settings?tab=claude" aria-current={tab === "claude" ? "page" : undefined}>Claude</Link>}
          {owner && <Link href="/settings?tab=usage" aria-current={tab === "usage" ? "page" : undefined}>Usage</Link>}
          <Link href="/settings?tab=audit" aria-current={tab === "audit" ? "page" : undefined}>Audit log</Link>
        </nav>}
        {data && tab === "policy" && <PolicyTab data={{ policy: data.policy, retention: data.retention, canEdit: data.canEdit }} />}
        {data && tab === "policy" && <ChatAi hosted={await chatAvailable(session)} ai={data.policy.ai ?? null} canEdit={data.canEdit} />}
        {owner && tab === "usage" && <Usage date={params.date} />}
        {data && tab === "members" && <MembersTab data={data} />}
        {data && tab === "access" && <AccessTab data={data} />}
        {data && tab === "odoo" && <OdooTab odoo={await getOdoo(session)} canEdit={data.canEdit} />}
        {data && leave && <LeaveSync sync={leave} canEdit={data.canEdit} timeZone={data.policy.timeZone} />}
        {tab === "claude" && <ClaudeTab connected={(await getClaude(session)).connected} waiting={await countWaiting(session)} address={origin && `${origin}/mcp`} />}
        {month && audit && (
          <>
            <div className="audit-bar">
              <Filters
                filters={[
                  { key: "person", label: "Person", all: "Anyone", options: audit.people.map((p) => ({ value: p.id, label: p.name })) },
                  { key: "action", label: "Action", all: "Any action", options: audit.actions },
                ]}
              />
              <Steps earlier={href(params, { date: month.earlier })} later={month.later && href(params, { date: month.later })} label={month.label} />
            </div>
            <AuditTab view={audit} month={month.label} />
          </>
        )}
      </div>
    </>
  );
}
