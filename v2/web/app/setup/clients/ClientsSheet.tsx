"use client";

import { useState, type ReactNode } from "react";
import type { DraftClient } from "@/lib/domain/lists";
import { Toggle } from "../../ui/controls";
import { Icon } from "../../ui/Icon";
import { EditText } from "../EditText";
import { SetupStep } from "../SetupFrame";
import { Field, SheetHead, SheetSearch, TeamFold } from "../Sheet";
import { PRIVATE, type ClientsListProps } from "./ClientsList";
import { useClientList } from "./useClientList";

// A client can occur under several teams. Mount only the editors opened, keeping unsaved fields on collapse.
function ClientDetails({ open, summary, children }: { open: boolean; summary: ReactNode; children: ReactNode }) {
  const [visited, setVisited] = useState(open);
  return (
    <details open={open || undefined} onToggle={(event) => { if (event.currentTarget.open) setVisited(true); }}>
      <summary className="setup-row" onClick={() => setVisited(true)}>{summary}</summary>
      {(open || visited) && children}
    </details>
  );
}

/** Setup's list to check: each team opens to its clients, and a client opens to everything about it. */
export function ClientsSheet({ teams, clients, own, title, line, note, errors = {}, problems = {}, edits, go, onAddMore, onBack }: ClientsListProps) {
  const { q, setQ, adding, setAdding, dragged, setDragged, over, setOver, tone, needle, shown, wrong, right, ready, teamless, bare, drop, problemOf } = useClientList(clients, problems, errors, edits);

  const row = (c: DraftClient, teamId: string, choices = false) => {
    const problem = problemOf(c);
    const [spot, name] = [`${teamId}:${c.id}`, c.name || "this line"];
    return (
      <div
        key={c.id}
        className="sheet-item"
        data-problem={!!problem}
        draggable={teams.length > 1 && !!teamId}
        onDragStart={(e) => {
          if ((e.target as HTMLElement).closest("input")) return e.preventDefault();
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", c.name);
          setDragged({ id: c.id, from: teamId });
        }}
        onDragEnd={() => { setDragged(null); setOver(null); }}
      >
        <ClientDetails open={!!problem && !choices} summary={
          <>
            <span className="tone-dot" data-tone={tone(c.id)} />
            <span className="sheet-name"><b>{c.name || "No name"}</b><small>{[c.code, ...c.projects.map((p) => p.name)].filter(Boolean).join(" · ")}</small></span>
            {c.private && <span className="sheet-lock" role="img" aria-label="Private" title={PRIVATE}><Icon name="lock" /></span>}
            <Icon name="chevron-down" />
          </>
        }>
          <div className="sheet-fields">
            {!c.here && <Field label="Name"><EditText value={c.name} label="Client name" placeholder="Client name" invalid={problems[c.id]?.field === "name"} onSave={(x) => edits.change(c, { name: x })} /></Field>}
            {!c.here && <Field label="Code"><EditText value={c.code} label={`Code for ${name}`} className="code" invalid={problems[c.id]?.field === "code"} onSave={(x) => edits.change(c, { code: x.toUpperCase() })} /></Field>}
            <Field label="Projects">
              <div className="setup-projects">
                {c.projects.map((p) => (
                  <span key={p.id} className="setup-project">
                    <EditText value={p.name} label={`Project of ${c.name}`} onSave={(x) => edits.renameProject(c, p.id, x)} />
                    <button type="button" aria-label={`Remove ${p.name}`} title="Remove" onClick={() => edits.removeProject(c, p.id)}><Icon name="x" size={12} /></button>
                  </span>
                ))}
                {adding === spot ? (
                  <span className="setup-project"><EditText value="" label={`New project for ${c.name}`} autoFocus onSave={(x) => { setAdding(null); return edits.addProject(c, x); }} onLeave={() => setAdding(null)} /></span>
                ) : (
                  <button type="button" className="icon-btn" aria-label={`Add a project to ${c.name}`} title="Add a project" onClick={() => setAdding(spot)}><Icon name="plus" /></button>
                )}
              </div>
            </Field>
            <Field label="Billable"><Toggle checked={c.billable} disabled={c.here} label={`${c.name} is billable`} onChange={(on) => edits.change(c, { billable: on })} /></Field>
            <Field label="Private" detail={PRIVATE}><Toggle checked={c.private} disabled={c.here} label={`${c.name} is private`} onChange={(on) => edits.change(c, { private: on })} /></Field>
            <button type="button" className="sheet-remove" aria-label={`Remove ${name}`} onClick={() => edits.remove(c)}>Remove</button>
          </div>
        </ClientDetails>
        {choices && (
          <div className="setup-choices">
            {teams.map((t) => <button key={t.id} type="button" aria-label={`${t.name}, for ${c.name}`} onClick={() => edits.change(c, { teamIds: [...new Set([...c.teamIds, t.id])] })}>{t.name}</button>)}
          </div>
        )}
        {problem && <p className="sheet-problem" role="alert">{problem}</p>}
      </div>
    );
  };

  return (
    <SetupStep title={title} line={line} go={go} onBack={onBack} tools={clients.length > 0 && <SheetSearch label="Search clients" value={q} onChange={setQ} />}>
      {wrong.length > 0 && (
        <section>
          <SheetHead>Needs a look</SheetHead>
          <div className="setup-sheet">{wrong.map((c) => row(c, c.teamIds[0] ?? ""))}</div>
        </section>
      )}
      {teamless.length > 0 && teams.length > 0 && (
        <section>
          <SheetHead>Which team?</SheetHead>
          <div className="setup-sheet">{teamless.map((c) => row(c, "", true))}</div>
        </section>
      )}
      {(!needle || shown.length > 0) && (
        <section>
          <SheetHead addLabel="Add more clients" onAdd={onAddMore}>Clients</SheetHead>
          <div className="setup-sheet">
            {teams.length ? teams.map((t) => {
              const inTeam = right.filter((c) => c.teamIds.includes(t.id));
              if (needle && !inTeam.length) return null;
              return (
                <TeamFold
                  key={t.id}
                  name={t.name}
                  count={inTeam.length}
                  open={!!needle || teams.length === 1}
                  over={over === t.id}
                  onDragOver={(e) => { if (dragged) { e.preventDefault(); setOver(t.id); } }}
                  onDrop={(e) => { e.preventDefault(); drop(t.id); }}
                >
                  {inTeam.map((c) => row(c, t.id))}
                </TeamFold>
              );
            }) : right.map((c) => row(c, ""))}
            {own.map((name) => (
              <div key={name} className="setup-row setup-own"><Icon name="clock" size={20} /><b>{name}</b> not billable</div>
            ))}
          </div>
        </section>
      )}
      {needle && !shown.length && ready === clients.length && (
        <div className="empty">
          <p className="lede">Nothing matches “{q}”.</p>
          <button type="button" className="btn secondary small" onClick={() => setQ("")}>Clear search</button>
        </div>
      )}
      {note && <p className="setup-note">{note}</p>}
      {bare > 0 && <p className="setup-note">{bare === 1 ? "1 client has no project, so it gets one called Client work." : `${bare} clients have no project, so each gets one called Client work.`}</p>}
    </SetupStep>
  );
}
