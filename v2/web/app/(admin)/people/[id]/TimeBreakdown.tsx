"use client";

import { useState } from "react";
import type { Person } from "@/lib/data/queries";
import { hrs } from "@/lib/format";
import { Panel, RankedBars } from "../../../ui/parts";
import "./time-breakdown.css";

const groups = ["Clients", "Projects", "Apps"] as const;

export function TimeBreakdown({ projects, byProject, byClient = [], apps = [], totals }: Pick<Person, "projects" | "byProject" | "byClient" | "apps" | "totals">) {
  const [group, setGroup] = useState<typeof groups[number]>("Projects");
  const rows = group === "Projects" ? byProject.map(({ projectId, seconds }) => {
    const p = projectId ? projects[projectId] : undefined;
    return { key: projectId ?? "none", name: p ? (p.internal ? p.name : `${p.clientName} · ${p.name}`) : "Needs a project", seconds, label: hrs(seconds), muted: !p || p.internal };
  }) : group === "Clients" ? byClient.map(({ clientId, name, seconds, internal }) => ({
    key: clientId ?? "none", name, seconds, label: hrs(seconds), muted: internal || !clientId,
  })) : apps.map(({ name, seconds }) => ({ key: name, name, seconds, label: hrs(seconds) }));
  const missing = group === "Apps" ? totals.seconds - apps.reduce((sum, app) => sum + app.seconds, 0) : 0;
  return (
    <Panel title="Recorded time" figure={hrs(totals.seconds)}>
      <div className="person-groups" role="group" aria-label="Group time by">
        {groups.map((label) => <button type="button" key={label} aria-pressed={label === group} onClick={() => setGroup(label)}>{label}</button>)}
      </div>
      {rows.length > 0 && <RankedBars rows={rows} />}
      {missing >= 1 ? <p className="quiet-line">{hrs(missing)} had no app recorded.</p> :
        !rows.length && <p className="quiet-line">No time recorded.</p>}
    </Panel>
  );
}
