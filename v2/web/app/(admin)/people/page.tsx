import Link from "next/link";
import { getPeople } from "@/lib/data";
import { workPeriod } from "@/lib/period";
import { openPage, requireSession, today } from "@/lib/session";
import { sortPeople } from "@/lib/tables";
import { ExportButtons } from "../../ui/ExportButtons";
import { Filters } from "../../ui/Filters";
import { Empty, Header, Steps } from "../../ui/parts";
import { PeopleTable } from "./PeopleTable";

type Params = Record<string, string | undefined>;

function href(params: Params, changes: Params) {
  const next = new URLSearchParams(Object.entries({ ...params, ...changes }).filter((e): e is [string, string] => !!e[1]));
  return `/people?${next}`;
}

export default async function PeoplePage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const [session, me, now] = [await requireSession(), await openPage("/people"), await today()];
  const p = workPeriod("week", params.date, now);
  const rows = await getPeople(session, { from: p.from, to: p.to, teamId: params.team, clientId: params.client });
  const { sort, dir } = sortPeople(rows, params.sort, params.dir);

  return (
    <>
      <Header title="People report" sub={p.current ? `This week · ${p.label}` : `Week of ${p.label}`}>
        <Steps earlier={href(params, { date: p.earlier })} later={p.later && href(params, { date: p.later })} />
        {me.can.export && <ExportButtons table="people" params={{ ...params, date: p.from }} disabled={!rows.length} />}
      </Header>
      <div className="scroll">
        <Filters
          filters={[
            { key: "team", label: "Team", all: "All teams", options: me.teams.map((t) => ({ value: t.id, label: t.name })) },
            { key: "client", label: "Client", all: "All clients", options: me.clients.map((c) => ({ value: c.id, label: c.name })) },
          ]}
        />
        {rows.length === 0 ? (
          <Empty
            lede="No one matches these filters."
            action={<Link className="btn secondary small" href={href(params, { team: undefined, client: undefined })}>Clear filters</Link>}
          />
        ) : (
          <PeopleTable
            rows={rows}
            sort={sort}
            dir={dir}
            sortHref={(key, d) => href(params, { sort: key, dir: d })}
            personHref={(id) => `/people/${id}?range=week&date=${p.from}`}
          />
        )}
      </div>
    </>
  );
}
