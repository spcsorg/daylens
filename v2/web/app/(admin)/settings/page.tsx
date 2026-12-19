import Link from "next/link";
import { getOdoo, getSettings } from "@/lib/data";
import { requireSession } from "@/lib/session";
import { Header } from "../../ui/parts";
import { MembersTab, OdooTab, PolicyTab } from "./SettingsScreen";

type Params = Record<string, string | undefined>;

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const session = await requireSession();
  const data = await getSettings(session);
  const tab = params.tab === "members" || params.tab === "odoo" ? params.tab : "policy";
  return (
    <>
      <Header title="Settings" sub={data.canEdit ? "Firm policy, people and roles" : "You have read-only access to these settings."} />
      <div className="scroll">
        <nav className="settings-tabs" aria-label="Settings">
          <Link href="/settings" aria-current={tab === "policy" ? "page" : undefined}>Policy</Link>
          <Link href="/settings?tab=members" aria-current={tab === "members" ? "page" : undefined}>
            Members <span className="faint">{data.members.filter((m) => m.active).length}</span>
          </Link>
          <Link href="/settings?tab=odoo" aria-current={tab === "odoo" ? "page" : undefined}>Odoo</Link>
        </nav>
        {tab === "policy" && <PolicyTab data={data} />}
        {tab === "members" && <MembersTab data={data} />}
        {tab === "odoo" && <OdooTab odoo={await getOdoo(session)} canEdit={data.canEdit} />}
      </div>
    </>
  );
}
