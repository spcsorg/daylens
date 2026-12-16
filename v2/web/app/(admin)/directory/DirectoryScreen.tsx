"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import type { getDirectory } from "@/lib/data";
import type { DirectoryEdit } from "@/lib/data/directory";
import { initials } from "@/lib/format";
import { Dialog, Field, Toggle, ToastView, useToast } from "../../ui/controls";
import { Icon } from "../../ui/Icon";
import { Empty, Header } from "../../ui/parts";
import { saveDirectory, type Result } from "./actions";
import "./directory.css";

type Directory = Awaited<ReturnType<typeof getDirectory>>;
type Person = Directory["people"][number];
type Form = "invite" | "team";
const colors = ["#e7effd", "#e1f3ee", "#eee9fb", "#fbf0df", "#edf1f5"];

const save = (input: Parameters<typeof saveDirectory>[0]) =>
  saveDirectory(input).catch((): Result => ({ ok: false, message: "Daylens didn’t answer. Check your connection and try again." }));

function ClientSummary({ clients, color }: { clients: Directory["clients"]; color: Map<string, string | undefined> }) {
  if (!clients.length) return "None";
  const more = clients.slice(3).map((c) => c.name).join(", ");
  return (
    <div className="chips">
      {clients.slice(0, 3).map(({ id, name }) => (
        <span key={id} className="directory-chip" title={name} style={{ background: color.get(id) }}>{name.split(" ")[0]}</span>
      ))}
      {more && <span className="directory-more" role="img" aria-label={more} title={more}>+{clients.length - 3}</span>}
    </div>
  );
}

export function DirectoryScreen({ data, sample }: { data: Directory; sample: boolean }) {
  const { orgName, people, clients, canManage } = data;
  const [byClient, setByClient] = useState(false);
  const [selected, setSelected] = useState<string | null>();
  const [form, setForm] = useState<Form | null>(null);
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
  const person = selected === undefined ? people.find((p) => p.editable) ?? people[0] : people.find((p) => p.id === selected);
  const color = new Map(clients.map((c, i) => [c.id, colors[i % colors.length]]));
  const assigned = new Map(clients.map((c) => [c.id, [] as typeof people]));
  if (byClient) for (const p of people) for (const c of p.clients) assigned.get(c.id)?.push(p);
  const count = `${orgName} · ${people.length} ${people.length === 1 ? "person" : "people"} · ${clients.length} ${clients.length === 1 ? "client" : "clients"}`;

  return (
    <div className="directory" data-picked={!!selected && !!person}>
      <section className="directory-list">
        <Header title="People & clients" sub={count}>
          <div className="segmented" role="group" aria-label="View by">
            <button type="button" ref={!byClient ? activeView : null} aria-pressed={!byClient} onClick={() => setByClient(false)}>People</button>
            <button type="button" ref={byClient ? activeView : null} aria-pressed={byClient} onClick={() => setByClient(true)}>Clients</button>
          </div>
          {canManage && (byClient
            ? <Link href="/clients" className="btn small">Manage clients</Link>
            : <button type="button" className="btn small" onClick={() => setForm("invite")}>Invite people</button>)}
          <Link href="/reports?ask=1" className="btn small directory-ask">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 13.3 2 14l.8-3A6 6 0 1 1 5 13.3Z" />
            </svg>
            Ask Daylens
          </Link>
        </Header>
        <div className="scroll">
          {byClient ? (
            clients.length === 0 ? <Empty lede="No clients to show" line={canManage ? "Add a client in Manage clients to start assigning people." : "Clients will appear here when they’re assigned to your teams."} /> : (
              <table className="table">
                <thead><tr><th>Client</th><th>People</th></tr></thead>
                <tbody>
                  {clients.map((client) => {
                    const members = assigned.get(client.id)!;
                    return (
                      <tr key={client.id}>
                        <td><span className="directory-chip" style={{ background: color.get(client.id) }}>{client.name}</span></td>
                        <td>
                          <div className="chips">
                            {members.length ? members.map((p) => (
                              <button type="button" className="directory-member" key={p.id} aria-pressed={p === person} onClick={(e) => pick(e.currentTarget, p.id)}>{p.name}</button>
                            )) : "No one assigned"}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )
          ) : people.length === 0 ? <Empty lede="No people to show" line="People will appear here when they join your teams." /> : (
            <table className="table directory-people">
              <thead><tr>
                <th>Person</th>
                <th>Team{canManage && <button type="button" className="icon-btn" title="Create team" aria-label="Create team" onClick={() => setForm("team")}><Icon name="plus" /></button>}</th>
                <th>Clients</th><th>Approver</th>
              </tr></thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.id} aria-selected={p === person}>
                    <td>
                      <button type="button" className="row-link who" title={p.clients.map((c) => c.name).join(", ")} aria-pressed={p === person} onClick={(e) => pick(e.currentTarget, p.id)}>
                        <span className="avatar" aria-hidden="true">{initials(p.name)}</span>
                        {p.name}
                      </button>
                    </td>
                    <td>{p.teams.join(", ") || "None"}</td>
                    <td><ClientSummary clients={p.clients} color={color} /></td>
                    <td title={p.approver ?? undefined}>{p.approver?.replace(/\s+(\S)\S*$/u, " $1.") ?? "None"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
      {person && <aside className="directory-detail" ref={details} tabIndex={-1} aria-label="Person details" onKeyDown={(e) => {
        if (e.key === "Escape") setSelected(null);
      }}>
        <PersonDetails key={person.id} person={person} data={data} onClose={() => setSelected(null)} />
      </aside>}
      {form && <DirectoryDialog sample={sample} form={form} teams={data.teams} onClose={closeForm} onSaved={(name, id) => {
        closeForm();
        if (form === "invite" && id) setSelected(id);
        notify({ text: form === "invite" ? (sample ? `Added ${name} to the sample directory.` : `${name} can now sign in with their work email.`) : `Created ${name}.` });
      }} />}
      <ToastView toast={toast} />
    </div>
  );
}

function PersonDetails({ person, data, onClose }: { person: Person; data: Directory; onClose: () => void }) {
  const [busy, start] = useTransition();
  const [error, setError] = useState("");
  const update = (input: DirectoryEdit) => {
    setError("");
    start(async () => {
      const result = await save(input);
      if (!result.ok) setError(result.message);
    });
  };
  const memberId = person.id;
  const multiple = person.teamIds.length > 1;
  const assigned = new Set(person.clients.map((c) => c.id));
  const clients = person.editable ? data.clients : person.clients;
  return (
    <div aria-busy={busy}>
      <div className="who">
        <span className="avatar lg" aria-hidden="true">{initials(person.name)}</span>
        <div className="grow">
          <h2>{person.name}</h2>
          <small>{person.email}</small>
        </div>
        <button type="button" className="icon-btn" aria-label="Close details" onClick={onClose}><Icon name="x" /></button>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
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
          {multiple && <small>Changing this selection replaces all current teams.</small>}
          <Field label="Approver">
            <select className="field" disabled={busy} value={person.approverId ?? ""}
              onChange={(e) => update({ kind: "approver", memberId, approverId: e.target.value || null })}>
              <option value="">No approver</option>
              {data.approvers.filter((a) => a.id !== memberId).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </Field>
        </>
      ) : (
        <dl>
          <dt>Role</dt><dd>{person.role}</dd>
          <dt>Team</dt><dd>{person.teams.join(", ") || "No team"}</dd>
          <dt>Approver</dt><dd>{person.approver ?? "No visible approver"}</dd>
        </dl>
      )}
      <h3>Clients</h3>
      {clients.length ? clients.map((client) => (
        <div className="directory-assignment" key={client.id}>
          {client.name}
          {person.editable && <Toggle checked={assigned.has(client.id)} label={client.name} disabled={busy}
            onChange={(assigned) => update({ kind: "client", memberId, clientId: client.id, assigned })} />}
        </div>
      )) : <small>{person.editable ? "Add clients in Manage clients to assign them here." : "No clients assigned"}</small>}
    </div>
  );
}

function DirectoryDialog({ form, teams, sample, onClose, onSaved }: {
  sample: boolean; form: Form; teams: Directory["teams"]; onClose: () => void; onSaved: (name: string, id?: string) => void;
}) {
  const invite = form === "invite";
  const nameInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"employee" | "approver">("employee");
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
      if (result.ok) onSaved(name.trim(), result.id);
      else setError(result.message);
    });
  };
  return (
    <Dialog title={invite ? "Invite people" : "Create team"} onClose={() => { if (!busy) onClose(); }} onSubmit={submit}>
      {invite && <p>{sample ? "Sample directory only. No work account or invitation will be created." : "They can sign in with their work email. Daylens won’t send an invitation email."}</p>}
      <Field label={invite ? "Name" : "Team name"}>
        <input ref={nameInput} className="field" required readOnly={busy} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      {invite && <>
        <Field label="Work email">
          <input className="field" type="email" required disabled={busy} value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <div className="form-row">
          <Field label="Role">
            <select className="field" disabled={busy} value={role} onChange={(e) => setRole(e.target.value === "approver" ? "approver" : "employee")}>
              <option value="employee">Employee</option>
              <option value="approver">Approver</option>
            </select>
          </Field>
          <Field label="Team">
            <select className="field" disabled={busy} value={teamId} onChange={(e) => setTeamId(e.target.value)}>
              <option value="">No team</option>
              {teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}
            </select>
          </Field>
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
