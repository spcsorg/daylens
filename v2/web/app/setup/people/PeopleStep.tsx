"use client";

import { useState } from "react";
import type { Setup } from "@/lib/data/setup";
import { type DraftPerson, leadsFor, peopleFrom, peopleProblems, type Sheet } from "@/lib/domain/lists";
import { newPeople, personApprover, personRole, personTeam } from "../actions";
import { AddList, typedLists, UNREAD } from "../AddList";
import { SetupStep } from "../SetupFrame";
import { forget, useKept } from "../useKept";
import { useRows } from "../useRows";
import { PeopleList, type PeopleEdits } from "./PeopleList";

const BOX = [{ id: "", label: "People" }];
const ALL_HERE = "Everyone on that list is already here.";
/** Each person needs a sign-in, so they go a few at a time. */
const AT_ONCE = 5;

/** Nobody listed yet: the ways to add them. Then the list to check, and after that the firm's people, saved as they're edited. */
export function PeopleStep({ data }: { data: Setup }) {
  const key = `${data.firm} ${data.you} people`;
  const [drafts, setDrafts] = useKept<DraftPerson[]>(key, [], (rows) => rows.length > 0);
  const [adding, setAdding] = useState(false);
  const [here, setHere] = useState(0);
  const has = data.people.length > 0;
  const addMore = () => setAdding(true);

  if (adding || (!drafts.length && !has)) {
    return (
      <AddPeople
        data={data}
        drafts={drafts}
        onBack={adding && (drafts.length > 0 || has) ? () => setAdding(false) : undefined}
        onRead={(rows, already) => {
          setDrafts(rows);
          setHere(already);
          setAdding(false);
        }}
      />
    );
  }
  if (drafts.length) return <CheckPeople data={data} drafts={drafts} here={here} onEdit={setDrafts} onAddMore={addMore} onAdded={() => forget(key)} />;
  return <SavedPeople data={data} onAddMore={addMore} />;
}

function AddPeople({ data, drafts, onBack, onRead }: { data: Setup; drafts: DraftPerson[]; onBack?: () => void; onRead: (rows: DraftPerson[], here: number) => void }) {
  const key = `${data.firm} ${data.you} typed people`;
  const [texts, setTexts] = useKept<Record<string, string>>(key, {}, (text) => !!text[""]?.trim());
  const typed = peopleFrom(typedLists(BOX, texts), data, drafts);

  const read = ({ rows, found, here }: typeof typed) => {
    if (!found) return UNREAD;
    if (!rows.length) return ALL_HERE;
    forget(key);
    onRead(rows, here);
    return "";
  };
  const readSheets = (sheets: Sheet[]) => {
    const next = peopleFrom(sheets, data, typed.rows);
    return read({ ...next, here: typed.here + next.here });
  };

  return (
    <SetupStep
      title="Add your people"
      line="Paste names and work emails. Nobody hears from Daylens yet."
      skip={!onBack}
      onBack={onBack}
      go={{ disabled: !typed.found, save: () => read(typed) || false }}
    >
      <AddList
        boxes={[{ ...BOX[0]!, example: `Clara Nshuti, clara@${data.domains[0] ?? "calderwood.example"}${data.teams[0] ? `, ${data.teams[0].name}` : ""}` }]}
        texts={texts}
        teams={data.teams}
        onType={(id, text) => setTexts({ [id]: text })}
        onFile={readSheets}
      />
    </SetupStep>
  );
}

/** Nobody here is added until Continue. */
function CheckPeople({ data, drafts, here, onEdit, onAddMore, onAdded }: { data: Setup; drafts: DraftPerson[]; here: number; onEdit: (edit: (rows: DraftPerson[]) => DraftPerson[]) => void; onAddMore: () => void; onAdded: () => void }) {
  // The firm as it was when the list was opened, so rows don't turn into "already here" while they're being added.
  const [firm] = useState(data);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState("");
  const problems = peopleProblems(drafts, firm);
  const ready = drafts.filter((p) => !problems[p.id]);
  const wrong = drafts.length - ready.length;
  const teams = new Set(drafts.map((p) => p.teamId).filter(Boolean)).size;

  const edit = (id: string, change: (p: DraftPerson) => Partial<DraftPerson>) => {
    setErrors((now) => ({ ...now, [id]: "" }));
    onEdit((rows) => rows.map((p) => (p.id === id ? { ...p, ...change(p) } : p)));
  };
  const edits: PeopleEdits = {
    team: (p, teamId) => edit(p.id, (now) => ({ teamId, leads: leadsFor(now.role, teamId), unknownTeam: undefined })),
    role: (p, role) => edit(p.id, (now) => ({ role, leads: leadsFor(role, now.teamId) })),
    approver: (p, approverId) => edit(p.id, () => ({ approverId })),
    words: async (p, { name, email }) => {
      edit(p.id, () => (email === undefined ? { name } : { email: email.toLowerCase() }));
      return true;
    },
    remove: (ids) => onEdit((rows) => rows.filter((p) => !ids.includes(p.id))),
  };

  const save = async () => {
    const ids = { ...added };
    const refused: Record<string, string> = {};
    const left = ready.filter((p) => !ids[p.id]).sort((a, b) => Number(a.role === "staff") - Number(b.role === "staff"));
    for (let i = 0; i < left.length; i += AT_ONCE) {
      const some = left.slice(i, i + AT_ONCE).filter((p) => {
        const approver = p.approverId && refused[p.approverId] && drafts.find((x) => x.id === p.approverId);
        if (approver) refused[p.id] = `Their weeks go to ${approver.name}, who wasn’t added.`;
        return !approver;
      });
      if (left.length > AT_ONCE) setProgress(`Adding ${Math.min(i + AT_ONCE, left.length)} of ${left.length}`);
      const answers = await newPeople(some.map(({ name, email, role, teamId }) => ({ name, email, role, teamId }))).catch(() => []);
      some.forEach((p, n) => {
        const r = answers[n] ?? { ok: false as const, message: "We couldn’t save that. Check your connection and try again." };
        if (r.ok) ids[p.id] = r.id!;
        else refused[p.id] = r.message;
      });
    }
    // Approvers are often on the same list, so who weeks go to waits until everyone is in.
    const unsent: Record<string, string> = {};
    for (const p of ready.filter((x) => x.approverId && ids[x.id])) {
      const r = await personApprover(ids[p.id]!, ids[p.approverId!] ?? p.approverId).catch(() => ({ ok: false as const }));
      if (!r.ok) unsent[p.id] = `${p.name} is added, but not who their weeks go to. Continue tries again.`;
    }
    setProgress("");
    setAdded(ids);
    setErrors({ ...refused, ...unsent });
    const missing = Object.keys(refused).length;
    if (missing || Object.keys(unsent).length) {
      onEdit((rows) => rows.filter((p) => !ids[p.id] || unsent[p.id]));
      return missing ? `${missing === 1 ? "1 person wasn’t" : `${missing} people weren’t`} added. Everyone else was.` : "We couldn’t save who some weeks go to. Try again.";
    }
    if (wrong) {
      onEdit((rows) => rows.filter((p) => !ids[p.id]).map((p) =>
        p.approverId && ids[p.approverId] ? { ...p, approverId: ids[p.approverId]! } : p));
    } else onAdded();
    return true;
  };

  return (
    <PeopleList
      data={data}
      people={drafts}
      others={firm.people}
      title={wrong ? `${ready.length === 1 ? "1 person is" : `${ready.length} people are`} ready, ${wrong} ${wrong === 1 ? "needs" : "need"} a look` : [drafts.length === 1 ? "1 person" : `${drafts.length} people`, ...(teams ? [teams === 1 ? "1 team" : `${teams} teams`] : [])].join(", ")}
      line={wrong ? undefined : "Check the list, then continue."}
      note={here ? (here === 1 ? "1 is already here." : `${here} are already here.`) : ""}
      errors={errors}
      problems={problems}
      edits={edits}
      onAddMore={onAddMore}
      go={{ label: progress || (wrong ? `Continue with ${ready.length}` : undefined), disabled: !ready.length, save }}
    />
  );
}

function SavedPeople({ data, onAddMore }: { data: Setup; onAddMore: () => void }) {
  const { rows: people, errors, save } = useRows(data.people);
  return (
    <PeopleList
      data={data}
      people={people}
      title={`Your ${people.length === 1 ? "one person is" : `${people.length} people are`} here`}
      line="Check their teams and roles. Nobody hears from Daylens yet."
      errors={errors}
      edits={{
        team: (p, teamId) => save(p, { teamId }, () => personTeam(p.id, teamId)),
        role: (p, role) => save(p, { role, leads: leadsFor(role, p.teamId) }, () => personRole(p.id, role, p.teamId)),
        approver: (p, approverId) => save(p, { approverId }, () => personApprover(p.id, approverId)),
      }}
      onAddMore={onAddMore}
    />
  );
}
