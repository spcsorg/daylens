"use client";

import { Fragment, useState } from "react";
import type { Setup, SetupPerson } from "@/lib/data/setup";
import type { Problem } from "@/lib/domain/lists";
import { ROLES } from "@/lib/domain/roles";
import { initials } from "@/lib/format";
import { Icon } from "../../ui/Icon";
import { Pick, type Option } from "../../ui/Pick";
import { EditText } from "../EditText";
import { SetupStep, type Go } from "../SetupFrame";

const FIXED = { owner: "Owner", custom: "Set in Settings" };

const fixed = (p: SetupPerson) => p.role === "owner" || p.role === "custom";
const ordinary = (p: SetupPerson) => p.role === "staff" || p.role === "approver";

/** Whoever approves someone's weeks when no approver is named: the directors of their team, or the owner. */
export function defaultApprover(person: Pick<SetupPerson, "id" | "teamId">, people: SetupPerson[], owner: string) {
  const leads = people.filter((p) => p.id !== person.id && person.teamId && p.leads.includes(person.teamId));
  return leads.map((p) => p.name).join(", ") || owner;
}

/** Everyone in the list, under their team, on the sky. */
export function Crews({ teams, people }: { teams: Setup["teams"]; people: SetupPerson[] }) {
  return (
    <div className="setup-crews">
      {teams.map((t, i) => {
        const crew = people.filter((p) => p.teamId === t.id);
        return (
          <section key={t.id}>
            <div><span className="tone-dot" data-tone={String((i % 4) + 1)} /><b>{t.name}</b><span>{crew.length}</span></div>
            <div className="setup-crew">
              {crew.slice(0, 13).map((p) => <span key={p.id} className="avatar">{initials(p.name)}</span>)}
              {crew.length > 13 && <span className="avatar more">+{crew.length - 13}</span>}
            </div>
          </section>
        );
      })}
    </div>
  );
}

export type PeopleEdits = {
  team: (p: SetupPerson, teamId: string | null) => unknown;
  role: (p: SetupPerson, role: SetupPerson["role"]) => unknown;
  approver: (p: SetupPerson, approverId: string | null) => unknown;
  /** Only for people who aren't added yet. */
  words?: (p: SetupPerson, words: { name?: string; email?: string }) => Promise<boolean>;
  remove?: (ids: string[]) => void;
};

/** The list to check, for people the firm has and for ones about to be added. Rows with a problem come first. */
export function PeopleList({ data, people, others = [], title, line, note, errors = {}, problems = {}, edits, go, onAddMore, onBack }: {
  data: Setup; people: SetupPerson[]; others?: SetupPerson[]; title: string; line?: string; note?: string;
  errors?: Record<string, string>; problems?: Record<string, Problem>; edits: PeopleEdits; go?: Go; onAddMore: () => void; onBack?: () => void;
}) {
  const { teams, you } = data;
  const everyone = [...others, ...people];
  const problemOf = (p: SetupPerson) => errors[p.id] || problems[p.id]?.text;
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);

  const needle = q.trim().toLowerCase();
  const found = people.filter((p) => !needle || problemOf(p) || [p.name, p.email].some((x) => x.toLowerCase().includes(needle)));
  const shown = [...found.filter(problemOf), ...found.filter((p) => !problemOf(p))];
  const pickable = shown.filter((p) => !fixed(p));
  const chosen = people.filter((p) => picked.includes(p.id));
  const approvers = everyone.filter((p) => p.role === "approver");
  const teamOptions: Option[] = [...teams.map((t) => ({ value: t.id, label: t.name })), { value: "", label: "No team" }];
  const weeksOptions = (p: SetupPerson): Option[] => [
    { value: "", label: defaultApprover(p, everyone, you) },
    ...approvers.filter((a) => a.id !== p.id).map((a) => ({ value: a.id, label: a.name })),
  ];

  const setRole = (p: SetupPerson, role: string) => edits.role(p, role as SetupPerson["role"]);
  // One at a time, so a refusal lands on the person it's about.
  const each = async (set: (p: SetupPerson) => unknown) => {
    for (const p of chosen) await set(p);
  };
  const toggle = (id: string) => setPicked((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  const all = pickable.length > 0 && pickable.every((p) => picked.includes(p.id));

  return (
    <SetupStep
      title={title}
      line={line}
      go={go}
      onBack={onBack}
      tools={
        <>
          <label className="search">
            <Icon name="search" />
            <input className="field small" placeholder="Search people" aria-label="Search people" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          {note && <span className="setup-note">{note}</span>}
          <button type="button" className="btn quiet small" onClick={onAddMore}>Add more</button>
        </>
      }
      card={<Crews teams={teams} people={people} />}
    >
      {shown.length > 0 && (
        <table className="table setup-table setup-people">
          <thead>
            <tr>
              <th>
                <button type="button" className="check" role="checkbox" aria-checked={all} aria-label="Pick everyone" onClick={() => setPicked(all ? [] : pickable.map((p) => p.id))}>{all && <Icon name="check" size={12} />}</button>
              </th>
              <th>Person</th>
              <th>Team</th>
              <th>Role</th>
              <th>Weeks go to</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((p) => {
              const on = picked.includes(p.id);
              return (
                <Fragment key={p.id}>
                  <tr aria-selected={on} data-problem={!!problemOf(p)}>
                    <td>{!fixed(p) && <button type="button" className="check" role="checkbox" aria-checked={on} aria-label={`Pick ${p.name || p.email || "this line"}`} onClick={() => toggle(p.id)}>{on && <Icon name="check" size={12} />}</button>}</td>
                    <td><div className="who"><span className="avatar" aria-hidden="true">{initials(p.name)}</span><div>
                      {edits.words ? (
                        <>
                          <EditText value={p.name} label={`Name for ${p.email || "this line"}`} placeholder="Name" className="name" invalid={problems[p.id]?.field === "name"} onSave={(name) => edits.words!(p, { name })} />
                          <EditText value={p.email} label={`Work email for ${p.name || "this line"}`} placeholder="Work email" invalid={problems[p.id]?.field === "email"} onSave={(email) => edits.words!(p, { email })} />
                        </>
                      ) : <><b>{p.name}</b><small>{p.email}</small></>}
                    </div></div></td>
                    <td><Pick label={`Team for ${p.name}`} value={p.teamId ?? ""} options={teamOptions} onPick={(id) => edits.team(p, id || null)} /></td>
                    <td>{fixed(p) ? FIXED[p.role as keyof typeof FIXED] : <Pick label={`Role for ${p.name}`} value={p.role} options={ROLES} onPick={(role) => setRole(p, role)} />}</td>
                    <td>{ordinary(p) ? <Pick label={`${p.name}’s weeks go to`} value={approvers.some((a) => a.id === p.approverId) ? p.approverId! : ""} options={weeksOptions(p)} onPick={(id) => edits.approver(p, id || null)} /> : you}</td>
                  </tr>
                  {problemOf(p) && <tr className="setup-problem"><td colSpan={5} role="alert">{problemOf(p)}</td></tr>}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
      {needle && !shown.length && (
        <div className="empty">
          <p className="lede">Nobody matches “{q}”.</p>
          <button type="button" className="btn secondary small" onClick={() => setQ("")}>Clear search</button>
        </div>
      )}
      {chosen.length > 0 && (
        <div className="setup-picked" role="toolbar" aria-label="Change everyone picked">
          <b>{chosen.length} picked</b>
          <Pick quiet label="Team" options={teamOptions} onPick={(id) => each((p) => edits.team(p, id || null))} />
          <Pick quiet label="Role" options={ROLES} onPick={(role) => each((p) => setRole(p, role))} />
          {chosen.every(ordinary) && <Pick quiet label="Weeks go to" options={[{ value: "", label: "Whoever leads their team" }, ...approvers.filter((a) => !picked.includes(a.id)).map((a) => ({ value: a.id, label: a.name }))]} onPick={(id) => each((p) => edits.approver(p, id || null))} />}
          {edits.remove && <button type="button" className="btn quiet small" onClick={() => { edits.remove!(picked); setPicked([]); }}>Remove</button>}
          <button type="button" className="icon-btn" aria-label="Pick nobody" onClick={() => setPicked([])}><Icon name="x" /></button>
        </div>
      )}
    </SetupStep>
  );
}
