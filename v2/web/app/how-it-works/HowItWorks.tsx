"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Sky } from "../../../app/renderer/src/screens/onboarding/Sky";
import { hrs, initials } from "@/lib/format";
import { useWideStage } from "../sign-in/SignInStage";
import { Icon, type IconName } from "../ui/Icon";
import "./how-it-works.css";

export type HowItWorksProps = {
  you: string;
  firm: { name: string; shortName: string };
  /** Whether they see the whole firm, or only the people in some teams. */
  whole: boolean;
  teams: { id: string; name: string; people: number }[];
  /** Whoever they see. Someone who leads a team isn't in their own list. */
  people: string[];
  approves: boolean;
  settingUp: boolean;
  /** The team a director is about to set up. */
  ownTeam?: string;
  /** Where the last button and Skip go. */
  done: string;
};

type Slide = { title: string; line: string; card: ReactNode };

const MOST = 7;
const COUNT = ["Nothing", "One thing", "Two things", "Three things", "Four things"];
const TODO: { icon: IconName; label: string; line: string }[] = [
  { icon: "flag", label: "Your firm", line: "Your firm." },
  { icon: "briefcase", label: "Your clients", line: "Your clients." },
  { icon: "people", label: "Your people", line: "Your people." },
  { icon: "link", label: "One link to share", line: "Then one link for everyone to download Daylens." },
];
const TEAM_TODO: typeof TODO = [
  { icon: "briefcase", label: "Your clients", line: "Your clients." },
  { icon: "people", label: "Your people", line: "Your people." },
  { icon: "download", label: "Get Daylens", line: "Then Daylens on this computer." },
];
const count = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/** Examples, so the slides look the same whether or not the firm has any hours yet. */
const DAY = [
  { at: "8:30", icon: "doc", what: "Document", client: "Marlow Bakery", seconds: 5400, tone: 1 },
  { at: "10:00", icon: "people", what: "Meeting", client: "Sorrel Insurance", seconds: 3600, tone: 2 },
  { at: "11:15", icon: "doc", what: "Document", client: "Hollin Estates", seconds: 2700, tone: 3 },
] as const;
const WEEK = [["Marlow Bakery", 57_600, 1], ["Hollin Estates", 45_000, 3], ["Sorrel Insurance", 32_400, 2]] as const;
const ANSWER = [["Clara Nshuti", 52_200], ["Eric Habimana", 32_400], ["Grace Uwera", 15_300]] as const;
const bar = (share: number, tone: number) => <span className="how-bar"><i data-tone={tone} style={{ width: `${share * 100}%` }} /></span>;

export function slides({ you, firm, whole, teams, people, approves, settingUp, ownTeam }: HowItWorksProps): Slide[] {
  const todo = ownTeam ? TEAM_TODO : TODO;
  const teamList = (
    <ul>{teams.map((t, i) => <li key={t.id}><span className="tone-dot" data-tone={(i % 4) + 1} /><b>{t.name}</b><span>{count(t.people)}</span></li>)}</ul>
  );
  const start: Slide[] = whole ? [
    { title: "Welcome to Daylens", line: "The modern way to manage timesheets across your whole company.", card: <span className="how-logo" /> },
    {
      title: `This is set up for ${firm.shortName}`,
      line: "Your teams, your clients, your hours.",
      card: <div className="how-card"><h2>{firm.name}</h2><p>{teams.length > 0 && `${teams.length} ${teams.length === 1 ? "team" : "teams"}, `}{count(people.length)}</p>{teamList}</div>,
    },
    {
      title: "Timesheets fill themselves in",
      line: "Daylens writes everyone’s day as they work, tidies it up, and puts the time on the right client.",
      card: (
        <div className="how-card how-day">
          <header><b>Eric’s Tuesday</b><span>{hrs(11_700)}</span></header>
          {DAY.map((x) => (
            <div key={x.at} data-tone={x.tone}>
              <time>{x.at}</time>
              <section><b><Icon name={x.icon} />{x.what}</b><span>{hrs(x.seconds)}</span><p>{x.client}</p></section>
            </div>
          ))}
        </div>
      ),
    },
  ] : [
    {
      title: `${you.split(" ")[0]}, ${teams.length === 1 ? `this is ${teams[0]!.name}` : "these are your teams"}`,
      line: `You see the hours and apps of the ${people.length ? count(people.length) : "people"} in your ${teams.length === 1 ? "team" : "teams"}, as they work.`,
      card: (
        <div className="how-card">
          <h2>{teams.length === 1 ? teams[0]!.name : firm.name}</h2>
          <p>{count(people.length)}</p>
          {teams.length > 1 ? teamList : (
            <ul>
              {people.slice(0, MOST).map((name) => <li key={name}><span className="avatar">{initials(name)}</span><b>{name}</b></li>)}
              {people.length > MOST && <li><span>and {people.length - MOST} more</span></li>}
            </ul>
          )}
        </div>
      ),
    },
  ];
  return [
    ...start,
    ...(approves ? [{
      title: "Weeks come to you",
      line: "People check their week and send it. You approve it, or send it back.",
      card: (
        <div className="how-card how-week">
          <header><span className="avatar">HK</span><div><b>Henri Kagabo</b><p>Last week</p></div><b>{hrs(135_000)}</b></header>
          {WEEK.map(([client, seconds, tone]) => <section key={client}><span>{client}</span><span>{hrs(seconds)}</span>{bar(seconds / 135_000, tone)}</section>)}
          <footer><span className="btn small secondary">Send back</span><span className="btn small primary">Approve week</span></footer>
        </div>
      ),
    }] : []),
    {
      title: "Ask about any week",
      line: "Which client took the most time, who worked on it, and how much was billable.",
      card: (
        <div className="how-ask">
          <p>Who worked on Tamsin Foods?</p>
          <div className="how-card how-week">
            {ANSWER.map(([name, seconds]) => <section key={name}><span>{name}</span><span>{hrs(seconds)}</span>{bar(seconds / 52_200, 3)}</section>)}
          </div>
        </div>
      ),
    },
    ...(settingUp ? [{
      title: `${COUNT[todo.length]} to do`,
      line: todo.map((x) => x.line).join(" "),
      card: <div className="how-card"><ul>{todo.map((x, i) => <li key={x.label}><Icon name={x.icon} /><b>{x.label}</b><span>{i + 1}</span></li>)}</ul></div>,
    }] : []),
  ];
}

export function HowItWorks(props: HowItWorksProps) {
  const [at, setAt] = useState(0);
  const wide = useWideStage();
  const all = slides(props);
  const { title, line, card } = all[at]!;
  const last = at === all.length - 1;
  return (
    <main className="welcome how">
      <div className="wl-left">
        <span role="img" aria-label="Daylens" className="how-mark" />
        <div className="wl-spacer" />
        <div className="wl-content">
          <div aria-live="polite">
            <div key={at} className="wl-heading"><h1>{title}</h1><p>{line}</p></div>
          </div>
          <div className="wl-actions">
            {last
              ? <Link className="btn primary wl-continue" href={props.done}>{props.settingUp ? `Set up ${props.ownTeam ?? props.firm.shortName}` : "Open Daylens"}</Link>
              : <button type="button" className="btn primary wl-continue" onClick={() => setAt(at + 1)}>Continue</button>}
          </div>
        </div>
        <div className="wl-spacer" />
        <div className="wl-steps" role="img" aria-label={`${at + 1} of ${all.length}`}>{all.map((x, i) => <span key={x.title} className={i === at ? "on" : undefined} />)}</div>
      </div>
      <div className="wl-stage" aria-hidden="true">
        {wide && <Sky phase={0} />}
        <div key={at} className="how-stage">{card}</div>
      </div>
      {!last && <Link className="btn small how-skip" href={props.done}>Skip</Link>}
    </main>
  );
}
