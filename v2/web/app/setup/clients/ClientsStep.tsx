"use client";

import { useState, type ComponentType, type ReactNode } from "react";
import type { Setup } from "@/lib/data/setup";
import { clientProblems, clientsFrom, codesTaken, madeCode, same, type DraftClient, type FirmClients, type Sheet } from "@/lib/domain/lists";
import { archiveClient, archiveProject, saveClient, saveProject } from "../../(admin)/clients/actions";
import { billable, newClients, newProject } from "../actions";
import { AddList, typedLists, UNREAD } from "../AddList";
import { SetupStep, type StepProps } from "../SetupFrame";
import { forget, useKept } from "../useKept";
import { useRows } from "../useRows";
import { ClaudeDialog, type Connector } from "./ClaudeDialog";
import { ClientsList, type ClientEdits } from "./ClientsList";

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
const ALL_HERE = "Every client on that list is already here.";
const alreadyHere = (n: number) => (n === 1 ? "1 is already here." : `${n} are already here.`);

/** What adding clients needs to know about the firm. */
type Firm = FirmClients & Pick<Setup, "firm" | "you">;

/** The firm's own work, which Continue adds when there is none. */
const ownWork = (data: Setup, names: string[]) => (names.length ? names : data.hasOwnWork ? [] : [`${data.firm}’s own work`]);

export function ClientsStep({ data, claude }: { data: Setup; claude?: Connector }) {
  const has = data.clients.some((c) => !c.own);
  return <NewClients data={data} claude={claude} own={ownWork(data, data.clients.filter((c) => c.own).map((c) => c.name))} saved={has ? (addMore) => <SavedClients data={data} onAddMore={addMore} /> : undefined} />;
}

/** The ways to add clients, then the list to check. `saved` is what shows when nothing is waiting to be added. */
export function NewClients({ data, claude, own = [], Frame, saved, onDone }: { data: Firm; claude?: Connector; own?: string[]; Frame?: ComponentType<StepProps>; saved?: (addMore: () => void) => ReactNode; onDone?: (added: number) => void }) {
  const key = `${data.firm} ${data.you} clients`;
  const [drafts, setDrafts] = useKept<DraftClient[]>(key, []);
  const [adding, setAdding] = useState(false);
  const [claudeOpen, setClaudeOpen] = useState(false);
  const [here, setHere] = useState(0);
  const addMore = () => setAdding(true);

  if (adding || (!drafts.length && !saved)) {
    return (
      <>
        {claudeOpen && claude && <ClaudeDialog key={claude.memberId} connector={claude} onClose={(added) => {
          setClaudeOpen(false);
          if (added) setAdding(false);
        }} />}
        <AddClients
          onClaude={claude ? () => setClaudeOpen(true) : undefined}
          data={data}
          drafts={drafts}
          Frame={Frame}
          onBack={adding && (drafts.length > 0 || saved) ? () => setAdding(false) : undefined}
          onRead={(rows, already) => {
            setDrafts(rows);
            setHere(already);
            setAdding(false);
          }}
        />
      </>
    );
  }
  if (drafts.length) {
    return (
      <CheckClients
        data={data}
        own={own}
        drafts={drafts}
        here={here}
        Frame={Frame}
        onEdit={setDrafts}
        onAddMore={addMore}
        onAdded={(added) => {
          forget(key);
          onDone?.(added);
        }}
      />
    );
  }
  return saved!(addMore);
}

function AddClients({ data, drafts, Frame = SetupStep, onClaude, onBack, onRead }: { data: Firm; onClaude?: () => void; drafts: DraftClient[]; Frame?: ComponentType<StepProps>; onBack?: () => void; onRead: (rows: DraftClient[], here: number) => void }) {
  const [texts, setTexts] = useKept<Record<string, string>>(`${data.firm} ${data.you} typed clients`, {});
  const boxes = data.teams.length ? data.teams.map((t, i) => ({ id: t.id, label: t.name, example: i ? undefined : "Marlow Bakery, 2026 audit" })) : [{ id: "", label: "Clients", example: "Marlow Bakery, 2026 audit" }];
  const typed = clientsFrom(typedLists(boxes, texts), data, drafts);
  const listed = typed.rows.length;

  const read = ({ rows, found, here }: typeof typed) => {
    if (!found) return UNREAD;
    if (!rows.length) return ALL_HERE;
    setTexts({});
    onRead(rows, here);
    return "";
  };
  const readSheets = (sheets: Sheet[]) => {
    const next = clientsFrom(sheets, data, typed.rows);
    return read({ ...next, here: typed.here + next.here });
  };

  return (
    <Frame
      title="Which clients does each team handle?"
      line="One client on each line. Add a project after a comma if you like."
      skip={!onBack}
      onBack={onBack}
      go={{
        disabled: !typed.found,
        save: () => read(typed) || false,
      }}
      card={
        <>
          <span className="setup-count">{listed}</span>
          <span>{listed === 1 ? "client" : "clients"}</span>
          <div className="setup-dots">{Array.from({ length: Math.max(listed, 40) }, (_, i) => <span key={i} className="tone-dot" data-tone={i < listed ? String((i % 4) + 1) : undefined} />)}</div>
        </>
      }
    >
      <AddList onClaude={onClaude} boxes={boxes} texts={texts} teams={data.teams} onType={(id, text) => setTexts((now) => ({ ...now, [id]: text }))} onFile={readSheets} />
    </Frame>
  );
}

/** Nothing here is saved until Continue. */
function CheckClients({ data, own, drafts, here, Frame, onEdit, onAddMore, onAdded }: { data: Firm; own: string[]; drafts: DraftClient[]; here: number; Frame?: ComponentType<StepProps>; onEdit: (edit: (rows: DraftClient[]) => DraftClient[]) => void; onAddMore: () => void; onAdded: (added: number) => void }) {
  // The firm as it was when the list was opened, so rows don't turn into "already here" while they're being added.
  const [firm] = useState(data);
  const problems = clientProblems(drafts, firm);
  const ready = drafts.filter((c) => !problems[c.id]);
  const wrong = drafts.length - ready.length;
  const projects = drafts.reduce((n, c) => n + c.projects.length, 0);
  const made = ready.filter((c) => c.made).length;

  const edit = async (id: string, change: (c: DraftClient, rows: DraftClient[]) => Partial<DraftClient>) => {
    onEdit((rows) => rows.map((c) => (c.id === id ? { ...c, ...change(c, rows) } : c)));
    return true;
  };
  const edits: ClientEdits = {
    change: (c, changes) => edit(c.id, (now, rows) => {
      if (changes.code !== undefined) return { ...changes, made: false };
      if (changes.teamIds) return { ...changes, unknownTeam: undefined };
      const others = rows.filter((x) => x.id !== c.id);
      // Typing a removed client's name brings that client back, still private if it was.
      const before = changes.name && firm.archived.find((x) => same(x.name, changes.name!));
      if (before) return { ...changes, private: now.private || !!before.private, ...(now.made || !now.code ? { made: false, code: before.code } : {}) };
      if (changes.name && (now.made || !now.code)) return { ...changes, made: true, code: madeCode(changes.name, codesTaken(firm, others, changes.name)) };
      return changes;
    }),
    addProject: (c, name) => edit(c.id, (now) => (name ? { projects: [...now.projects, { id: `${c.id}:${now.projects.length}:${name}`, name }] } : {})),
    renameProject: async (c, id, name) => !!name && edit(c.id, (now) => ({ projects: now.projects.map((p) => (p.id === id ? { ...p, name } : p)) })),
    removeProject: (c, id) => edit(c.id, (now) => ({ projects: now.projects.filter((p) => p.id !== id) })),
    remove: async (c) => {
      onEdit((rows) => rows.filter((x) => x.id !== c.id));
      return true;
    },
  };

  return (
    <ClientsList
      Frame={Frame}
      teams={data.teams}
      clients={drafts}
      own={own}
      title={wrong ? `${count(ready.length, "client")} ${ready.length === 1 ? "is" : "are"} ready, ${wrong} ${wrong === 1 ? "needs" : "need"} a look` : [count(drafts.length, "client"), ...(projects ? [count(projects, "project")] : [])].join(", ")}
      line={wrong ? undefined : "Check the list, then continue."}
      note={[here ? alreadyHere(here) : "", made ? `We made up codes for ${count(made, "client")}.` : ""].filter(Boolean).join(" ")}
      problems={problems}
      edits={edits}
      onAddMore={onAddMore}
      go={{
        label: wrong ? `Continue with ${ready.length}` : undefined,
        disabled: !ready.length,
        save: async () => {
          const r = await newClients(ready.map(({ name, code, billable, private: hidden, teamIds, projects }) => ({ name, code, billable, private: hidden, teamIds, projects: projects.map((p) => p.name) })))
            .catch(() => ({ ok: false as const, message: "We couldn’t save that. Check your connection and try again." }));
          if (!r.ok) return r.message;
          onAdded(ready.length);
          return true;
        },
      }}
    />
  );
}

function SavedClients({ data, onAddMore }: { data: Setup; onAddMore: () => void }) {
  const { rows, errors, patch, save, remove } = useRows(data.clients);
  const clients = rows.filter((c) => !c.own);
  const edits: ClientEdits = {
    change: async (c, changes) => {
      const typed = "name" in changes || "code" in changes;
      const r = await save(c, typed ? {} : changes, () => (changes.billable === undefined ? saveClient(c.id, changes) : billable(c.id, changes.billable)));
      if (r.ok && typed) patch(c.id, () => changes);
      return r.ok;
    },
    addProject: async (c, name) => {
      const r = await save(c, {}, () => newProject(c.id, name));
      if (r.ok) patch(c.id, (now) => ({ projects: [...now.projects, { id: r.id!, name }] }));
      return r.ok;
    },
    renameProject: async (c, id, name) => {
      const r = await save(c, {}, () => saveProject(id, { name }));
      if (r.ok) patch(c.id, (now) => ({ projects: now.projects.map((x) => (x.id === id ? { ...x, name } : x)) }));
      return r.ok;
    },
    removeProject: async (c, id) => {
      const r = await save(c, {}, () => archiveProject(id, true));
      if (r.ok) patch(c.id, (now) => ({ projects: now.projects.filter((x) => x.id !== id) }));
      return r.ok;
    },
    remove: async (c) => {
      const r = await save(c, {}, () => archiveClient(c.id, true));
      if (r.ok) remove(c.id);
      return r.ok;
    },
  };
  return (
    <ClientsList
      teams={data.teams}
      clients={clients}
      own={ownWork(data, rows.filter((c) => c.own).map((c) => c.name))}
      title={clients.length ? `Your ${clients.length === 1 ? "client is" : `${clients.length} clients are`} here` : "No clients yet"}
      line={clients.length ? "Check them, then continue." : "You can add them later, on the Clients page."}
      errors={errors}
      edits={edits}
      onAddMore={onAddMore}
    />
  );
}
