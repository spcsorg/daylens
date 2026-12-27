"use client";

import { Fragment, useState } from "react";
import { clientTones } from "@/lib/colors";
import type { Setup, SetupClient } from "@/lib/data/setup";
import { archiveClient, archiveProject, saveClient, saveProject } from "../../(admin)/clients/actions";
import { Toggle } from "../../ui/controls";
import { Icon } from "../../ui/Icon";
import { billable, newProject } from "../actions";
import { EditText } from "../EditText";
import { SetupStep } from "../SetupFrame";
import { useRows } from "../useRows";

const PRIVATE = "Hidden from staff, unless you add them.";

export function ClientsStep({ data }: { data: Setup }) {
  const { teams, firm } = data;
  const { rows, errors, patch, save, remove } = useRows(data.clients);
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  const [dragged, setDragged] = useState<{ id: string; from: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const clients = rows.filter((c) => !c.own);
  const own = rows.filter((c) => c.own);
  const tone = clientTones(clients);
  const needle = q.trim().toLowerCase();
  const shown = clients.filter((c) => !needle || [c.name, c.code, ...c.projects.map((p) => p.name)].some((x) => x.toLowerCase().includes(needle)));
  const teamless = shown.filter((c) => !c.teamIds.length);
  const bare = clients.filter((c) => !c.projects.length).length;

  const setTeams = (c: SetupClient, teamIds: string[]) => save(c, { teamIds }, () => saveClient(c.id, { teamIds }));
  const drop = (teamId: string) => {
    const c = dragged && clients.find((x) => x.id === dragged.id);
    if (c && dragged.from !== teamId) setTeams(c, [...new Set([...c.teamIds.filter((x) => x !== dragged.from), teamId])]);
    setDragged(null);
    setOver(null);
  };
  const addProject = async (c: SetupClient, name: string) => {
    setAdding(null);
    const r = await save(c, {}, () => newProject(c.id, name));
    if (r.ok) patch(c.id, (now) => ({ projects: [...now.projects, { id: r.id!, name }] }));
    return true;
  };

  const nameAndCode = (c: SetupClient) => (
    <>
      <td>
        <div className="setup-name">
          <span className="tone-dot" data-tone={tone(c.id)} />
          <EditText value={c.name} label="Client name" onSave={async (name) => (await save(c, {}, () => saveClient(c.id, { name }))).ok && (patch(c.id, () => ({ name })), true)} />
        </div>
      </td>
      <td>
        <EditText value={c.code} label={`Code for ${c.name}`} className="code" onSave={async (typed) => {
          const code = typed.toUpperCase();
          return (await save(c, {}, () => saveClient(c.id, { code }))).ok && (patch(c.id, () => ({ code })), true);
        }} />
      </td>
    </>
  );
  const problem = (c: SetupClient, key = c.id) => errors[c.id] && (
    <tr key={`${key}-problem`} className="setup-problem"><td colSpan={6} role="alert">{errors[c.id]}</td></tr>
  );
  const cross = (c: SetupClient) => (
    <td className="setup-remove">
      <button type="button" className="icon-btn" aria-label={`Remove ${c.name}`} title="Remove" onClick={async () => {
        if ((await save(c, {}, () => archiveClient(c.id, true))).ok) remove(c.id);
      }}>
        <Icon name="x" />
      </button>
    </td>
  );

  const row = (c: SetupClient, teamId: string) => (
    <Fragment key={c.id}>
      <tr
        data-problem={!!errors[c.id]}
        draggable
        onDragStart={(e) => {
          if ((e.target as HTMLElement).closest("input")) return e.preventDefault();
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", c.name);
          setDragged({ id: c.id, from: teamId });
        }}
        onDragEnd={() => { setDragged(null); setOver(null); }}
      >
        {nameAndCode(c)}
        <td>
          <div className="setup-projects">
            {c.projects.map((p) => (
              <span key={p.id} className="setup-project">
                <EditText value={p.name} label={`Project of ${c.name}`} onSave={async (name) => {
                  const r = await save(c, {}, () => saveProject(p.id, { name }));
                  if (r.ok) patch(c.id, (now) => ({ projects: now.projects.map((x) => (x.id === p.id ? { ...x, name } : x)) }));
                  return r.ok;
                }} />
                <button type="button" aria-label={`Remove ${p.name}`} title="Remove" onClick={async () => {
                  if ((await save(c, {}, () => archiveProject(p.id, true))).ok) patch(c.id, (now) => ({ projects: now.projects.filter((x) => x.id !== p.id) }));
                }}>
                  <Icon name="x" size={12} />
                </button>
              </span>
            ))}
            {adding === `${teamId}:${c.id}` ? (
              <span className="setup-project"><EditText value="" label={`New project for ${c.name}`} autoFocus onSave={(name) => addProject(c, name)} onLeave={() => setAdding(null)} /></span>
            ) : (
              <button type="button" className="icon-btn" aria-label={`Add a project to ${c.name}`} title="Add a project" onClick={() => setAdding(`${teamId}:${c.id}`)}><Icon name="plus" /></button>
            )}
          </div>
        </td>
        <td><Toggle checked={c.billable} label={`${c.name} is billable`} onChange={(on) => save(c, { billable: on }, () => billable(c.id, on))} /></td>
        <td><Toggle checked={c.private} label={`${c.name} is private`} onChange={(on) => save(c, { private: on }, () => saveClient(c.id, { private: on }))} /></td>
        {cross(c)}
      </tr>
      {problem(c, `${teamId}:${c.id}`)}
    </Fragment>
  );

  return (
    <SetupStep
      title={clients.length ? `Your ${clients.length === 1 ? "client is" : `${clients.length} clients are`} here` : "No clients yet"}
      line={clients.length ? "Check them, then continue." : "You can add them later, on the Clients page."}
      tools={clients.length > 0 && (
        <label className="search">
          <Icon name="search" />
          <input className="field small" placeholder="Search clients" aria-label="Search clients" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      )}
      card={
        <>
          <span className="setup-count">{clients.length}</span>
          <span>{clients.length === 1 ? "client" : "clients"}</span>
          <div className="setup-dots">{clients.map((c) => <span key={c.id} className="tone-dot" data-tone={tone(c.id)} />)}</div>
        </>
      }
    >
      {teamless.length > 0 && teams.length > 0 && (
        <table className="table setup-table setup-teamless">
          <caption>Which team? <span>{teamless.length}</span></caption>
          <tbody>
            {teamless.map((c) => (
              <Fragment key={c.id}>
                <tr data-problem={!!errors[c.id]}>
                  {nameAndCode(c)}
                  <td>
                    <div className="setup-choices">
                      {teams.map((t) => <button key={t.id} type="button" className="btn secondary small" aria-label={`${t.name}, for ${c.name}`} onClick={() => setTeams(c, [t.id])}>{t.name}</button>)}
                    </div>
                  </td>
                  {cross(c)}
                </tr>
                {problem(c)}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
      {(clients.length > teamless.length || !teams.length) && clients.length > 0 && (
        <table className="table setup-table">
          <thead>
            <tr>
              <th>Client</th>
              <th>Code</th>
              <th>Projects</th>
              <th>Billable</th>
              <th><span className="setup-info">Private<span role="img" aria-label={PRIVATE} title={PRIVATE}><Icon name="info" /></span></span></th>
              <th><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          {teams.length ? teams.map((t) => {
            const inTeam = shown.filter((c) => c.teamIds.includes(t.id));
            if (!inTeam.length && (needle || !dragged)) return null;
            return (
              <tbody
                key={t.id}
                data-over={over === t.id}
                onDragOver={(e) => { if (dragged) { e.preventDefault(); setOver(t.id); } }}
                onDrop={(e) => { e.preventDefault(); drop(t.id); }}
              >
                <tr className="setup-team"><th colSpan={6} scope="colgroup">{t.name} <span>{inTeam.length}</span></th></tr>
                {inTeam.map((c) => row(c, t.id))}
              </tbody>
            );
          }) : <tbody>{shown.map((c) => row(c, ""))}</tbody>}
        </table>
      )}
      {needle && !shown.length && (
        <div className="empty">
          <p className="lede">Nothing matches “{q}”.</p>
          <button type="button" className="btn secondary small" onClick={() => setQ("")}>Clear search</button>
        </div>
      )}
      {bare > 0 && <p className="setup-note">{bare === 1 ? "1 client has no project. Continue gives it one called Client work." : `${bare} clients have no project. Continue gives each one called Client work.`}</p>}
      {(own.length ? own.map((c) => c.name) : data.hasOwnWork ? [] : [`${firm}’s own work`]).map((name) => (
        <div key={name} className="setup-own"><Icon name="clock" /><b>{name}</b> not billable</div>
      ))}
    </SetupStep>
  );
}
