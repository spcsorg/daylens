"use client";

import { useState } from "react";
import type { getDirectory } from "@/lib/data";
import { initials } from "@/lib/format";
import { Icon } from "../../ui/Icon";
import { Empty, Header } from "../../ui/parts";
import "./directory.css";

type Directory = Awaited<ReturnType<typeof getDirectory>>;
const colors = ["#e7effd", "#e1f3ee", "#eee9fb", "#fbf0df", "#edf1f5"];

function ClientSummary({ clients: [first, ...rest], color }: { clients: Directory["clients"]; color: Map<string, string | undefined> }) {
  if (!first) return "None";
  const more = rest.map((c) => c.name).join(", ");
  return (
    <div className="chips">
      <span className="directory-chip" title={first.name} style={{ background: color.get(first.id) }}>{first.name}</span>
      {more && <span className="directory-more" role="img" aria-label={more} title={more}>+{rest.length}</span>}
    </div>
  );
}

export function DirectoryScreen({ data: { orgName, people, clients } }: { data: Directory }) {
  const [byClient, setByClient] = useState(false);
  const [selected, setSelected] = useState<string | undefined>(people[0]?.id);
  const person = people.find((p) => p.id === selected);
  const color = new Map(clients.map((c, i) => [c.id, colors[i % colors.length]]));
  const assigned = new Map(clients.map((c) => [c.id, [] as typeof people]));
  if (byClient) for (const p of people) for (const c of p.clients) assigned.get(c.id)?.push(p);
  const count = `${orgName} · ${people.length} ${people.length === 1 ? "person" : "people"} · ${clients.length} ${clients.length === 1 ? "client" : "clients"}`;

  return (
    <div className="directory">
      <section className="directory-list">
        <Header title="People & clients" sub={count}>
          <div className="segmented" role="group" aria-label="View by">
            <button type="button" aria-pressed={!byClient} onClick={() => setByClient(false)}>People</button>
            <button type="button" aria-pressed={byClient} onClick={() => setByClient(true)}>Clients</button>
          </div>
        </Header>
        <div className="scroll">
          {byClient ? (
            clients.length === 0 ? <Empty lede="No clients to show" line="Clients will appear here when they’re assigned to your teams." /> : (
              <table className="table">
                <thead><tr><th>Client</th><th>People</th></tr></thead>
                <tbody>
                  {clients.map((client) => {
                    const members = assigned.get(client.id)!;
                    return (
                      <tr key={client.id}>
                        <td><span className="directory-chip" style={{ background: color.get(client.id) }}>{client.name}</span></td>
                        <td>
                          <div className="chips">
                            {members.length ? members.map((p) => (
                              <button type="button" className="directory-member" key={p.id} aria-pressed={p === person} onClick={() => setSelected(p.id)}>{p.name}</button>
                            )) : "No one assigned"}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )
          ) : people.length === 0 ? <Empty lede="No people to show" line="People will appear here when they join your teams." /> : (
            <table className="table directory-people">
              <thead><tr><th>Person</th><th>Team</th><th>Clients</th><th>Approver</th></tr></thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.id} aria-selected={p === person}>
                    <td>
                      <button type="button" className="row-link who" title={p.clients.map((c) => c.name).join(", ")} aria-pressed={p === person} onClick={() => setSelected(p.id)}>
                        <span className="avatar" aria-hidden="true">{initials(p.name)}</span>
                        {p.name}
                      </button>
                    </td>
                    <td>{p.teams.join(", ") || "None"}</td>
                    <td>
                      <ClientSummary clients={p.clients} color={color} />
                    </td>
                    <td>{p.approver ?? "Not shown"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
      {person && (
        <aside className="directory-detail" aria-label="Person details" aria-live="polite">
          <div className="who">
            <span className="avatar lg" aria-hidden="true">{initials(person.name)}</span>
            <h2 className="grow">{person.name}</h2>
            <button type="button" className="icon-btn" aria-label="Close details" onClick={() => setSelected(undefined)}><Icon name="x" /></button>
          </div>
          <small>{person.email}</small>
          <dl>
            <dt>Role</dt><dd>{person.role}</dd>
            <dt>Team</dt><dd>{person.teams.join(", ") || "No team"}</dd>
            <dt>Approver</dt><dd>{person.approver ?? "No visible approver"}</dd>
            <dt>Clients</dt>
            {person.clients.length ? person.clients.map((c) => (
              <dd key={c.id}><span className="swatch" style={{ background: color.get(c.id) }} />{c.name}</dd>
            )) : <dd>No clients assigned</dd>}
          </dl>
        </aside>
      )}
    </div>
  );
}
