import { usd } from "@/lib/format";
import { getUsage } from "@/lib/data/usage";
import { requireSession } from "@/lib/session";
import { chatKeyed } from "@/lib/chat";
import { Stat, Steps } from "../../ui/parts";
import { ChatCap } from "./ChatCap";

export async function Usage({ date }: { date?: string }) {
  const data = await getUsage(await requireSession(), date);
  const { month } = data;
  const link = (day: string) => `/settings?tab=usage&date=${day}`;
  const enabled = data.hosted && data.limit > 0 && data.personal > 0;
  return <div className="settings-stack">
    <section>
      <div className="settings-row">
        <h2 className="settings-heading">Usage</h2>
        <Steps earlier={link(month.earlier)} later={month.later && link(month.later)} label={month.label} />
      </div>
      <div className="stats">
        <Stat label="Joined to date" value={data.joined} unit={`of ${data.staff}`} />
        <Stat label="Shared work" value={data.active} unit="people" />
        <Stat label="Chat requests" value={data.calls} />
        <Stat label="AI cost" value={usd(data.cost / 1e6)} />
      </div>
      <h2 className="settings-heading">Firm Chat</h2>
      <p className="settings-lead">{!enabled ? "Firm Chat is off." : chatKeyed() ? "Firm Chat is on." : "Firm Chat waits for an AI key on the server."} Requests include confirmed charges and reservations. Personal subscriptions are separate.</p>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label">Confirmed charges</span>
            <span className="settings-row-detail">{data.users === 1 ? "1 person" : `${data.users} people`} used firm Chat in {month.label}.</span>
          </div>
          <strong>{usd(data.cost / 1e6)}</strong>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label">Reserved</span>
            <span className="settings-row-detail">The most unconfirmed requests could cost. Each reservation counts toward the cap for its month.</span>
          </div>
          <strong>{usd(data.pending / 1e6)}</strong>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label">Monthly limit</span>
            <span className="settings-row-detail">{data.personal ? `${usd(data.personal / 100)} per person` : "No individual allowance"}</span>
          </div>
          <strong>{data.limit ? usd(data.limit / 100) : "Off"}</strong>
          <ChatCap firm={data.limit / 100} person={data.personal / 100} keyed={chatKeyed()} />
        </div>
      </div>
    </section>
  </div>;
}
