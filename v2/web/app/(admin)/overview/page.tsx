import Link from "next/link";
import { redirect } from "next/navigation";
import { getOverview, getStarted } from "@/lib/data";
import { coreHours, hoursText, hrs, workingDays } from "@/lib/format";
import { period } from "@/lib/period";
import { openPage, requireSession, today } from "@/lib/session";
import { AutoRefresh } from "../../ui/AutoRefresh";
import { Filters } from "../../ui/Filters";
import { AskButton, Empty, Header, Segmented, Stat, Steps } from "../../ui/parts";
import { startLink } from "@/lib/web-config";
import { FirstDays, NotStarted, SetupLeft } from "./FirstDays";
import { ActiveNow, ByClient, leadSentence } from "./Overview";

type Params = Record<string, string | undefined>;

function href(params: Params, changes: Params) {
  const next = new URLSearchParams(Object.entries({ ...params, ...changes }).filter((e): e is [string, string] => !!e[1]));
  return `/overview?${next}`;
}

export default async function OverviewPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const [session, me, now] = [await requireSession(), await openPage("/overview"), await today()];
  if (me.settingUp) redirect("/setup");
  const start = await getStarted(session);
  if (!start.hours && start.total > 0) return (
    <>
      <Header title={me.member.scope ? "Team" : "Firm"} sub="" />
      <div className="scroll overview">
        <AutoRefresh seconds={30} />
        <FirstDays start={start} link={startLink()} firm={!me.member.scope} />
      </div>
    </>
  );
  const missing = start.left.reduce((n, g) => n + g.people.length, 0);
  const p = period(params.period, params.date, now);
  const billable = params.billable === "billable" ? true : params.billable === "non-billable" ? false : undefined;
  const team = me.teams.find((t) => t.id === params.team);
  const o = await getOverview(session, { from: p.from, to: p.to, teamId: team?.id, clientId: params.client, projectId: params.project, billable });
  const unit = p.kind === "day" ? "day" : p.kind;
  const sub = p.current ? `This ${unit} · ${p.label}` : p.kind === "week" ? `Week of ${p.label}` : p.label;
  const billShare = o.totalSeconds > 0 ? o.billableSeconds / o.totalSeconds : 0;
  const report = new URLSearchParams();
  if (params.date) report.set("date", params.date);
  if (team) report.set("team", team.id);
  const approvals = report.size ? `/timesheets?${report}` : "/timesheets";
  if (params.client) report.set("client", params.client);
  const waiting = me.waitingTimesheets;

  return (
    <>
      <Header title={me.member.scope ? "Team" : "Firm"} sub={sub}>
        <Segmented
          options={(["day", "week", "month"] as const).map((k) => ({ label: k[0]!.toUpperCase() + k.slice(1), href: href(params, { period: k, date: undefined }), current: p.kind === k }))}
        />
        <Steps earlier={href(params, { date: p.earlier })} later={p.later && href(params, { date: p.later })} />
        <AskButton params={report} />
      </Header>
      <div className="scroll overview">
        <AutoRefresh seconds={30} />
        <SetupLeft steps={start.steps} />
        {(o.totalSeconds > 0 || waiting !== 0) && (
          <div className="lead">
            {o.totalSeconds > 0 && <p>{leadSentence(o, p.current)}</p>}
            {waiting !== 0 && <Link className="btn small primary" href={approvals}>Review {waiting === 1 ? "1 week" : waiting ? `${waiting} weeks` : "weeks"}</Link>}
          </div>
        )}
        <Filters
          filters={[
            { key: "team", label: "Team", all: "All teams", options: me.teams.map((t) => ({ value: t.id, label: t.name })) },
            { key: "client", label: "Client", all: "All clients", options: me.clients.map((c) => ({ value: c.id, label: c.name })) },
            { key: "project", label: "Project", all: "All projects", options: me.projects.filter((x) => !params.client || x.clientId === params.client).map((x) => ({ value: x.id, label: x.name })) },
            { key: "billable", label: "Billable", all: "Billable and not", options: [{ value: "billable", label: "Billable" }, { value: "non-billable", label: "Non-billable" }] },
          ]}
        />
        {o.totalSeconds === 0 ? (
          <Empty lede={`Nothing logged this ${unit}${p.current ? " yet" : ""}.`} />
        ) : (
          <>
            <div className="stats stats-desktop">
              <Stat href="/people" label="Total hours" value={hoursText(o.totalSeconds)} unit="h" note={`${o.tracked} ${o.tracked === 1 ? "person" : "people"} tracked · ${hrs(o.totalSeconds / Math.max(1, o.tracked))} each`} />
              <Stat label="Billable" value={Math.round(billShare * 100)} unit="%" share={billShare} note={`${hoursText(o.billableSeconds)} of ${hrs(o.totalSeconds)} recorded`} />
              <Stat
                label="Core hours"
                value={o.coverage === null ? "—" : Math.round(o.coverage * 100)}
                unit={o.coverage === null ? undefined : "%"}
                share={o.coverage ?? 0}
                note={`${coreHours(me.org.coreStart, me.org.coreEnd)}, ${workingDays(me.org.workingDays)}`}
              />
              <Stat label="Active now" value={o.activeCount} unit={`of ${o.people}`} note={<><span className="dot-now" />In the last 20 minutes</>} />
            </div>
            <div className="stats stats-phone">
              <Stat href="/people" label="Logged" value={hoursText(o.totalSeconds)} unit="h" />
              <Stat label="Billable" value={Math.round(billShare * 100)} unit="%" />
              <Stat label="Active now" value={o.activeCount} unit={`of ${o.people}`} />
              <Stat href={approvals} label="To review" value={waiting ?? "—"} />
            </div>
            <div className="grid-2">
              <ByClient clients={o.byClient} />
              <ActiveNow o={o} />
            </div>
          </>
        )}
        {missing > 0 && (
          <details className="first-left">
            <summary>{missing === 1 ? "1 person hasn’t started" : `${missing} people haven’t started`} <span>See who</span></summary>
            <NotStarted left={start.left} link={startLink()} />
          </details>
        )}
      </div>
    </>
  );
}
