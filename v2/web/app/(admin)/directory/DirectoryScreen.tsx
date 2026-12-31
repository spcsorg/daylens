"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import type { getDirectory } from "@/lib/data";
import { clientTones } from "@/lib/colors";
import { ROLES, type GivenRole } from "@/lib/domain/roles";
import { Avatar } from "../../ui/Avatar";
import { CopyButton } from "../../ui/CopyButton";
import { Dialog, Field, Toggle, ToastView, useToast } from "../../ui/controls";
import { Icon } from "../../ui/Icon";
import { Header } from "../../ui/parts";
import { Pick } from "../../ui/Pick";
import { saveDirectory, type Result } from "./actions";
import "./directory.css";

type Directory = Awaited<ReturnType<typeof getDirectory>>;
type Person = Directory["people"][number];
type Form = "invite" | "team";

const save = (input: Parameters<typeof saveDirectory>[0]) =>
  saveDirectory(input).catch((): Result => ({ ok: false, message: "Daylens didn’t answer. Check your connection and try again." }));
const first = (name: string) => name.split(" ")[0];
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function DirectoryScreen({ data, sample, link = "", inviting = false }: { data: Directory; sample: boolean; link?: string; inviting?: boolean }) {
  const { people, clients, canManage } = data;
  const [byClient, setByClient] = useState(false);
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<string | null>();
  const [form, setForm] = useState<Form | null>(inviting && canManage ? "invite" : null);
  const [added, setAdded] = useState<{ name: string; clients: boolean } | null>(null);
  const details = useRef<HTMLElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const activeView = useRef<HTMLButtonElement>(null);
  const pick = (button: HTMLButtonElement, id: string) => {
    opener.current = button;
    setSelected(id);
  };
  useEffect(() => {
    if (selected) details.current?.focus();
    else if (selected === null) (opener.current?.isConnected ? opener.current : activeView.current)?.focus();
  }, [selected]);
  const closeForm = useCallback(() => setForm(null), []);
  const [toast, notify] = useToast();
  const person = people.find((p) => p.id === selected);
  const needle = q.trim().toLowerCase();
  const shown = people.filter((p) => !needle || [p.name, p.email, ...p.teams].some((x) => x.toLowerCase().includes(needle)));
  const tones = clientTones(data.firmClients);
  const tint = (id: string) => `var(--ent-tint-${tones(id)})`;
  const assigned = new Map(clients.map((c) => [c.id, [] as typeof people]));
  if (byClient) for (const p of people) for (const c of p.clients) assigned.get(c.id)?.push(p);

  return (
    <div className="directory" data-picked={!!person}>
      <Header title="People" sub={`${plural(people.length, "person", "people")} · ${plural(clients.length, "client", "clients")}`}>
        <div className="segmented" role="group" aria-label="View by">
          <button type="button" ref={!byClient ? activeView : null} aria-pressed={!byClient} onClick={() => setByClient(false)}>By person</button>
          <button type="button" ref={byClient ? activeView : null} aria-pressed={byClient} onClick={() => setByClient(true)}>By client</button>
        </div>
        {canManage && <button type="button" className="btn primary small" onClick={() => setForm("invite")}><Icon name="plus" />Invite people</button>}
        {canManage && link && <CopyButton text={link}>Copy setup link</CopyButton>}
      </Header>
      <section className="directory-list">
        <div className="scroll">
          {byClient ? (
            clients.length === 0 ? <p className="empty">No clients yet.</p> : (
              <table className="table">
                <thead><tr><th>Client</th><th>People</th></tr></thead>
                <tbody>
                  {clients.map((client) => {
                    const members = assigned.get(client.id)!;
                    return (
                      <tr key={client.id}>
                        <td><span className="directory-chip" style={{ background: tint(client.id) }}>{client.name}</span></td>
                        <td>
                          <div className="chips">
                            {members.length ? members.map((p) => (
                              <button type="button" className="directory-member" key={p.id} aria-pressed={p === person} onClick={(e) => pick(e.currentTarget, p.id)}>{p.name}</button>
                            )) : "No one yet"}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )
          ) : people.length === 0 ? <p className="empty">No one has joined yet.</p> : (<>
            <label className="search">
              <Icon name="search" />
              <input className="field small" placeholder="Find a person" aria-label="Find a person" value={q} onChange={(e) => setQ(e.target.value)} />
            </label>
            {!shown.length ? <p className="empty">Nobody matches “{q}”.</p> : <table className="table directory-people">
              <thead><tr>
                <th>Person</th>
                <th>Team{canManage && <button type="button" className="icon-btn" title="Create team" aria-label="Create team" onClick={() => setForm("team")}><Icon name="plus" /></button>}</th>
                <th>Role</th><th>Weeks go to</th>
              </tr></thead>
              <tbody>
                {shown.map((p) => (
                  <tr key={p.id} aria-selected={p === person}>
                    <td>
                      <button type="button" className="row-link who" aria-pressed={p === person} onClick={(e) => pick(e.currentTarget, p.id)}>
                        <Avatar id={p.id} name={p.name} aria-hidden="true" />
                        <span><b>{p.name}</b><small>{p.email}</small></span>
                      </button>
                    </td>
                    <td>{p.teams.join(", ") || (p.role === "owner" ? "Firm" : "None")}</td>
                    <td>{p.roleName}</td>
                    <td>{p.weeksTo ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>}
          </>)}
        </div>
      </section>
      {person && <aside className="directory-detail" ref={details} tabIndex={-1} aria-label="Person details" onKeyDown={(e) => {
        if (e.key === "Escape" && !document.querySelector(":popover-open")) setSelected(null);
      }}>
        <PersonDetails key={person.id} person={person} data={data} onClose={() => setSelected(null)} />
      </aside>}
      {form && <DirectoryDialog sample={sample} form={form} teams={data.teams} givesRoles={data.givesRoles} onClose={closeForm} onSaved={(name, id, role) => {
        closeForm();
        if (form !== "invite") return notify({ text: `Created ${name}.` });
        if (id) setSelected(id);
        setAdded({ name, clients: role === "staff" || role === "approver" });
      }} />}
      {added && (
        <Dialog title={`${first(added.name)} is in`} onClose={() => setAdded(null)} onSubmit={() => setAdded(null)}>
          <p>Send {first(added.name)} this link. They sign in with their work email and download Daylens.</p>
          <div className="directory-link">
            <b>{link.replace(/^https?:\/\//, "")}</b>
            <CopyButton text={link}>Copy link</CopyButton>
          </div>
          <p className="muted">Everyone uses the same link.{added.clients && ` Next, choose ${first(added.name)}’s clients.`}</p>
          <div className="dialog-actions"><button type="submit" className="btn primary small">Done</button></div>
        </Dialog>
      )}
      <ToastView toast={toast} />
    </div>
  );
}

export function PersonDetails({ person, data, onClose }: { person: Person; data: Directory; onClose: () => void }) {
  const [busy, start] = useTransition();
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const update = (input: Parameters<typeof saveDirectory>[0], client?: string) => {
    setError("");
    setNote("");
    start(async () => {
      const result = await save(input);
      if (!result.ok) setError(result.message);
      else if (result.team) setNote(`${name} still has ${client} through the ${result.team} team.`);
    });
  };
  const memberId = person.id;
  const name = first(person.name);
  const multiple = person.teamIds.length > 1;
  const assigned = new Set(person.clients.map((c) => c.id));
  const clients = person.editable ? data.clients : person.clients;
  const tones = clientTones(data.firmClients);
  const given = data.givesRoles && ROLES.find((r) => r.value === person.role);
  return (
    <div aria-busy={busy}>
      <div className="who">
        <Avatar id={person.id} name={person.name} className="lg" aria-hidden="true" />
        <div className="grow">
          <h2>{person.name}</h2>
          <small>{person.email}</small>
        </div>
        <button type="button" className="icon-btn" aria-label="Close details" onClick={onClose}><Icon name="x" /></button>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {given && (
        <div className="field-label">
          Role
          <Pick label="Role" value={given.value} options={ROLES} disabled={busy} onPick={(role) => update({ kind: "role", memberId, role: role as GivenRole, teamId: person.teamIds[0] ?? null })} />
        </div>
      )}
      {person.editable ? (
        <>
          <Field label="Team">
            <select className="field" disabled={busy} value={multiple ? "multiple" : person.teamIds[0] ?? ""}
              onChange={(e) => update({ kind: "team", memberId, teamId: e.target.value || null })}>
              {multiple && <option disabled value="multiple">{person.teams.join(", ")}</option>}
              <option value="">No team</option>
              {data.teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}
            </select>
          </Field>
          {multiple && <small>Picking one team replaces {person.teams.join(" and ")}.</small>}
          <Field label={`Approves ${name}’s timesheets`}>
            <select className="field" disabled={busy} value={person.approverId ?? ""}
              onChange={(e) => update({ kind: "approver", memberId, approverId: e.target.value || null })}>
              <option value="">{person.approver ? "Whoever leads their team" : person.weeksTo ?? "No one"}</option>
              {data.approvers.filter((a) => a.id !== memberId).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </Field>
        </>
      ) : (
        <dl>
          {!given && <><dt>Role</dt><dd>{person.roleName}</dd></>}
          <dt>Team</dt><dd>{person.teams.join(", ") || "No team"}</dd>
          <dt>Approves {name}’s timesheets</dt><dd>{person.weeksTo ?? "No one you can see"}</dd>
        </dl>
      )}
      <h3>{name}’s clients</h3>
      {note && <small role="status">{note}</small>}
      {clients.length ? clients.map((client) => (
        <div className="directory-assignment" key={client.id}>
          <span className="directory-chip" style={{ background: `var(--ent-tint-${tones(client.id)})` }}>{client.name}</span>
          {person.editable && <Toggle checked={assigned.has(client.id)} label={client.name} disabled={busy}
            onChange={(assigned) => update({ kind: "client", memberId, clientId: client.id, assigned }, client.name)} />}
        </div>
      )) : <small>No clients yet.</small>}
    </div>
  );
}

function DirectoryDialog({ form, teams, givesRoles, sample, onClose, onSaved }: {
  sample: boolean; form: Form; teams: Directory["teams"]; givesRoles: boolean; onClose: () => void; onSaved: (name: string, id?: string, role?: GivenRole) => void;
}) {
  const invite = form === "invite";
  const nameInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<GivenRole>("staff");
  const [teamId, setTeamId] = useState("");
  const [error, setError] = useState("");
  const [busy, start] = useTransition();
  const submit = () => {
    if (busy) return;
    nameInput.current?.focus();
    setError("");
    start(async () => {
      const result = await save(invite
        ? { kind: "invite", name, email, role, teamId: teamId || null }
        : { kind: "createTeam", name });
      if (result.ok) onSaved(name.trim(), result.id, role);
      else setError(result.message);
    });
  };
  return (
    <Dialog title={invite ? "Invite people" : "Create team"} onClose={() => { if (!busy) onClose(); }} onSubmit={submit}>
      {invite && <p>{sample ? "Sample directory only. No work account or invitation will be created." : "Next you’ll get the link to send them. Daylens sends no email itself."}</p>}
      <Field label={invite ? "Name" : "Team name"}>
        <input ref={nameInput} className="field" required readOnly={busy} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      {invite && <>
        <Field label="Work email">
          <input className="field" type="email" required disabled={busy} value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <div className="form-row">
          <div className="field-label">
            Role
            <Pick label="Role" value={role} options={givesRoles ? ROLES : ROLES.filter((r) => r.value === "staff" || r.value === "approver")} disabled={busy} onPick={(x) => setRole(x as GivenRole)} />
          </div>
          <div className="field-label">
            Team
            <Pick label="Team" value={teamId} options={[{ value: "", label: "No team" }, ...teams.map((team) => ({ value: team.id, label: team.name }))]} disabled={busy} onPick={setTeamId} />
          </div>
        </div>
      </>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn secondary small" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="submit" className="btn primary small" disabled={busy}>{invite ? "Add person" : "Create team"}</button>
      </div>
    </Dialog>
  );
}
