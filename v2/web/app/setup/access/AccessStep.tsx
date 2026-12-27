"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { LevelEdits, Setup } from "@/lib/data/setup";
import type { AccessLevel } from "@/lib/domain/model";
import { ROLE_NAMES } from "@/lib/domain/roles";
import { Avatar } from "../../ui/Avatar";
import { ToastView, useToast } from "../../ui/controls";
import { Icon, type IconName } from "../../ui/Icon";
import { Pick } from "../../ui/Pick";
import { finish, whoSees } from "../actions";
import { Back, Narrow } from "../SetupFrame";
import { Fold } from "../Sheet";
import { TeamIcon } from "../TeamIcon";
import { forget, useKept } from "../useKept";

type Seer = Setup["seers"][number];
type Level = AccessLevel | null;
const LEVELS: { value: Level; label: string; icon: IconName; detail: string }[] = [
  { value: null, label: "No access", icon: "lock", detail: "Nothing about this team" },
  { value: "statistics", label: "Totals", icon: "chart", detail: "Finished weeks, with no names, days or apps" },
  { value: "everything", label: "Full access", icon: "people", detail: "Hours, days and apps, as they work" },
];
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
    router.push("/setup/ready");
  });

  const level = (key: string, name: string, now: Level, least: Level, set: (level: Level) => void) => {
    const options = LEVELS.filter((l) => rank(l.value) >= rank(least));
    return (
      <div key={key} className="setup-row access-level">
        {key === "firm" ? <Icon name="grid" size={20} /> : <TeamIcon name={name} />}
        <b>{name}</b>
        <Icon name={LEVELS[rank(now)]!.icon} />
        <Pick label={name} value={now ?? ""} disabled={busy || options.length === 1} options={options.map((l) => ({ ...l, value: l.value ?? "" }))} onPick={(x) => set((x || null) as Level)} />
      </div>
    );
  };
  const problemOf = (x: Seer) => (blind(x) ? "Pick at least one team." : errors[x.id]);

  return (
    <>
      <Narrow step="access">
        <div className="wl-content setup-sees">
          <div className="wl-heading">
            <h1>Who sees whom</h1>
            <p>{seers.length ? "Choose what each director can see." : "You see everyone."}</p>
          </div>
          {seer && (
            <section>
              <div className="access-person">
                <Avatar key={seer.id} id={seer.id} name={seer.name} className="lg" />
                <div>
                  {seers.length > 1
                    ? <Pick label="Director" value={seer.id} disabled={busy} options={seers.map((x) => ({ value: x.id, label: x.name, detail: problemOf(x) || ROLE_NAMES[x.role] }))} onPick={setShown} />
                    : <b>{seer.name}</b>}
                  <small>{ROLE_NAMES[seer.role]}</small>
                </div>
              </div>
              <div className="setup-sheet">
                {data.teams.map((t) => level(t.id, t.name, levelIn(seer, t.id), seer.firm, (l) => pick(seer.id, t.id, l)))}
                {level("firm", "Whole firm", seer.firm, null, (l) => pick(seer.id, null, l))}
              </div>
            </section>
          )}
          {seers.filter(problemOf).map((x) => (
            <p key={x.id} className="access-problem" role="alert">{x.id === seer?.id ? problemOf(x) : <button type="button" onClick={() => setShown(x.id)}>{x.name}: {problemOf(x)}</button>}</p>
          ))}
          <div className="setup-sheet">
            {seer && (
              <Fold icon="people" title={`What ${first(seer.name)} sees`}>
                <div className="access-more">
                  {data.teams.map((t) => {
                    const l = levelIn(seer, t.id);
                    return l && <p key={t.id}><b>{t.name}{l === "everything" && `, ${count(data.seen.filter((x) => x.teamIds.includes(t.id)).length)}`}</b>{LEVELS[rank(l)]!.detail}</p>;
                  })}
                  {blind(seer) && <p>Nothing yet.</p>}
                </div>
              </Fold>
            )}
            {person && (
              <Fold icon="search" title="Who can see someone">
                <div className="access-more">
                  <Pick label="Who can see" value={person.id} options={data.seen.map((x) => ({ value: x.id, label: x.name }))} onPick={setAsked} />
                  <p aria-live="polite">{whoCanSee(person, seers, data.seen)}</p>
                </div>
              </Fold>
            )}
            {approvers.length > 0 && (
              <Fold icon="approvals" title={approvers.length === 1 ? "Approver" : "Approvers"} value={String(approvers.length)}>
                <div className="access-more">
                  {approvers.map((p) => <p key={p.id}>{p.weeks ? `${p.name} sees the weeks of ${count(p.weeks)}, once they’re sent.` : `Nobody’s weeks go to ${p.name} yet.`}</p>)}
                </div>
              </Fold>
            )}
          </div>
          <div className="wl-actions">
            <Back disabled={busy} onClick={() => router.push("/setup/people")} />
            <button type="button" className="btn primary wl-continue" aria-busy={busy} disabled={busy || seers.some(blind)} onClick={save}>Finish</button>
          </div>
        </div>
      </Narrow>
      <ToastView toast={toast} />
    </>
  );
}
