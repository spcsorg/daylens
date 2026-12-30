"use client";

import { useCallback, useState, useTransition } from "react";
import type { Settings, SettingsMember } from "@/lib/data/queries";
import type { AccessLevel } from "@/lib/domain/model";
import { Avatar } from "../../ui/Avatar";
import { Dialog, Field, Toggle, ToastView, useToast } from "../../ui/controls";
import { saveAccess, type Result } from "./actions";

type Level = AccessLevel | "";
const POWERS = [
  ["leave", "Leave", "Who is away, and when."],
  ["approve", "Approve weeks", "For the teams where they see everything."],
  ["export", "Export", "Download what they can see."],
  ["add", "Add people and clients", "Adding people also needs everything for the whole firm."],
] as const;

const failed = (): Result => ({ ok: false, message: "Couldn’t save: Daylens didn’t answer. Try again." });

/** "Everything in Audit. Statistics for the whole firm. Leave, export." */
export function accessLine(m: Pick<SettingsMember, "role" | "access">, teams: Settings["teams"]) {
  if (m.role === "owner") return "Whole firm and settings";
  if (m.role !== "admin") return null;
  if (m.access.hr) return "HR · Staff, joining, leaving and weekly totals";
  const { firm, teams: levels } = m.access;
  const at = (level: AccessLevel) => [...(firm === level ? ["the whole firm"] : []), ...teams.filter((t) => levels[t.id] === level).map((t) => t.name)].join(", ");
  const powers = POWERS.filter(([key]) => m.access[key]).map(([, label], i) => (i ? label.toLowerCase() : label)).join(", ");
  return [at("everything") && `Everything in ${at("everything")}`, at("statistics") && `Statistics for ${at("statistics")}`, powers].filter(Boolean).join(". ") + ".";
}

export function AccessTab({ data }: { data: Settings }) {
  const [editing, setEditing] = useState<string | null>(null);
  const close = useCallback(() => setEditing(null), []);
  const [toast, notify] = useToast();
  const active = data.members.filter((m) => m.active);
  const given = active.filter((m) => m.role === "owner" || m.role === "admin");
  const rest = active.filter((m) => !given.includes(m));
  const member = active.find((m) => m.id === editing);
  return (
    <div className="settings-stack">
      <div>
        <h2 className="settings-heading">Access</h2>
        <p className="settings-lead">Choose what each person can see.</p>
        <div className="settings-card">
          {given.map((m) => (
            <div className="settings-row" key={m.id}>
              <Avatar id={m.id} name={m.name} />
              <div className="settings-row-text">
                <span className="settings-row-label">{m.name}</span>
                <span className="settings-row-detail">{accessLine(m, data.teams)}</span>
              </div>
              {data.canEdit && m.role === "admin" && <button type="button" className="settings-edit" aria-label={`Change ${m.name}’s access`} onClick={() => setEditing(m.id)}>Change</button>}
            </div>
          ))}
        </div>
        <p className="settings-lead" style={{ marginTop: "var(--space-16)" }}>{rest.length} {rest.length === 1 ? "person sees" : "people see"} only their own time, or the weeks sent to them.</p>
        {data.canEdit && rest.length > 0 && (
          <Field label="Give access">
            <select className="field" value="" onChange={(e) => setEditing(e.target.value)}>
              <option value="">Pick a person</option>
              {rest.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </Field>
        )}
      </div>
      {member && <AccessDialog key={member.id} member={member} teams={data.teams} onClose={close} onSaved={() => {
        notify({ text: `Saved ${member.name}’s access` });
        close();
      }} />}
      <ToastView toast={toast} />
    </div>
  );
}

function AccessDialog({ member, teams, onClose, onSaved }: { member: SettingsMember; teams: Settings["teams"]; onClose: () => void; onSaved: () => void }) {
  const [hr, setHr] = useState(member.access.hr);
  const [firm, setFirm] = useState<Level>(member.access.firm ?? "");
  const [levels, setLevels] = useState<Record<string, Level>>(member.access.teams);
  const [powers, setPowers] = useState(Object.fromEntries(POWERS.map(([key]) => [key, member.access[key]])) as Record<(typeof POWERS)[number][0], boolean>);
  const [error, setError] = useState("");
  const [busy, run] = useTransition();
  const save = () =>
    run(async () => {
      const r = await saveAccess(member.id, { hr, firm: firm || null, teams: Object.fromEntries(Object.entries(levels).filter(([, x]) => x)), ...powers }).catch(failed);
      if (r.ok) onSaved();
      else setError(r.message);
    });
  const row = (key: string, name: string, detail: string | null, value: Level, set: (x: Level) => void, none = "Nothing") => (
    <div className="settings-row" key={key}>
      <div className="settings-row-text">
        <span className="settings-row-label">{name}</span>
        {detail && <span className="settings-row-detail">{detail}</span>}
      </div>
      <select className="field small" style={{ width: 140 }} aria-label={`What they see of ${name}`} value={value} onChange={(e) => set(e.target.value as Level)}>
        <option value="">{none}</option>
        <option value="statistics">Statistics</option>
        <option value="everything">Everything</option>
      </select>
    </div>
  );
  return (
    <Dialog title={member.name} wide onClose={onClose} onSubmit={save}>
      <div className="settings-row">
        <div className="settings-row-text">
          <span className="settings-row-label">Human resources</span>
          <span className="settings-row-detail">Manage staff accounts, see who has joined and follow up on missing weeks. Replaces all other dashboard access.</span>
        </div>
        <Toggle checked={hr} label="Human resources" onChange={setHr} />
      </div>
      {!hr && <>
      <div>
        {row("firm", "Whole firm", null, firm, setFirm)}
        {teams.map((t) => row(t.id, t.name, t.lead && `${t.lead}’s team`, levels[t.id] ?? "", (x) => setLevels({ ...levels, [t.id]: x }), firm ? "Same as firm" : "Nothing"))}
      </div>
      <p className="muted" style={{ font: "var(--caption)" }}>
        Statistics: total hours, billable share, hours by client and how many weeks are in, for finished weeks. No names, days or apps.
        Everything: also each person’s hours, days and the apps they’re in, as they work.
      </p>
      <div>
        {POWERS.map(([key, label, detail]) => (
          <div className="settings-row" key={key}>
            <div className="settings-row-text">
              <span className="settings-row-label">{label}</span>
              <span className="settings-row-detail">{detail}</span>
            </div>
            <Toggle checked={powers[key]} label={label} onChange={(on) => setPowers({ ...powers, [key]: on })} />
          </div>
        ))}
      </div>
      </>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn quiet small" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn primary small" disabled={busy} aria-busy={busy}>Save</button>
      </div>
    </Dialog>
  );
}
