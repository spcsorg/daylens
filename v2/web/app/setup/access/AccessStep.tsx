"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { LevelEdits, Setup } from "@/lib/data/setup";
import type { AccessLevel } from "@/lib/domain/model";
import { ROLE_NAMES } from "@/lib/domain/roles";
import { initials } from "@/lib/format";
import { ToastView, useToast } from "../../ui/controls";
import { finish, whoSees } from "../actions";
import { Narrow } from "../SetupFrame";
import { forget, useKept } from "../useKept";

type Seer = Setup["seers"][number];
type Level = AccessLevel | null;
const LEVELS: { value: Level; label: string }[] = [{ value: null, label: "Nothing" }, { value: "statistics", label: "Statistics" }, { value: "everything", label: "Everything" }];
const STATISTICS = "Total hours, billable share, hours by client and how many weeks are in, for finished weeks. No names, days or apps.";
const rank = (level: Level) => LEVELS.findIndex((x) => x.value === level);
const first = (name: string) => name.split(" ")[0]!;
const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const count = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

const edited = (x: Seer, e?: LevelEdits): Seer => {
  if (!e) return x;
  const teams = Object.entries({ ...x.teams, ...e.teams }).filter((y): y is [string, AccessLevel] => !!y[1]);
  return { ...x, firm: e.firm === undefined ? x.firm : e.firm, teams: Object.fromEntries(teams) };
};
/** A team adds something only when it's more than the whole firm already gives. */
const levelIn = (x: Seer, teamId: string): Level => {
  const own = x.teams[teamId] ?? null;
  return rank(own) > rank(x.firm) ? own : x.firm;
};

/** Who sees someone's hours as they work, and who once the week is sent. First names only, never he or she. */
export function whoCanSee(person: Setup["seen"][number], seers: Seer[], everyone: Setup["seen"]) {
  const name = first(person.name);
  const live = [
    ...everyone.filter((x) => x.owner && x.id !== person.id),
    ...seers.filter((x) => x.id !== person.id && (x.firm === "everything" || person.teamIds.some((id) => x.teams[id] === "everything"))),
  ].map((x) => first(x.name));
  const later = everyone.find((x) => x.id === person.approverId);
  return `${list(["You", ...live])}, as ${name} works.${later ? ` ${first(later.name)}, once ${name} sends the week.` : ""}`;
}

export function AccessStep({ data }: { data: Setup }) {
  const router = useRouter();
  const [edits, setEdits] = useKept<Record<string, LevelEdits>>("access", {});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const seers = data.seers.map((x) => edited(x, edits[x.id]));
  const [shown, setShown] = useState(seers[0]?.id);
  const [asked, setAsked] = useState((data.seen.find((x) => x.approverId) ?? data.seen.find((x) => !data.seers.some((y) => y.id === x.id)) ?? data.seen[0])?.id);
  const [busy, start] = useTransition();
  const [toast, notify] = useToast();
  const blind = (x: Seer) => !x.firm && !Object.keys(x.teams).length;
  const person = data.seen.find((x) => x.id === asked);
  const seer = seers.find((x) => x.id === shown);
  const approvers = data.people.filter((p) => p.role === "approver").map((p) => ({ ...p, weeks: data.seen.filter((x) => x.approverId === p.id).length }));

  const pick = (id: string, teamId: string | null, level: Level) => {
    setShown(id);
    setErrors((now) => ({ ...now, [id]: "" }));
    setEdits((now) => {
      const mine = now[id] ?? { teams: {} };
      return { ...now, [id]: teamId ? { ...mine, teams: { ...mine.teams, [teamId]: level } } : { ...mine, firm: level } };
    });
  };
  const save = () => start(async () => {
    const changed = Object.entries(edits).filter(([id]) => data.seers.some((x) => x.id === id)).map(([id, e]) => ({ id, ...e }));
    const lost = { ok: false as const, message: "We couldn’t save that. Check your connection and try again." };
    const answers = changed.length ? await whoSees(changed).catch(() => changed.map(() => lost)) : [];
    const refused = Object.fromEntries(changed.flatMap(({ id }, i) => {
      const r = answers[i] ?? lost;
      return r.ok ? [] : [[id, r.message]];
    }));
    setErrors(refused);
    setEdits((now) => Object.fromEntries(Object.entries(now).filter(([id]) => refused[id])));
    if (Object.keys(refused).length) return;
    const r = await finish("access").catch(() => lost);
    if (!r.ok) return notify({ text: r.message, error: true });
    forget("access");
    router.push("/setup/share");
  });

  return (
    <>
      <Narrow step="access">
        <div className="wl-content setup-sees">
          <div className="wl-heading">
            <h1>Who sees whom</h1>
            <p>You see everyone.{seers.length > 0 && " Directors see the teams you pick."}</p>
          </div>
          {seers.map((x) => {
            const problem = blind(x) ? "Pick at least one team." : errors[x.id];
            return (
              <section key={x.id} className="setup-seer" data-problem={!!problem} onPointerEnter={() => setShown(x.id)} onFocus={() => setShown(x.id)}>
                <header><span className="avatar" aria-hidden="true">{initials(x.name)}</span>{x.name}<span>{ROLE_NAMES[x.role]}</span></header>
                {[...data.teams, { id: null, name: "Whole firm" }].map((team) => {
                  const now = team.id ? levelIn(x, team.id) : x.firm;
                  return (
                    <fieldset key={team.id ?? "firm"}>
                      <legend>{team.name}</legend>
                      <div className="setup-levels">
                        {LEVELS.map((l) => (
                          <label key={l.label}>
                            <input
                              type="radio"
                              name={`${x.id}-${team.id}`}
                              checked={now === l.value}
                              disabled={busy || (!!team.id && rank(l.value) < rank(x.firm))}
                              onChange={() => pick(x.id, team.id, l.value)}
                            />
                            {l.label}
                            {l.value === "statistics" && <small>{STATISTICS}</small>}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  );
                })}
                {problem && <span className="field-error" role="alert">{problem}</span>}
              </section>
            );
          })}
          {approvers.length > 0 && (
            <div className="setup-quiet">
              {approvers.map((p) => <p key={p.id}>{p.weeks ? `${p.name} sees the weeks of ${count(p.weeks)}, once they’re sent.` : `Nobody’s weeks go to ${p.name} yet.`}</p>)}
            </div>
          )}
          {person && (
            <div className="setup-asks">
              <label>Who can see<select className="field" value={asked} onChange={(e) => setAsked(e.target.value)}>{data.seen.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
              <p aria-live="polite">{whoCanSee(person, seers, data.seen)}</p>
            </div>
          )}
          <div className="wl-actions">
            <button type="button" className="btn quiet" disabled={busy} onClick={() => router.push("/setup/people")}>Back</button>
            <button type="button" className="btn primary wl-continue" aria-busy={busy} disabled={busy || seers.some(blind)} onClick={save}>Continue</button>
          </div>
        </div>
      </Narrow>
      {seer && (
        <aside className="setup-card setup-sees-card" aria-hidden="true">
          <h2>What {first(seer.name)} sees</h2>
          {data.teams.map((team, i) => {
            const level = levelIn(seer, team.id);
            return level && (
              <section key={team.id}>
                <span className="tone-dot" data-tone={(i % 4) + 1} />
                <b>{team.name}{level === "everything" && ` · ${count(data.seen.filter((x) => x.teamIds.includes(team.id)).length)}`}</b>
                <p>{level === "everything" ? "Hours, days and apps, as they work" : "Totals for finished weeks"}</p>
              </section>
            );
          })}
        </aside>
      )}
      <ToastView toast={toast} />
    </>
  );
}
