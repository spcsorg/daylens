"use client";

import { useState, useTransition } from "react";
import type { MyTeam } from "@/lib/data/my-team";
import { Avatar } from "../../ui/Avatar";
import { Field, Toggle, ToastView, useToast } from "../../ui/controls";
import { Empty, Header } from "../../ui/parts";
import { makeTeam, pick, type Result } from "./actions";

const failed = (): Result => ({ ok: false, message: "Daylens didn’t answer. Try again." });

/** A function lead names their team, then switches on the people from their department. */
export function TeamScreen({ team }: { team: MyTeam }) {
  const [name, setName] = useState(team.name ?? "");
  const [busy, start] = useTransition();
  const [toast, notify] = useToast();
  const joined = team.people.filter((p) => p.joined).length;
  const save = (call: () => Promise<Result>) =>
    start(async () => {
      const r = await call().catch(failed);
      if (!r.ok) notify({ text: r.message, error: true });
    });
  return (
    <>
      <Header className={team.id ? "team-head" : undefined} title={(team.id && team.name) || "Your team"} sub={team.id ? `${joined} ${joined === 1 ? "person" : "people"} from ${team.department}` : team.department} />
      <div className="scroll">
        {!team.department ? (
          <Empty lede="You aren’t in a department yet." line="Ask the firm’s owner to put you in one." />
        ) : !team.id ? (
          <form className="settings-stack" onSubmit={(e) => { e.preventDefault(); save(() => makeTeam(name)); }}>
            <Field label="Team name">
              <input className="field" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <div className="toolbar"><button type="submit" className="btn primary small" disabled={busy || !name.trim()} aria-busy={busy}>Make team</button></div>
          </form>
        ) : (
          <div className="settings-stack">
            <div className="settings-card team-members">
              {!team.people.length && <p className="quiet-line">No one else is in {team.department} yet.</p>}
              {team.people.map((p) => (
                <div key={p.id} className="settings-row">
                  <Avatar id={p.id} name={p.name} />
                  <div className="settings-row-text">
                    <span className="settings-row-label">{p.name}</span>
                    <span className="settings-row-detail">{p.otherTeam ? `In ${p.otherTeam}` : p.title}</span>
                  </div>
                  <Toggle checked={p.joined} label={`${p.name} in ${team.name}`} disabled={busy || (!!p.otherTeam && !p.joined)} onChange={(on) => save(() => pick(p.id, on))} />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      <ToastView toast={toast} />
    </>
  );
}
