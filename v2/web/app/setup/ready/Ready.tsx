"use client";

import { useRouter } from "next/navigation";
import type { Setup } from "@/lib/data/setup";
import { TeamFolder } from "./TeamFolder";
import "./folders.css";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function Ready({ data }: { data: Setup }) {
  const router = useRouter();
  const clients = data.clients.filter((c) => !c.own);
  const projects = clients.reduce((n, c) => n + c.projects.length, 0);
  return (
    <div className="paper-pane">
      <section className="wl-content setup-ready">
        <div className="wl-heading">
          <h1>Thank you, {data.you.split(" ")[0]}.</h1>
          <p>{data.firm} has {count(clients.length, "client", "clients")}, {count(projects, "project", "projects")} and {count(data.seen.length + 1, "person", "people")}.</p>
        </div>
        <div className="folders">
          {data.teams.map((team, i) => (
            <TeamFolder
              key={team.id}
              name={team.name}
              tone={(i % 4) + 1}
              clients={clients.filter((c) => c.teamIds.includes(team.id)).map((c) => c.name)}
              people={[...data.people.filter((p) => p.you && p.teamId === team.id), ...data.seen.filter((p) => p.teamIds.includes(team.id))]}
            />
          ))}
        </div>
        <div className="wl-actions"><button type="button" className="btn primary wl-continue" onClick={() => router.push("/setup/share")}>Continue</button></div>
      </section>
    </div>
  );
}
