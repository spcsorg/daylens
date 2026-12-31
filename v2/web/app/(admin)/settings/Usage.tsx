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
  const state = !(data.limit && data.personal) ? "Firm Chat is off."
    : !chatKeyed() ? "Firm Chat waits for an AI key on the server."
      : data.hosted ? "Firm Chat is on."
        : "Firm Chat is off. To turn it on, choose Firm-hosted Claude in Policy.";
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
      <p className="settings-lead">{state} What people pay for their own Claude or ChatGPT isn’t counted here.</p>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label">Spent</span>
            <span className="settings-row-detail">{data.users === 1 ? "1 person" : `${data.users} people`} used firm Chat in {month.label}.</span>
          </div>
          <strong>{usd(data.cost / 1e6)}</strong>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label">Set aside</span>
            <span className="settings-row-detail">The most that answers without a final price yet could cost. It counts toward the limit.</span>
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
