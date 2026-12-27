"use client";

import { Fragment, useState, type ComponentType } from "react";
import { clientTones } from "@/lib/colors";
import type { DraftClient, FirmClients, Problem } from "@/lib/domain/lists";
import { Toggle } from "../../ui/controls";
import { Icon } from "../../ui/Icon";
import { EditText } from "../EditText";
import { SetupStep, type Go, type StepProps } from "../SetupFrame";

const PRIVATE = "Hidden from staff, unless you add them.";

/** What editing a row does. Each answers whether it was taken, so words that were refused stay for fixing. */
export type ClientEdits = {
  change: (c: DraftClient, changes: Partial<Pick<DraftClient, "name" | "code" | "teamIds" | "billable" | "private">>) => Promise<boolean>;
  addProject: (c: DraftClient, name: string) => Promise<boolean>;
  renameProject: (c: DraftClient, id: string, name: string) => Promise<boolean>;
  removeProject: (c: DraftClient, id: string) => Promise<boolean>;
  remove: (c: DraftClient) => Promise<boolean>;
};

/** The list to check, for clients the firm has and for ones about to be added. Rows with a problem come first. */
export function ClientsList({ Frame = SetupStep, teams, clients, own, title, line, note, errors = {}, problems = {}, edits, go, onAddMore, onBack }: {
  /** What the list sits in: a step of setup, or a dialog. */
  Frame?: ComponentType<StepProps>; teams: FirmClients["teams"]; clients: DraftClient[]; own: string[]; title: string; line?: string; note?: string;
  errors?: Record<string, string>; problems?: Record<string, Problem>; edits: ClientEdits; go?: Go; onAddMore: () => void; onBack?: () => void;
}) {
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  const [dragged, setDragged] = useState<{ id: string; from: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const tone = clientTones(clients);
  const needle = q.trim().toLowerCase();
  const shown = clients.filter((c) => !needle || [c.name, c.code, ...c.projects.map((p) => p.name)].some((x) => x.toLowerCase().includes(needle)));
  const teamUnknown = clients.filter((c) => problems[c.id]?.field === "team");
  const wrong = clients.filter((c) => problems[c.id] && !teamUnknown.includes(c));
  const right = shown.filter((c) => !problems[c.id]);
  const ready = clients.length - wrong.length - teamUnknown.length;
  const teamless = [...teamUnknown, ...right.filter((c) => !c.teamIds.length)];
  const bare = clients.filter((c) => !c.projects.length && !c.here && !problems[c.id]).length;

  const drop = (teamId: string) => {
    const c = dragged && clients.find((x) => x.id === dragged.id);
    if (c && dragged.from !== teamId) void edits.change(c, { teamIds: [...new Set([...c.teamIds.filter((x) => x !== dragged.from), teamId])] });
    setDragged(null);
    setOver(null);
  };

  const nameAndCode = (c: DraftClient) => (
    <>
      <td>
        <div className="setup-name">
          <span className="tone-dot" data-tone={tone(c.id)} />
          {c.here ? <b>{c.name}</b> : <EditText value={c.name} label="Client name" placeholder="Client name" invalid={problems[c.id]?.field === "name"} onSave={(name) => edits.change(c, { name })} />}
        </div>
      </td>
      <td>{c.here ? c.code : <EditText value={c.code} label={`Code for ${c.name || "this client"}`} className="code" invalid={problems[c.id]?.field === "code"} onSave={(code) => edits.change(c, { code: code.toUpperCase() })} />}</td>
    </>
  );
  const problemOf = (c: DraftClient) => errors[c.id] || problems[c.id]?.text;
  const problem = (c: DraftClient, columns = 6) => problemOf(c) && <tr className="setup-problem"><td colSpan={columns} role="alert">{problemOf(c)}</td></tr>;
  const cross = (c: DraftClient) => (
    <td className="setup-remove">
      <button type="button" className="icon-btn" aria-label={`Remove ${c.name || "this line"}`} title="Remove" onClick={() => edits.remove(c)}>
        <Icon name="x" />
      </button>
    </td>
  );

  const row = (c: DraftClient, teamId: string) => (
    <Fragment key={c.id}>
      <tr
        data-problem={!!problemOf(c)}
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
                <EditText value={p.name} label={`Project of ${c.name}`} onSave={(name) => edits.renameProject(c, p.id, name)} />
                <button type="button" aria-label={`Remove ${p.name}`} title="Remove" onClick={() => edits.removeProject(c, p.id)}>
                  <Icon name="x" size={12} />
                </button>
              </span>
            ))}
            {adding === `${teamId}:${c.id}` ? (
              <span className="setup-project"><EditText value="" label={`New project for ${c.name}`} autoFocus onSave={(name) => { setAdding(null); return edits.addProject(c, name); }} onLeave={() => setAdding(null)} /></span>
            ) : (
              <button type="button" className="icon-btn" aria-label={`Add a project to ${c.name}`} title="Add a project" onClick={() => setAdding(`${teamId}:${c.id}`)}><Icon name="plus" /></button>
            )}
          </div>
        </td>
        <td><Toggle checked={c.billable} disabled={c.here} label={`${c.name} is billable`} onChange={(on) => edits.change(c, { billable: on })} /></td>
        <td><Toggle checked={c.private} disabled={c.here} label={`${c.name} is private`} onChange={(on) => edits.change(c, { private: on })} /></td>
        {cross(c)}
      </tr>
      {problem(c)}
    </Fragment>
  );

  return (
    <Frame
      title={title}
      line={line}
      go={go}
      onBack={onBack}
      tools={
        <>
          <label className="search">
            <Icon name="search" />
            <input className="field small" placeholder="Search clients" aria-label="Search clients" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          {note && <span className="setup-note">{note}</span>}
          <button type="button" className="btn quiet small" onClick={onAddMore}>Add more</button>
        </>
      }
      card={
        <>
          <span className="setup-count">{ready}</span>
          <span>{ready === 1 ? "client" : "clients"}{ready < clients.length && " ready"}</span>
          <div className="setup-dots">{clients.map((c) => <span key={c.id} className="tone-dot" data-tone={problems[c.id] ? undefined : tone(c.id)} />)}</div>
        </>
      }
    >
      {teamless.length > 0 && teams.length > 0 && (
        <table className="table setup-table setup-teamless">
          <caption>Which team? <span>{teamless.length}</span></caption>
          <tbody>
            {teamless.map((c) => (
              <Fragment key={c.id}>
                <tr data-problem={!!problemOf(c)}>
                  {nameAndCode(c)}
                  <td>
                    <div className="setup-choices">
                      {teams.map((t) => <button key={t.id} type="button" className="btn secondary small" aria-label={`${t.name}, for ${c.name}`} onClick={() => edits.change(c, { teamIds: [...new Set([...c.teamIds, t.id])] })}>{t.name}</button>)}
                    </div>
                  </td>
                  {cross(c)}
                </tr>
                {problem(c, 4)}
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
          {wrong.length > 0 && <tbody className="setup-wrong">{wrong.map((c) => row(c, c.teamIds[0] ?? ""))}</tbody>}
          {teams.length ? teams.map((t) => {
            const inTeam = right.filter((c) => c.teamIds.includes(t.id));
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
          }) : <tbody>{right.map((c) => row(c, ""))}</tbody>}
        </table>
      )}
      {needle && !shown.length && ready === clients.length && (
        <div className="empty">
          <p className="lede">Nothing matches “{q}”.</p>
          <button type="button" className="btn secondary small" onClick={() => setQ("")}>Clear search</button>
        </div>
      )}
      {bare > 0 && <p className="setup-note">{bare === 1 ? "1 client has no project, so it gets one called Client work." : `${bare} clients have no project, so each gets one called Client work.`}</p>}
      {own.map((name) => (
        <div key={name} className="setup-own"><Icon name="clock" /><b>{name}</b> not billable</div>
      ))}
    </Frame>
  );
}
