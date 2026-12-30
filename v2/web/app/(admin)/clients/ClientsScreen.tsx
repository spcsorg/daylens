"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { clientTones } from "@/lib/colors";
import type { Catalog, CatalogClient, CatalogProject } from "@/lib/data/queries";
import { hoursText, shortDate } from "@/lib/format";
import { Avatar } from "../../ui/Avatar";
import { Dialog, Field, Toggle, ToastView, useToast, type Toast } from "../../ui/controls";
import { Icon } from "../../ui/Icon";
import { Empty, Header, Stat } from "../../ui/parts";
import { Pick } from "../../ui/Pick";
import { archiveClient, archiveProject, removeAssignment, saveAssignment, saveClient, saveProject, saveTask, setOnClient, type Result } from "./actions";
import { AddClients } from "./AddClients";
import "./clients.css";

type Assignment = CatalogProject["assignments"][number];
type Open =
  | { kind: "add" }
  | { kind: "client"; id: string }
  | { kind: "project"; id: string | null; clientId?: string }
  | { kind: "assign"; projectId: string }
  | { kind: "dates"; assignment: Assignment };
type Notify = (t: Toast) => void;

const csv = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
const matches = (q: string, ...xs: string[]) => xs.some((x) => x.toLowerCase().includes(q));

function when(a: { startsAt: string | null; endsAt: string | null }) {
  if (a.startsAt && a.endsAt) return `${shortDate(a.startsAt)} to ${shortDate(a.endsAt)}`;
  if (a.startsAt) return `From ${shortDate(a.startsAt)}, no end date`;
  if (a.endsAt) return `Until ${shortDate(a.endsAt)}`;
  return "Always";
}

type Worker = { who: string; team: boolean; known: boolean; name: string; editable: boolean; projects: string[] };

/** Who is on a client now, once each, with the projects they're on when it isn't all of them. */
export function workersOn(client: CatalogClient): Worker[] {
  const open = client.projects.filter((p) => !p.archived);
  const found = new Map<string, Worker>();
  for (const p of open) {
    for (const a of p.assignments) {
      if (a.past) continue;
      const worker = found.get(a.who) ?? { who: a.who, team: a.team, known: a.known, name: a.name, editable: true, projects: [] };
      if (!worker.projects.includes(p.name)) worker.projects.push(p.name);
      worker.editable &&= a.editable;
      found.set(a.who, worker);
    }
  }
  return [...found.values()]
    .map((w) => (w.projects.length === open.length ? { ...w, projects: [] } : w))
    .sort((a, b) => Number(b.team) - Number(a.team) || a.name.localeCompare(b.name));
}

/** The teams on a client by name, or Everyone when it's all of the firm's. */
function teamsOn(workers: Worker[], all: Catalog["teamLists"]) {
  const on = workers.filter((w) => w.team);
  return all.length && all.every((t) => on.some((w) => w.who === `team:${t.id}`)) ? "Everyone" : on.map((w) => w.name).join(", ");
}

/** The person behind "member:<id>". */
const memberOf = ({ who }: { who: string }) => who.slice("member:".length);
const workerName = (w: Worker) => (w.team ? `${w.name} team` : w.name);
const Face = ({ worker }: { worker: Worker }) => (
  worker.known && !worker.team ? <Avatar id={memberOf(worker)} name={worker.name} className="small" title={workerName(worker)} />
    : <span className="avatar small" title={workerName(worker)}>{worker.team ? <Icon name="people" size={14} /> : "?"}</span>
);

export function ClientsScreen({ data, selected, waiting = 0 }: { data: Catalog; selected?: string; waiting?: number }) {
  const [q, setQ] = useState("");
  const [current, setCurrent] = useState(selected);
  const [open, setOpen] = useState<Open | null>(null);
  const [toast, notify] = useToast();
  const active = data.clients.filter((c) => !c.archived);
  const tone = clientTones(active);
  const projects = data.clients.flatMap((c) => c.projects);
  const project = projects.find((p) => p.id === current);
  const client = project && data.clients.find((c) => c.id === project.clientId);
  const count = active.flatMap((c) => c.projects).filter((p) => !p.archived).length;
  const select = (id?: string) => {
    setCurrent(id);
    window.history.replaceState(null, "", id ? `?project=${id}` : "/clients");
  };

  const add = <button type="button" className="btn primary small" onClick={() => setOpen({ kind: "add" })}><Icon name="plus" />Add clients</button>;
  const head = (
    <Header title="Clients" sub={data.clients.length ? `${active.length} ${active.length === 1 ? "client" : "clients"} · ${count} ${count === 1 ? "project" : "projects"}` : ""}>
      {waiting > 0 && <Link href="/clients/check" className="btn secondary small">{waiting} from Claude to check</Link>}
      {data.canEdit && data.clients.length > 0 && add}
    </Header>
  );
  const edited = open?.kind === "client" ? data.clients.find((c) => c.id === open.id) : undefined;
  const dialogs = (
    <>
      {open?.kind === "add" && (
        <AddClients
          data={data}
          onClose={() => setOpen(null)}
          onAdded={(added) => {
            notify({ text: `Added ${added} ${added === 1 ? "client" : "clients"}` });
            setOpen(null);
          }}
        />
      )}
      {edited && <ClientDialog client={edited} data={data} onClose={() => setOpen(null)} notify={notify} />}
      {open?.kind === "project" && (
        <ProjectDialog
          project={projects.find((p) => p.id === open.id)}
          clientId={open.clientId}
          clients={data.clients}
          onClose={() => setOpen(null)}
          notify={notify}
        />
      )}
      {open?.kind === "assign" && project && <AssignDialog project={project} data={data} onClose={() => setOpen(null)} notify={notify} />}
      {open?.kind === "dates" && <DatesDialog assignment={open.assignment} onClose={() => setOpen(null)} notify={notify} />}
      <ToastView toast={toast} />
    </>
  );

  if (!data.clients.length) {
    return (
      <>
        {head}
        <div className="scroll"><Empty lede="No clients yet." action={data.canEdit && add} /></div>
        {dialogs}
      </>
    );
  }
  if (project && client) {
    return (
      <>
        {head}
        <div className="scroll">
          <ProjectDetail key={project.id} canEdit={data.canEdit} showsHours={data.showsHours} project={project} client={client} notify={notify} open={setOpen} back={() => select()} />
        </div>
        {dialogs}
      </>
    );
  }

  const needle = q.trim().toLowerCase();
  const found = (c: CatalogClient) => !needle || matches(needle, c.name, c.code, ...c.projects.flatMap((p) => [p.name, p.code]));
  const shown = active.filter(found).sort((a, b) => a.name.localeCompare(b.name));
  const listed = new Set(data.teamLists.map((t) => t.id));
  const teamless = shown.filter((c) => !c.teamIds.some((id) => listed.has(id)));
  const groups = [
    ...data.teamLists.map((t) => ({ id: t.id, name: t.name, clients: shown.filter((c) => c.teamIds.includes(t.id)) })),
    { id: "", name: teamless.length < shown.length ? "No team" : "", clients: teamless },
  ].filter((g) => g.clients.length);
  const past = data.clients.filter((c) => (c.archived || c.projects.some((p) => p.archived)) && found(c));

  const row = (c: CatalogClient, archived = false) => {
    const workers = archived ? [] : workersOn(c);
    const people = workers.filter((w) => !w.team);
    return (
      <tr key={c.id}>
        <td>
          <div className="client-name">
            <span className="tone-dot" data-tone={archived ? "none" : tone(c.id)} />
            {data.canEdit ? <button type="button" className="row-link" aria-label={`Edit ${c.name}`} onClick={() => setOpen({ kind: "client", id: c.id })}>{c.name}</button> : <b>{c.name}</b>}
            {c.private && <span role="img" aria-label="Private" title="Private"><Icon name="lock" size={14} /></span>}
          </div>
        </td>
        <td>{c.code}</td>
        <td>
          <div className="client-projects">
            {c.projects.filter((p) => (archived ? p.archived || c.archived : !p.archived)).map((p) => <button key={p.id} type="button" className="client-project" onClick={() => select(p.id)}>{p.name}</button>)}
            {data.canEdit && !archived && <button type="button" className="icon-btn" aria-label={`Add a project to ${c.name}`} title="Add a project" onClick={() => setOpen({ kind: "project", id: null, clientId: c.id })}><Icon name="plus" /></button>}
          </div>
        </td>
        <td>
          <div className="client-workers">
            {workers.length > people.length && <span>{teamsOn(workers, data.teamLists)}</span>}
            {people.slice(0, 6).map((w) => <Face key={w.who} worker={w} />)}
            {people.length > 6 && <span className="avatar small more">+{people.length - 6}</span>}
          </div>
        </td>
      </tr>
    );
  };

  return (
    <>
      {head}
      <div className="scroll">
        <label className="search client-search">
          <Icon name="search" />
          <input className="field small" placeholder="Find a client, project or code" aria-label="Find a client, project or code" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        {!groups.length && !past.length ? (
          <div className="empty">
            <p className="lede">Nothing matches “{q}”.</p>
            <button type="button" className="btn secondary small" onClick={() => setQ("")}>Clear search</button>
          </div>
        ) : (
          <table className="table clients-table">
            <thead><tr><th>Client</th><th>Code</th><th>Projects</th><th>Who works on it</th></tr></thead>
            {groups.map((g) => (
              <tbody key={g.id}>
                {g.name && <tr className="client-team"><th colSpan={4} scope="colgroup">{g.name} <span>{g.clients.length}</span></th></tr>}
                {g.clients.map((c) => row(c))}
              </tbody>
            ))}
            {past.length > 0 && (
              <tbody>
                <tr className="client-team"><th colSpan={4} scope="colgroup">Archived</th></tr>
                {past.map((c) => row(c, true))}
              </tbody>
            )}
          </table>
        )}
      </div>
      {dialogs}
    </>
  );
}

function useSave(notify: Notify) {
  const [busy, start] = useTransition();
  const save = (call: () => Promise<Result>, done: string) =>
    new Promise<boolean>((resolve) =>
      start(async () => {
        const r = await call().catch((): Result => ({ ok: false, message: "Couldn’t save: Daylens didn’t answer. Try again." }));
        notify(r.ok ? { text: done } : { text: r.message, error: true });
        resolve(r.ok);
      }),
    );
  return [busy, save] as const;
}

function ProjectDetail({ canEdit, showsHours, project, client, notify, open, back }: { canEdit: boolean; showsHours: boolean; project: CatalogProject; client: CatalogClient; notify: Notify; open: (o: Open) => void; back: () => void }) {
  const [saving, save] = useSave(notify);
  const busy = saving || !canEdit;
  const archived = project.archived || client.archived;
  const setClient = (changes: Record<string, string[]>, done: string) => save(() => saveClient(client.id, changes), done);
  return (
    <div className="stack detail">
      <div className="detail-head">
        <button type="button" className="icon-btn outline detail-back" aria-label="All clients" onClick={back}>
          <Icon name="chevron-left" />
        </button>
        <div className="grow">
          <div className="detail-kicker">{client.name} · {project.code}</div>
          <h2>{project.name}</h2>
        </div>
        {canEdit && <button type="button" className="btn secondary small" onClick={() => open({ kind: "project", id: project.id })}>
          <Icon name="edit" />
          Edit
        </button>}
      </div>
      {archived && (
        <div className="notice">
          <span>
            {project.archived ? "This project is archived" : `${client.name} is archived`}. It’s hidden from pickers and can’t be assigned; its hours stay in every report.
          </span>
          <button
            type="button"
            className="notice-action"
            disabled={busy}
            onClick={() => save(() => (project.archived ? archiveProject(project.id, false) : archiveClient(client.id, false)), `Restored ${project.archived ? project.name : client.name}`)}
          >
            Restore
          </button>
        </div>
      )}
      {showsHours && <div className="stats">
        <Stat label="This week" value={hoursText(project.seconds)} unit="h" />
        <Stat label="People with time on it" value={project.people} />
      </div>}
      <section>
        <h3 className="section-title">Billing</h3>
        <div className="rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <span className="settings-row-label">Billable</span>
              <span className="settings-row-detail">Counts toward billable hours and goes to Odoo as billable time.</span>
            </div>
            <Toggle
              checked={project.billable}
              label="Billable"
              disabled={busy}
              onChange={(next) => save(() => saveProject(project.id, { billable: next }), `${project.name} is ${next ? "billable" : "non-billable"}`)}
            />
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <span className="settings-row-label">Odoo project</span>
              <span className="settings-row-detail">Approved hours go to the Odoo project with this code.</span>
            </div>
            <span className="muted num">{project.code}</span>
          </div>
          {showsHours && <div className="settings-row">
            <div className="settings-row-text">
              <span className="settings-row-label">Client summary</span>
              <span className="settings-row-detail">Hours, approvals and notes over a range, in words for a bill.</span>
            </div>
            <Link className="btn secondary small" href={`/clients/summary?client=${client.id}`}>Open</Link>
          </div>}
        </div>
      </section>
      <section>
        <h3 className="section-title">Timesheet tasks</h3>
        <p className="settings-row-detail">People assigned to this project can split their hours between tasks. A single task fills in automatically.</p>
        <Chips label="Task name" canEdit={canEdit && !archived} busy={busy} items={project.tasks} onChange={(next, done) => {
          const removed = project.tasks.find((name) => !next.includes(name));
          return save(() => saveTask(project.id, removed ?? next.at(-1)!, !!removed), done);
        }} />
      </section>
      <section>
        <h3 className="section-title">How Daylens spots it</h3>
        <dl className="kv spots">
            <dt>Client names</dt>
            <dd><Chips label="Other name" fixed={client.name} canEdit={canEdit} busy={busy} items={client.aliases} onChange={(aliases, done) => setClient({ aliases }, done)} /></dd>
            <dt>Keywords</dt>
            <dd><Chips label="Keyword" canEdit={canEdit} busy={busy} items={project.keywords} onChange={(keywords, done) => save(() => saveProject(project.id, { keywords }), done)} /></dd>
            <dt>Websites</dt>
            <dd><Chips label="Website" canEdit={canEdit} busy={busy} items={client.domains} onChange={(domains, done) => setClient({ domains }, done)} /></dd>
            <dt>Email domains</dt>
            <dd><Chips label="Email domain" canEdit={canEdit} busy={busy} items={client.emailDomains} onChange={(emailDomains, done) => setClient({ emailDomains }, done)} /></dd>
        </dl>
      </section>
      <section>
        <div className="section-head">
          <h3 className="section-title">Assigned</h3>
          {canEdit && !archived && (
            <button type="button" className="btn quiet small" onClick={() => open({ kind: "assign", projectId: project.id })}>
              <Icon name="plus" />
              Assign
            </button>
          )}
        </div>
        <div className="rows">
          {project.assignments.length === 0 ? (
            <p className="quiet-line">No one is assigned yet.</p>
          ) : (
            project.assignments.map((a) => (
              <div key={a.id} className="settings-row">
                {a.known && !a.team ? <Avatar id={memberOf(a)} name={a.name} /> : <span className="avatar">{a.team ? <Icon name="people" size={14} /> : "?"}</span>}
                <div className="settings-row-text">
                  <span className="settings-row-label">{a.team ? `${a.name} team` : a.name}</span>
                  <span className="settings-row-detail">{when(a)}</span>
                </div>
                {a.editable && (
                  <>
                    <button type="button" className="icon-btn" aria-label={`Change dates for ${a.name}`} onClick={() => open({ kind: "dates", assignment: a })}>
                      <Icon name="edit" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Remove ${a.name}`}
                      disabled={busy}
                      onClick={() => save(() => removeAssignment(a.id), `${a.name} unassigned from ${project.name}`)}
                    >
                      <Icon name="x" />
                    </button>
                  </>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}

function Chips({ canEdit, items, fixed, label, busy, onChange }: { canEdit: boolean; items: string[]; fixed?: string; label: string; busy: boolean; onChange: (next: string[], done: string) => Promise<boolean> }) {
  const [adding, setAdding] = useState<string | null>(null);
  const add = async () => {
    const v = adding?.trim();
    if (!v) return setAdding(null);
    if (await onChange([...items, v], `Added ${v}`)) setAdding(null);
  };
  return (
    <div className="chips">
      {fixed && <span className="chip-x fixed" title="The client’s own name always counts">{fixed}</span>}
      {items.map((x) => (
        <span key={x} className="chip-x">
          {x}
          {canEdit && <button type="button" aria-label={`Remove ${x}`} disabled={busy} onClick={() => onChange(items.filter((y) => y !== x), `Removed ${x}`)}>
            <Icon name="x" size={12} />
          </button>}
        </span>
      ))}
      {!canEdit ? !fixed && !items.length && <span className="faint">None</span> : adding === null ? (
        <button type="button" className="chip-x add" disabled={busy} onClick={() => setAdding("")}>
          <Icon name="plus" size={12} />
          Add
        </button>
      ) : (
        <input
          className="chip-input"
          autoFocus
          aria-label={label}
          placeholder={label}
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          onBlur={() => !adding.trim() && setAdding(null)}
          onKeyDown={(e) => {
            if (e.key === "Enter") add();
            if (e.key === "Escape") setAdding(null);
          }}
        />
      )}
    </div>
  );
}

/** The fields, busy state and errors every dialog shares. A failed save keeps what was typed and says why. */
function useForm<T extends Record<string, string | boolean>>(initial: T) {
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, start] = useTransition();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const set = (k: keyof T) => (v: string | boolean) => setValues((x) => ({ ...x, [k]: v }));
  const submit = (call: () => Promise<Result>, ok: (r: Extract<Result, { ok: true }>) => void) =>
    start(async () => {
      const r = await call().catch((): Result => ({ ok: false, message: "Couldn’t save: Daylens didn’t answer. Your changes are still in the form." }));
      if (r.ok) return ok(r);
      setErrors(r.fields ?? { form: r.message });
    });
  return { values, set, errors, busy, submit, alive };
}

function Actions({ busy, label, onClose, left }: { busy: boolean; label: string; onClose: () => void; left?: ReactNode }) {
  return (
    <div className="dialog-actions">
      {left}
      <span className="grow" />
      <button type="button" className="btn quiet small" onClick={onClose}>Cancel</button>
      <button type="submit" className="btn primary small" disabled={busy} aria-busy={busy}>{label}</button>
    </div>
  );
}

function ClientDialog({ client, data, onClose, notify }: { client: CatalogClient; data: Catalog; onClose: () => void; notify: Notify }) {
  const { teams, assignable } = data;
  const f = useForm({ name: client.name, code: client.code, billable: client.billable, private: client.private });
  const [teamIds, setTeamIds] = useState(client.teamIds);
  const [moving, save] = useSave(notify);
  const workers = workersOn(client);
  const others = [
    ...assignable.teams.map((t) => ({ value: `team:${t.id}`, label: `${t.name} team` })),
    ...assignable.members.map((m) => ({ value: `member:${m.id}`, label: m.name })),
  ].filter((o) => !workers.some((w) => w.who === o.value && !w.projects.length));
  const [archiving, start] = useTransition();
  const { values: v, errors: e } = f;
  const archive = () =>
    start(async () => {
      const r = await archiveClient(client.id, !client.archived).catch((): Result => ({ ok: false, message: "Couldn’t archive the client: Daylens didn’t answer. Try again." }));
      notify(r.ok ? { text: client.archived ? `Restored ${client.name}` : `Archived ${client.name} and hid its projects from pickers` } : { text: r.message, error: true });
      if (r.ok && f.alive.current) onClose();
    });
  return (
    <Dialog
      title="Edit client"
      onClose={onClose}
      onSubmit={() =>
        f.submit(
          () => saveClient(client.id, { name: v.name, code: v.code, billable: v.billable, private: v.private, teamIds }),
          () => {
            if (!f.alive.current) return;
            notify({ text: `Saved ${v.name.trim()}` });
            onClose();
          },
        )
      }
    >
      <div className="form-row client-words">
        <Field label="Name" error={e.name}>
          <input className="field" aria-invalid={!!e.name} value={v.name} onChange={(x) => f.set("name")(x.target.value)} />
        </Field>
        <Field label="Code" error={e.code}>
          <input className="field" aria-invalid={!!e.code} value={v.code} onChange={(x) => f.set("code")(x.target.value)} />
        </Field>
      </div>
      {teams.length > 0 && (
        <div className="field-label" role="group" aria-label="Teams">
          Teams
          <div className="chips">
            {teams.map((t) => {
              const on = teamIds.includes(t.id);
              return (
                <button key={t.id} type="button" className="chip-x add" aria-pressed={on} onClick={() => setTeamIds(on ? teamIds.filter((x) => x !== t.id) : [...teamIds, t.id])}>
                  {t.name}
                </button>
              );
            })}
          </div>
          {e.teamIds && <span className="field-error">{e.teamIds}</span>}
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <span className="grow" style={{ font: "var(--body-strong)" }}>Billable client</span>
        <Toggle checked={v.billable} label="Billable client" onChange={f.set("billable")} />
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <span className="grow">
          <span style={{ display: "block", font: "var(--body-strong)" }}>Private</span>
          <span className="muted" style={{ font: "var(--caption)" }}>Hidden from staff, unless you add them.</span>
        </span>
        <Toggle checked={v.private} label="Private" onChange={f.set("private")} />
      </div>
      {!client.archived && (
        <section className="client-people" aria-label="Who works on it">
          <div>
            <span className="grow">Who works on it</span>
            {others.length > 0 && <Pick quiet label="Add someone" options={others} disabled={moving} onPick={(who) => save(() => setOnClient(client.id, who, true), `Added ${others.find((o) => o.value === who)!.label} to ${client.name}`)} />}
          </div>
          {workers.map((w) => (
            <div key={w.who}>
              <Face worker={w} />
              <span className="grow">{workerName(w)}{w.projects.length > 0 && <small>Only {w.projects.join(", ")}</small>}</span>
              {w.editable && <button type="button" className="icon-btn" aria-label={`Take ${workerName(w)} off ${client.name}`} title="Remove" disabled={moving} onClick={() => save(() => setOnClient(client.id, w.who, false), `Took ${workerName(w)} off ${client.name}`)}><Icon name="x" /></button>}
            </div>
          ))}
          {!workers.length && <p className="muted">Nobody yet.</p>}
        </section>
      )}
      {e.form && <p className="form-error">{e.form}</p>}
      <Actions
        busy={f.busy}
        label="Save"
        onClose={onClose}
        left={(
          <button type="button" className={`btn small ${client.archived ? "secondary" : "danger-quiet"}`} disabled={archiving} aria-busy={archiving} onClick={archive}>
            {client.archived ? "Restore client" : "Archive client"}
          </button>
        )}
      />
    </Dialog>
  );
}

function ProjectDialog({
  project,
  clientId,
  clients,
  onClose,
  notify,
}: {
  project?: CatalogProject;
  clientId?: string;
  clients: CatalogClient[];
  onClose: () => void;
  notify: Notify;
}) {
  const choices = clients.filter((c) => !c.archived || c.id === project?.clientId);
  const f = useForm({ name: project?.name ?? "", clientId: project?.clientId ?? clientId ?? choices[0]?.id ?? "", code: project?.code ?? "", keywords: project?.keywords.join(", ") ?? "", billable: project?.billable ?? true });
  const [archiving, start] = useTransition();
  const { values: v, errors: e } = f;
  const archive = () =>
    start(async () => {
      const r = await archiveProject(project!.id, !project!.archived).catch((): Result => ({ ok: false, message: "Couldn’t archive the project: Daylens didn’t answer. Try again." }));
      notify(r.ok ? { text: project!.archived ? `Restored ${project!.name}` : `Archived ${project!.name}. Its hours stay in every report` } : { text: r.message, error: true });
      if (r.ok && f.alive.current) onClose();
    });
  return (
    <Dialog
      title={project ? "Edit project" : "New project"}
      onClose={onClose}
      onSubmit={() =>
        f.submit(
          () => saveProject(project?.id ?? null, { name: v.name, clientId: v.clientId, code: v.code, keywords: csv(v.keywords), billable: v.billable }),
          () => {
            notify({ text: project ? `Saved ${v.name.trim()}` : `Created ${v.name.trim()}` });
            if (f.alive.current) onClose();
          },
        )
      }
    >
      <Field label="Name" error={e.name}>
        <input className="field" aria-invalid={!!e.name} value={v.name} onChange={(x) => f.set("name")(x.target.value)} placeholder="2027 tax return" />
      </Field>
      <div className="form-row">
        <Field label="Client" error={e.clientId}>
          <select className="field" aria-invalid={!!e.clientId} value={v.clientId} onChange={(x) => f.set("clientId")(x.target.value)}>
            {choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Code" error={e.code}>
          <input className="field" aria-invalid={!!e.code} value={v.code} onChange={(x) => f.set("code")(x.target.value)} placeholder="LKB-TAX-27" />
        </Field>
      </div>
      <Field label="Keywords people’s work might mention" error={e.keywords}>
        <input className="field" value={v.keywords} onChange={(x) => f.set("keywords")(x.target.value)} placeholder="year-end, stock count" />
      </Field>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <span className="grow" style={{ font: "var(--body-strong)" }}>Billable</span>
        <Toggle checked={v.billable} label="Billable" onChange={f.set("billable")} />
      </div>
      {e.form && <p className="form-error">{e.form}</p>}
      <Actions
        busy={f.busy}
        label={project ? "Save" : "Create project"}
        onClose={onClose}
        left={project && (
          <button type="button" className={`btn small ${project.archived ? "secondary" : "danger-quiet"}`} disabled={archiving} aria-busy={archiving} onClick={archive}>
            {project.archived ? "Restore project" : "Archive project"}
          </button>
        )}
      />
    </Dialog>
  );
}

export function AssignDialog({ project, data, onClose, notify }: { project: CatalogProject; data: Catalog; onClose: () => void; notify: Notify }) {
  const { teams, members } = data.assignable;
  const f = useForm({ who: "", startsAt: "", endsAt: "" });
  const { values: v, errors: e } = f;
  const [kind, id] = v.who.split(":");
  const name = kind === "team" ? `${teams.find((t) => t.id === id)?.name} team` : members.find((m) => m.id === id)?.name;
  return (
    <Dialog
      title={`Assign to ${project.name}`}
      onClose={onClose}
      onSubmit={() =>
        f.submit(
          () => saveAssignment(null, { projectId: project.id, [kind === "team" ? "teamId" : "memberId"]: id, startsAt: v.startsAt, endsAt: v.endsAt }),
          () => {
            notify({ text: `${name} assigned to ${project.name}` });
            if (f.alive.current) onClose();
          },
        )
      }
    >
      <Field label="Person or team" error={e.who}>
        <select className="field" aria-invalid={!!e.who} value={v.who} onChange={(x) => f.set("who")(x.target.value)}>
          <option value="" disabled>Pick a person or team</option>
          <optgroup label="Teams">
            {teams.map((t) => <option key={t.id} value={`team:${t.id}`}>{t.name} team</option>)}
          </optgroup>
          <optgroup label="People">
            {members.map((m) => <option key={m.id} value={`member:${m.id}`}>{m.name}</option>)}
          </optgroup>
        </select>
      </Field>
      <DateFields values={v} errors={e} set={f.set} />
      <p className="muted" style={{ font: "var(--caption)" }}>Assigned people’s work leans toward this project when Daylens isn’t sure.</p>
      {e.form && <p className="form-error">{e.form}</p>}
      <Actions busy={f.busy} label="Assign" onClose={onClose} />
    </Dialog>
  );
}

function DatesDialog({ assignment, onClose, notify }: { assignment: Assignment; onClose: () => void; notify: Notify }) {
  const f = useForm({ startsAt: assignment.startsAt ?? "", endsAt: assignment.endsAt ?? "" });
  return (
    <Dialog
      title={`${assignment.team ? `${assignment.name} team` : assignment.name}’s dates`}
      onClose={onClose}
      onSubmit={() =>
        f.submit(
          () => saveAssignment(assignment.id, f.values),
          () => {
            notify({ text: `Saved ${assignment.name}’s dates` });
            if (f.alive.current) onClose();
          },
        )
      }
    >
      <DateFields values={f.values} errors={f.errors} set={f.set} />
      {f.errors.form && <p className="form-error">{f.errors.form}</p>}
      <Actions busy={f.busy} label="Save" onClose={onClose} />
    </Dialog>
  );
}

function DateFields({ values, errors, set }: { values: { startsAt: string; endsAt: string }; errors: Record<string, string>; set: (k: "startsAt" | "endsAt") => (v: string) => void }) {
  return (
    <div className="form-row">
      <Field label="From (optional)" error={errors.startsAt}>
        <input type="date" className="field" aria-invalid={!!errors.startsAt} value={values.startsAt} onChange={(x) => set("startsAt")(x.target.value)} />
      </Field>
      <Field label="Until (optional)" error={errors.endsAt}>
        <input type="date" className="field" aria-invalid={!!errors.endsAt} value={values.endsAt} onChange={(x) => set("endsAt")(x.target.value)} />
      </Field>
    </div>
  );
}
