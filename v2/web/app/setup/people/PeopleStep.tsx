"use client";

import { Fragment, useState } from "react";
import type { Setup, SetupPerson } from "@/lib/data/setup";
import { initials } from "@/lib/format";
import { Icon } from "../../ui/Icon";
import { personApprover, personRole, personTeam } from "../actions";
import { Pick, type Option } from "../Pick";
import { SetupStep } from "../SetupFrame";
import { useRows } from "../useRows";

const ROLES: Option[] = [
  { value: "staff", label: "Staff", detail: "Records time and sends a week" },
  { value: "approver", label: "Approver", detail: "Also approves the weeks of people you choose" },
  { value: "director", label: "Director", detail: "Also sees their team’s hours and approves their weeks" },
  { value: "admin", label: "Admin", detail: "Sees the whole firm, and adds people and clients" },
];
const FIXED = { owner: "Owner", custom: "Set in Settings" };

const fixed = (p: SetupPerson) => p.role === "owner" || p.role === "custom";
const ordinary = (p: SetupPerson) => p.role === "staff" || p.role === "approver";

/** Whoever approves someone's weeks when no approver is named: the directors of their team, or the owner. */
export function defaultApprover(person: Pick<SetupPerson, "id" | "teamId">, people: SetupPerson[], owner: string) {
  const leads = people.filter((p) => p.id !== person.id && person.teamId && p.leads.includes(person.teamId));
  return leads.map((p) => p.name).join(", ") || owner;
}

export function PeopleStep({ data }: { data: Setup }) {
  const { teams, you } = data;
  const { rows: people, errors, save } = useRows(data.people);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);

  const needle = q.trim().toLowerCase();
  const shown = people.filter((p) => !needle || [p.name, p.email].some((x) => x.toLowerCase().includes(needle)));
  const pickable = shown.filter((p) => !fixed(p));
  const chosen = people.filter((p) => picked.includes(p.id));
  const approvers = people.filter((p) => p.role === "approver");
  const teamOptions: Option[] = [...teams.map((t) => ({ value: t.id, label: t.name })), { value: "", label: "No team" }];
  const weeksOptions = (p: SetupPerson): Option[] => [
    { value: "", label: defaultApprover(p, people, you) },
    ...approvers.filter((a) => a.id !== p.id).map((a) => ({ value: a.id, label: a.name })),
  ];

  const setTeam = (p: SetupPerson, teamId: string | null) => save(p, { teamId }, () => personTeam(p.id, teamId));
  const setRole = (p: SetupPerson, value: string) => {
    const role = value as SetupPerson["role"];
    return save(p, { role, leads: role === "director" && p.teamId ? [p.teamId] : [] }, () => personRole(p.id, value, p.teamId));
  };
  const setApprover = (p: SetupPerson, approverId: string | null) => save(p, { approverId }, () => personApprover(p.id, approverId));
  // One at a time, so a refusal lands on the person it's about.
  const each = async (set: (p: SetupPerson) => Promise<unknown>) => {
    for (const p of chosen) await set(p);
  };
  const toggle = (id: string) => setPicked((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  const all = pickable.length > 0 && pickable.every((p) => picked.includes(p.id));

  return (
    <SetupStep
      title={people.length ? `Your ${people.length === 1 ? "one person is" : `${people.length} people are`} here` : "No people yet"}
      line={people.length ? "Check their teams and roles. Nobody hears from Daylens yet." : "You can add them later, on the People page."}
      tools={people.length > 0 && (
        <label className="search">
          <Icon name="search" />
          <input className="field small" placeholder="Search people" aria-label="Search people" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      )}
      card={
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
      }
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
                  <tr aria-selected={on} data-problem={!!errors[p.id]}>
                    <td>{!fixed(p) && <button type="button" className="check" role="checkbox" aria-checked={on} aria-label={`Pick ${p.name}`} onClick={() => toggle(p.id)}>{on && <Icon name="check" size={12} />}</button>}</td>
                    <td><div className="who"><span className="avatar" aria-hidden="true">{initials(p.name)}</span><div><b>{p.name}</b><small>{p.email}</small></div></div></td>
                    <td><Pick label={`Team for ${p.name}`} value={p.teamId ?? ""} options={teamOptions} onPick={(id) => setTeam(p, id || null)} /></td>
                    <td>{fixed(p) ? FIXED[p.role as keyof typeof FIXED] : <Pick label={`Role for ${p.name}`} value={p.role} options={ROLES} onPick={(role) => setRole(p, role)} />}</td>
                    <td>{ordinary(p) ? <Pick label={`${p.name}’s weeks go to`} value={approvers.some((a) => a.id === p.approverId) ? p.approverId! : ""} options={weeksOptions(p)} onPick={(id) => setApprover(p, id || null)} /> : you}</td>
                  </tr>
                  {errors[p.id] && <tr className="setup-problem"><td colSpan={5} role="alert">{errors[p.id]}</td></tr>}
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
          <Pick quiet label="Team" options={teamOptions} onPick={(id) => each((p) => setTeam(p, id || null))} />
          <Pick quiet label="Role" options={ROLES} onPick={(role) => each((p) => setRole(p, role))} />
          {chosen.every(ordinary) && <Pick quiet label="Weeks go to" options={[{ value: "", label: "Whoever leads their team" }, ...approvers.filter((a) => !picked.includes(a.id)).map((a) => ({ value: a.id, label: a.name }))]} onPick={(id) => each((p) => setApprover(p, id || null))} />}
          <button type="button" className="icon-btn" aria-label="Pick nobody" onClick={() => setPicked([])}><Icon name="x" /></button>
        </div>
      )}
    </SetupStep>
  );
}
