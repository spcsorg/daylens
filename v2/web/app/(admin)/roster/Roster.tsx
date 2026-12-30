"use client";

import { useCallback, useState, useTransition } from "react";
import type { getRoster } from "@/lib/data/roster";
import { hoursText, hrs } from "@/lib/format";
import { Dialog, Field, ToastView, useToast } from "../../ui/controls";
import { Header, Stat, Steps } from "../../ui/parts";
import { changeStaff } from "./actions";
import "./roster.css";

type Data = Awaited<ReturnType<typeof getRoster>>;
type Person = Data["people"][number];
const filters = ["Active", "Missing", "Yet to join", "Deactivated"] as const;

export function Roster({ data, label, link }: { data: Data; label: string; link: string }) {
  const [filter, setFilter] = useState<typeof filters[number]>("Active");
  const [query, setQuery] = useState("");
  const [editing, edit] = useState<Person | "add" | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [busy, run] = useTransition();
  const [toast, notify] = useToast();
  const close = useCallback(() => { if (!busy) { edit(null); setError(""); setName(""); setEmail(""); } }, [busy]);
  const staff = data.people.filter((p) => p.active);
  const missing = staff.filter((p) => !p.sent);
  const waiting = staff.filter((p) => !p.joined);
  const rows = { Active: staff, Missing: missing, "Yet to join": waiting, Deactivated: data.people.filter((p) => !p.active) }[filter]
    .filter((p) => (p.name + " " + p.email).toLowerCase().includes(query.trim().toLowerCase()));
  const title = editing === "add" ? "Add staff" : editing?.active ? "Deactivate account" : "Restore account";
  const submit = () => run(async () => {
    if (!editing) return;
    const result = await changeStaff(editing === "add" ? { name, email } : { person: editing.id, active: !editing.active })
      .catch(() => "Daylens didn’t answer. Check your connection and try again.");
    if (result) return setError(result);
    notify({ text: editing === "add" ? "Account ready. Share the setup link when you’re ready." : editing.active ? "Account deactivated" : "Account restored" });
    close();
  });
  return <>
    <Header title="Staff and weeks" sub={label}>
      <Steps earlier={`/roster?date=${data.earlier}`} later={data.later && `/roster?date=${data.later}`} />
      <button className="btn primary small" onClick={() => edit("add")}>Add staff</button>
    </Header>
    <div className="scroll"><div className="stack roster">
      <div className="stats">
        <Stat label="Joined" value={staff.length - waiting.length} unit={`of ${staff.length}`} />
        <Stat label="Weeks sent" value={staff.length - missing.length} unit={`of ${staff.length}`} />
        <Stat label="Missing" value={missing.length} />
        <Stat label="Hours sent" value={hoursText(data.people.reduce((sum, p) => sum + p.hours, 0) * 3600)} unit="h" />
      </div>
      <p className="muted roster-note">Missing counts current staff with no week sent for these dates. Hours include everyone who sent a week, including former staff.</p>
      <div className="roster-tools">
        <input className="field" type="search" aria-label="Find staff" placeholder="Search by name or email" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select className="field" aria-label="Show staff" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>{filters.map((x) => <option key={x}>{x}</option>)}</select>
        <button className="btn small" onClick={async () => {
          try { await navigator.clipboard.writeText(link); notify({ text: "Setup link copied" }); }
          catch { notify({ text: "Copy this setup link: " + link }); }
        }}>Copy setup link</button>
      </div>
      {!rows.length ? <p className="empty">{query ? "No one matches your search." : filter === "Missing" ? "Everyone has sent their week." : "Nobody in this list yet."}</p> :
        <table className="table"><thead><tr><th>Person</th><th>Setup</th><th>Week</th><th>Hours sent</th><th aria-label="Account" /></tr></thead>
          <tbody>{rows.map((p) => <tr key={p.id}>
            <td>{p.name}<span className="muted">{p.email}</span></td>
            <td>{p.joined ? "Joined" : "Yet to join"}</td>
            <td>{p.sent ? "Sent" : p.active ? "Missing" : "—"}</td>
            <td>{p.sent ? hrs(p.hours * 3600) : "—"}</td>
            <td>{p.editable && <button className="btn quiet small" onClick={() => edit(p)}>{p.active ? "Deactivate" : "Restore"}</button>}</td>
          </tr>)}</tbody>
        </table>}
    </div></div>
    {editing && <Dialog title={title} onSubmit={submit} onClose={close}>
      {editing === "add" ? <>
        <Field label="Name"><input required className="field" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Work email"><input required type="email" className="field" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <p className="muted">No email will be sent. An owner assigns departments and clients.</p>
      </> : <p>{editing.active ? `${editing.name} will lose access to the firm. Their submitted hours stay in reports.` : `${editing.name} will be able to sign in to the firm again.`}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button className="btn quiet small" type="button" onClick={close}>Cancel</button>
        <button className="btn primary small" type="submit" disabled={busy} aria-busy={busy}>{title}</button>
      </div>
    </Dialog>}
    <ToastView toast={toast} />
  </>;
}
