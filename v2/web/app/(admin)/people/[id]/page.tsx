import Link from "next/link";
import type { ReactNode } from "react";
import { clientTones } from "@/lib/colors";
import { getPerson } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { activeSeconds, timeByApp } from "@/lib/domain/timeline";
import type { Person } from "@/lib/data/queries";
import { isoWeekday, wallHours } from "@/lib/domain/time";
import { clock, duration, dayOfMonth, hrs, span } from "@/lib/format";
import { period } from "@/lib/period";
import { openPage, requireSession, today } from "@/lib/session";
import { Icon } from "../../../ui/Icon";
import { AppIcon, Empty, Header, Panel, ProjectTag, Segmented, Share, Stat, Steps } from "../../../ui/parts";
import { TimeBreakdown } from "./TimeBreakdown";
import { personSentence, PersonWeek } from "./PersonWeek";

type Params = Record<string, string | undefined>;
type Colour = (clientId: string | undefined) => string;

const EVIDENCE: Record<string, string> = { assignment: "assignment", title: "title", keyword: "keyword", domain: "site", correction: "an earlier correction" };

function Bars({ title, figure, items }: { title: string; figure?: string; items: { key: string; icon: ReactNode; name: string; seconds: number; color?: string }[] }) {
  const max = items[0]?.seconds ?? 1;
  return (
    <Panel title={title} figure={figure}>
      {items.map((x) => (
        <div className="app-row" key={x.key}>
          {x.icon}
          <span className="app-row-text">
            <span className="app-row-name" style={{ font: "var(--label)" }}>{x.name}</span>
            <Share value={x.seconds / max} color={x.color} />
          </span>
          <span className="app-row-ms">{hrs(x.seconds)}</span>
        </div>
      ))}
    </Panel>
  );
}

function Day({ data, first, tz, date, color }: { data: Person; first: string; tz: string; date: string; color: Colour }) {
  const extended = data.entries.some(e => wallHours(e.start, date, tz) < 7 || wallHours(e.end, date, tz) > 21);
  const ticks = extended ? ["12 AM", "3", "6", "9", "12 PM", "3", "6", "9", "12 AM"] : ["7 AM", "9", "11", "1 PM", "3", "5", "7", "9 PM"];
  const left = (ms: number) => Math.max(0, Math.min(100,
    (wallHours(ms, date, tz) - (extended ? 0 : 7)) / (extended ? 24 : 14) * 100));
  const width = (a: number, b: number) => Math.max(0, left(b) - left(a));
  const billable = data.totals.seconds ? data.totals.billableSeconds / data.totals.seconds : 0;
  const clientsInDay = [...new Map(data.entries.flatMap((e) => (e.kind === "work" && e.projectId ? [[data.projects[e.projectId]!.clientId, data.projects[e.projectId]!]] : []))).values()];
  return (
    <>
      <div className="stats">
        <Stat label="Worked" value={hrs(data.totals.seconds)} note={data.firstSeen && data.lastSeen ? `First seen ${clock(data.firstSeen, tz)}, last ${clock(data.lastSeen, tz)}` : undefined} />
        <Stat label="Billable" value={Math.round(billable * 100)} unit="%" share={billable} note={`${hrs(data.totals.billableSeconds)} of billable work`} />
      </div>
      <div className="day-strip">
        <div className="strip">
          {data.entries.map((e, i) =>
            e.kind === "work" ? (
              <a
                key={i}
                href={`#entry-${i}`}
                title={`${e.label} · ${span(e.start, e.end, tz)}`}
                style={{
                  left: `${left(e.start)}%`,
                  width: `max(1px, ${width(e.start, e.end)}% - 2px)`,
                  background: e.projectId ? color(data.projects[e.projectId]?.clientId) : "transparent",
                  boxShadow: e.projectId ? undefined : "inset 0 0 0 1.5px var(--line-strong)",
                }}
              />
            ) : (
              <div key={i} className="gap" title={`${e.kind === "idle" ? "Idle" : "Away"} · ${span(e.start, e.end, tz)}`} style={{ left: `${left(e.start)}%`, width: `${width(e.start, e.end)}%` }} />
            ),
          )}
        </div>
        <div className="axis">
          {ticks.map((t, i) => <span key={i}>{t}</span>)}
        </div>
        <div className="legend" style={{ padding: "6px 0 0" }}>
          {clientsInDay.filter((p) => !p.internal).map((p) => (
            <span key={p.clientId}><span className="swatch" style={{ background: color(p.clientId) }} />{p.clientName}</span>
          ))}
          <span><span className="swatch" style={{ background: "var(--ent-mark-internal)" }} />Internal</span>
          <span><span className="swatch none" />Needs a project</span>
        </div>
      </div>
      <div className="grid-2">
        <div>
          {data.entries.map((e, i) =>
            e.kind === "work" ? (
              <div className="hour" id={`entry-${i}`} key={i}>
                <div className="hour-time">{clock(e.start, tz)}</div>
                <div className="hour-body">
                  <div className="hour-title">{e.clean && e.summary ? e.summary : e.label}</div>
                  {!e.clean && e.summary && <div className="hour-summary">{e.summary}</div>}
                  <div className="hour-apps">
                    {e.apps.map((a) => <AppIcon key={a} app={a} />)}
                    <span className="faint" style={{ font: "var(--caption)", marginLeft: 10 }}>
                      {span(e.start, e.end, tz)} · {e.clean ? duration(activeSeconds(e)) : hrs(activeSeconds(e))}
                      {e.clean && <><br />{timeByApp(e).map(([app, seconds]) => app + " " + duration(seconds)).join(" · ")}</>}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", paddingTop: 6 }}>
                    <ProjectTag project={e.projectId ? data.projects[e.projectId]! : null} color={color(e.projectId ? data.projects[e.projectId]?.clientId : undefined)} />
                    <span className="faint" style={{ font: "var(--caption)" }}>
                      {!e.projectId && e.clientId && <>{data.byClient.find(c => c.clientId === e.clientId)?.name} · </>}
                      {e.projectId && e.attribution === "corrected" ? "Confirmed" : e.projectId && e.attribution === "auto" ? "Matched automatically" : e.projectId ? `Matched by ${e.evidence.map((x) => EVIDENCE[x] ?? x).join(" and ") || "rule"}` : `Waiting for ${first} to pick`}
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="hour gap" id={`entry-${i}`} key={i}>
                <div className="hour-time">{clock(e.start, tz)}</div>
                <div className="hour-body">
                  <div className="hour-title">{e.kind === "idle" ? "Idle" : "Away"} · {hrs((e.end - e.start) / 1000)}</div>
                </div>
              </div>
            ),
          )}
        </div>
        <div className="stack">
          <TimeBreakdown projects={data.projects} byProject={data.byProject} byClient={data.byClient} apps={data.apps} totals={data.totals} />
          {data.sites.length > 0 && (
            <Bars
              title="Sites"
              items={data.sites.map((s) => ({ key: s.name, icon: <span className="app-icon" style={{ background: "var(--sel)", color: "var(--text-2)" }}><Icon name="globe" size={12} /></span>, name: s.name, seconds: s.seconds }))}
            />
          )}
          {data.documents.length > 0 && <Bars title="Documents" items={data.documents.map((d) => ({ key: d.name, icon: <AppIcon app={d.app} />, name: d.name, seconds: d.seconds }))} />}
        </div>
      </div>
    </>
  );
}

function Month({ data, id, from, today: now }: { data: Person; id: string; from: string; today: string }) {
  const lead = isoWeekday(from) - 1;
  return (
    <>
      <div className="month-head">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d}>{d}</div>)}
      </div>
      <div className="month">
        {Array.from({ length: lead }, (_, i) => <div key={`lead${i}`} className="month-cell" />)}
        {data.days.map((d) => {
          const body = (
            <>
              <span className={`n${d.date === now ? " today" : ""}`}>{dayOfMonth(d.date)}</span>
              {d.seconds > 0 && (
                <>
                  <span className="t">{d.topProjectId ? data.projects[d.topProjectId]?.name : "Needs a project"}</span>
                  <span className="w">{hrs(d.seconds)}</span>
                </>
              )}
            </>
          );
          return d.date <= now ? (
            <Link key={d.date} className="month-cell" href={`/people/${id}?range=day&date=${d.date}`}>{body}</Link>
          ) : (
            <div key={d.date} className="month-cell">{body}</div>
          );
        })}
      </div>
    </>
  );
}

export default async function PersonPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Params> }) {
  const { id } = await params;
  const query = await searchParams;
  const [session, me, now] = [await requireSession(), await openPage("/people"), await today()];
  const kind = query.range === "week" || query.range === "month" ? query.range : "day";
  const p = period(kind, query.date, now);
  const link = (changes: Params) => {
    const next = new URLSearchParams(Object.entries({ range: kind, date: query.date, ...changes }).filter((e): e is [string, string] => !!e[1]));
    return `/people/${id}?${next}`;
  };
  let data: Person;
  try {
    data = await getPerson(session, { from: p.from, to: p.to, memberId: id });
  } catch (e) {
    if (!(e instanceof AccessError)) throw e;
    return (
      <>
        <Header title="Person" sub="" back="/people" />
        <div className="scroll"><Empty lede={e.message} /></div>
      </>
    );
  }
  const first = data.member.name.split(" ")[0]!;
  const tz = me.org.timeZone;
  const tones = clientTones(me.clients);
  const color: Colour = (clientId) => `var(--ent-mark-${tones(clientId)})`;
  const when = { day: p.current ? "today" : `on ${p.label}`, week: p.current ? "this week" : `in the week of ${p.label}`, month: p.current ? "this month" : `in ${p.label}` }[kind];
  return (
    <>
      <Header title={data.member.name} sub={[data.member.title, data.member.teams.join(", ")].filter(Boolean).join(" · ")} back="/people" avatar={data.member} className="person-head">
        <div className="person-range">
          <Segmented options={(["day", "week", "month"] as const).map((k) => ({ label: k[0]!.toUpperCase() + k.slice(1), href: link({ range: k }), current: kind === k }))} />
          <Steps earlier={link({ date: p.earlier })} later={p.later && link({ date: p.later })} label={p.label} />
        </div>
      </Header>
      <div className="scroll">
        {data.totals.seconds === 0 && kind === "day" ? (
          <Empty lede={`Nothing recorded for ${first} ${when}.`} />
        ) : (
          <>
            <p className="digest">{personSentence(data, when, kind === "week")}</p>
            {kind === "day" ? (
              <Day data={data} first={first} tz={tz} date={p.from} color={color} />
            ) : kind === "week" ? (
              <PersonWeek data={data} tz={tz} from={p.from} today={now} workingDays={me.org.workingDays} tone={tones} />
            ) : (
              <div className="person-week">
                <div><Month data={data} id={id} from={p.from} today={now} /></div>
                <TimeBreakdown projects={data.projects} byProject={data.byProject} byClient={data.byClient} apps={data.apps} totals={data.totals} />
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
