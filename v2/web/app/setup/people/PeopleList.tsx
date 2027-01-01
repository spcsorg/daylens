"use client";

import { useState } from "react";
import type { Setup, SetupPerson } from "@/lib/data/setup";
import type { Problem } from "@/lib/domain/lists";
import { ROLES } from "@/lib/domain/roles";
import { Avatar } from "../../ui/Avatar";
import { Icon } from "../../ui/Icon";
import { Pick, type Option } from "../../ui/Pick";
import { EditText } from "../EditText";
import { SetupStep, type Go } from "../SetupFrame";
import { Field, SheetHead, SheetSearch, TeamFold } from "../Sheet";

const FIXED = { owner: "Owner", custom: "Set in Settings" };

const fixed = (p: SetupPerson) => p.role === "owner" || p.role === "custom";
const ordinary = (p: SetupPerson) => p.role === "staff" || p.role === "approver";

/** Whoever someone's weeks go to when no approver is named, as the People page says it (weeksGoTo). */
export function defaultApprover(person: Pick<SetupPerson, "id" | "teamId"> & { managerId?: string | null }, people: SetupPerson[]) {
  const others = people.filter((p) => p.id !== person.id);
  const leads = others.filter((p) => person.teamId && p.leads.includes(person.teamId));
  const manager = others.find((p) => p.id === person.managerId);
  if (manager && (manager.role === "owner" || manager.approvesAll || leads.includes(manager))) return manager.name;
  const whole = others.filter((p) => p.approvesAll).sort((a, b) => Number(b.teamId === person.teamId) - Number(a.teamId === person.teamId));
  return leads.map((p) => p.name).join(", ") || whole[0]?.name || "Nobody";
}

const roleName = (p: SetupPerson) => FIXED[p.role as keyof typeof FIXED] ?? ROLES.find((r) => r.value === p.role)?.label;

export type PeopleEdits = {
  team: (p: SetupPerson, teamId: string | null) => unknown;
  role: (p: SetupPerson, role: SetupPerson["role"]) => unknown;
  approver: (p: SetupPerson, approverId: string | null) => unknown;
  /** Only for people who aren't added yet. */
  words?: (p: SetupPerson, words: { name?: string; email?: string }) => Promise<boolean>;
  remove?: (ids: string[]) => void;
};

/** The list to check, for people the firm has and for ones about to be added: each team opens to its people, and a person opens to what they do. */
export function PeopleList({ data, people, others = [], title, line, note, errors = {}, problems = {}, edits, go, onAddMore, onBack }: {
  data: Setup; people: SetupPerson[]; others?: SetupPerson[]; title: string; line?: string; note?: string;
  errors?: Record<string, string>; problems?: Record<string, Problem>; edits: PeopleEdits; go?: Go; onAddMore: () => void; onBack?: () => void;
}) {
  const { teams } = data;
  const everyone = [...others, ...people];
  const problemOf = (p: SetupPerson) => errors[p.id] || problems[p.id]?.text;
  const [q, setQ] = useState("");
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);

  const needle = q.trim().toLowerCase();
  const found = people.filter((p) => !needle || problemOf(p) || [p.name, p.email].some((x) => x.toLowerCase().includes(needle)));
  const wrong = found.filter(problemOf);
  const right = found.filter((p) => !problemOf(p));
  const pickable = found.filter((p) => !fixed(p));
  const chosen = people.filter((p) => picked.includes(p.id));
  const approvers = everyone.filter((p) => p.role === "approver");
  const teamOptions: Option[] = [...teams.map((t) => ({ value: t.id, label: t.name })), { value: "", label: "No team" }];
  const weeksOptions = (p: SetupPerson): Option[] => [
    { value: "", label: defaultApprover(p, everyone) },
    ...approvers.filter((a) => a.id !== p.id).map((a) => ({ value: a.id, label: a.name })),
  ];

  const setRole = (p: SetupPerson, role: string) => edits.role(p, role as SetupPerson["role"]);
  // One at a time, so a refusal lands on the person it's about.
  const each = async (set: (p: SetupPerson) => unknown) => {
    for (const p of chosen) await set(p);
  };
  const toggle = (id: string) => setPicked((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  const all = pickable.length > 0 && pickable.every((p) => picked.includes(p.id));

  const done = () => { setPicked([]); setPicking(false); };

  const row = (p: SetupPerson) => {
    const name = p.name || p.email || "this line";
    const who = (
      <>
        <Avatar id={p.id} name={p.name} />
        <span className="sheet-name"><b>{p.name || "No name"}</b><small>{p.email}</small></span>
      </>
    );
    return (
      <div key={p.id} className="sheet-item" data-problem={!!problemOf(p)}>
        {picking ? (
          <button type="button" className="setup-row" role="checkbox" aria-checked={picked.includes(p.id)} aria-label={`Pick ${name}`} disabled={fixed(p)} onClick={() => toggle(p.id)}>
            {who}
            {p.you && <span className="sheet-value">You</span>}
            {!fixed(p) && <span className="check" data-on={picked.includes(p.id)}>{picked.includes(p.id) && <Icon name="check" size={12} />}</span>}
          </button>
        ) : p.you ? <div className="setup-row">{who}<span className="sheet-value">You</span></div> : (
          <details open={!!problemOf(p) || undefined}>
            <summary className="setup-row">
              {who}
              {p.role !== "staff" && <span className="sheet-value">{roleName(p)}</span>}
              <Icon name="chevron-down" />
            </summary>
            <div className="sheet-fields">
              {edits.words && (
                <>
                  <Field label="Name"><EditText value={p.name} label={`Name for ${p.email || "this line"}`} placeholder="Name" invalid={problems[p.id]?.field === "name"} onSave={(x) => edits.words!(p, { name: x })} /></Field>
                  <Field label="Work email"><EditText value={p.email} label={`Work email for ${p.name || "this line"}`} placeholder="Work email" invalid={problems[p.id]?.field === "email"} onSave={(email) => edits.words!(p, { email })} /></Field>
                </>
              )}
              <Field label="Team"><Pick label={`Team for ${p.name}`} value={p.teamId ?? ""} options={teamOptions} onPick={(id) => edits.team(p, id || null)} /></Field>
              <Field label="Role">{fixed(p) ? <span>{roleName(p)}</span> : <Pick label={`Role for ${p.name}`} value={p.role} options={ROLES} onPick={(role) => setRole(p, role)} />}</Field>
              <Field label="Weeks go to">{ordinary(p) ? <Pick label={`${p.name}’s weeks go to`} value={approvers.some((a) => a.id === p.approverId) ? p.approverId! : ""} options={weeksOptions(p)} onPick={(id) => edits.approver(p, id || null)} /> : <span>{p.role === "owner" ? "Nobody" : approvers.find((a) => a.id === p.approverId)?.name ?? defaultApprover(p, everyone)}</span>}</Field>
              {edits.remove && <button type="button" className="sheet-remove" aria-label={`Remove ${name}`} onClick={() => edits.remove!([p.id])}>Remove</button>}
            </div>
          </details>
        )}
        {problemOf(p) && <p className="sheet-problem" role="alert">{problemOf(p)}</p>}
      </div>
    );
  };
  const groups = [
    { id: "", name: "No team", crew: right.filter((p) => !teams.some((t) => t.id === p.teamId)) },
    ...teams.map((t) => ({ ...t, crew: right.filter((p) => p.teamId === t.id) })),
  ].filter((g) => g.crew.length || (g.id && !needle));

  const bar = picking && chosen.length > 0 && (
    <div className="setup-picked" role="toolbar" aria-label="Change everyone picked">
      <b>{chosen.length}<span> picked</span></b>
      <Pick quiet label="Team" options={teamOptions} onPick={(id) => each((p) => edits.team(p, id || null))} />
      <Pick quiet label="Role" options={ROLES} onPick={(role) => each((p) => setRole(p, role))} />
      {chosen.every(ordinary) && <Pick quiet label="Weeks go to" options={[{ value: "", label: "Their manager or team lead" }, ...approvers.filter((a) => !picked.includes(a.id)).map((a) => ({ value: a.id, label: a.name }))]} onPick={(id) => each((p) => edits.approver(p, id || null))} />}
      {edits.remove && <button type="button" className="btn quiet small" onClick={() => { edits.remove!(picked); done(); }}>Remove</button>}
      <button type="button" className="icon-btn" aria-label="Stop picking" title="Stop picking" onClick={done}><Icon name="x" /></button>
    </div>
  );

  return (
    <SetupStep title={title} line={line} go={go} onBack={onBack} bar={bar} tools={<SheetSearch label="Search people" value={q} onChange={setQ} />}>
      {wrong.length > 0 && (
        <section>
          <SheetHead>Needs a look</SheetHead>
          <div className="setup-sheet">{wrong.map(row)}</div>
        </section>
      )}
      {(!needle || right.length > 0) && (
        <section>
          <SheetHead
            addLabel="Add more people"
            onAdd={onAddMore}
            tools={(picking || pickable.length > 1) && (
              <>
                {picking && <button type="button" className="sheet-all" aria-pressed={all} onClick={() => setPicked(all ? [] : pickable.map((p) => p.id))}>Everyone</button>}
                <button type="button" aria-label="Pick several" title="Pick several" aria-pressed={picking} onClick={() => (picking ? done() : setPicking(true))}><Icon name="approvals" size={20} /></button>
              </>
            )}
          >
            People
          </SheetHead>
          <div className="setup-sheet">
            {groups.map((g) => (
              <TeamFold key={g.id} name={g.name} count={g.crew.length} people={g.crew} open={!!needle || picking || !g.id || groups.length === 1}>{g.crew.map(row)}</TeamFold>
            ))}
          </div>
        </section>
      )}
      {needle && !found.length && (
        <div className="empty">
          <p className="lede">Nobody matches “{q}”.</p>
          <button type="button" className="btn secondary small" onClick={() => setQ("")}>Clear search</button>
        </div>
      )}
      {note && <p className="setup-note">{note}</p>}
    </SetupStep>
  );
}
