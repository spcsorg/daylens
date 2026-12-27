import Link from "next/link";
import type { ReactNode } from "react";
import type { ProjectLabel } from "@/lib/data/queries";
import { STATUS } from "@/lib/tables";
import { Avatar } from "./Avatar";
import { Icon } from "./Icon";

export function Header({ title, sub, back, avatar, className, children }: { title: string; sub: ReactNode; back?: string; avatar?: { id: string; name: string }; className?: string; children?: ReactNode }) {
  return (
    <header className={className ? `header ${className}` : "header"}>
      {back && (
        <Link className="icon-btn outline" href={back} aria-label="Back to people">
          <Icon name="chevron-left" />
        </Link>
      )}
      {avatar && <Avatar id={avatar.id} name={avatar.name} className="lg" />}
      <div className="grow header-text">
        <h1 className="title">{title}</h1>
        {sub && <div className="subhead">{sub}</div>}
      </div>
      {children}
    </header>
  );
}

export function Segmented({ options }: { options: { label: string; href: string; current: boolean }[] }) {
  return (
    <nav className="segmented">
      {options.map((o) => (
        <Link key={o.label} href={o.href} aria-current={o.current}>
          {o.label}
        </Link>
      ))}
    </nav>
  );
}

export function Steps({ earlier, later, label }: { earlier: string; later: string | null; label?: string }) {
  return (
    <div className="toolbar">
      <Link className="icon-btn outline" href={earlier} aria-label="Earlier">
        <Icon name="chevron-left" />
      </Link>
      {later ? (
        <Link className="icon-btn outline" href={later} aria-label="Later">
          <Icon name="chevron-right" />
        </Link>
      ) : (
        <span className="icon-btn outline" aria-disabled="true" aria-label="Later">
          <Icon name="chevron-right" />
        </span>
      )}
      {label && <span className="subhead">{label}</span>}
    </div>
  );
}

/** Opens Intelligence on the week and filters the page shows. */
export function AskButton({ params }: { params: URLSearchParams }) {
  return (
    <Link className="icon-btn outline" href={params.size ? `/intelligence?${params}` : "/intelligence"} aria-label="Ask Intelligence" title="Ask Intelligence">
      <Icon name="ask" />
    </Link>
  );
}

export function Share({ value, color = "var(--ent-action)" }: { value: number; color?: string }) {
  return (
    <div className="share">
      <span style={{ width: `${Math.max(2, Math.min(100, value * 100))}%`, background: color }} />
    </div>
  );
}

/** One cell of a stats strip: a label, the number with its unit after it in Muted, an optional share bar and a note. */
export function Stat({ label, value, unit, share, note, href }: { label: string; value: ReactNode; unit?: string; share?: number; note?: ReactNode; href?: string }) {
  const body = (
    <>
      <span className="stat-label">{label}</span>
      <span className="stat-value">
        {value}
        {unit && <small>{unit}</small>}
      </span>
      {share !== undefined && <Share value={share} />}
      {note && <span className="stat-note">{note}</span>}
    </>
  );
  return href ? <Link className="stat" href={href}>{body}</Link> : <div className="stat">{body}</div>;
}

export function Panel({ title, figure, children }: { title: string; figure?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{title}</h2>
        {figure !== undefined && <span className="faint">{figure}</span>}
      </div>
      {children}
    </section>
  );
}

export type Ranked = { key: string; name: string; seconds: number; label: string; detail?: string; muted?: boolean };

/** Rows ranked by time, each with a bar against the longest: the leader in Action, the rest lighter, internal work in Border. */
export function RankedBars({ rows }: { rows: Ranked[] }) {
  const max = Math.max(1, ...rows.map((r) => r.seconds));
  return (
    <div className="ranked">
      {rows.map((r, i) => (
        <div className="ranked-row" key={r.key}>
          <div className="ranked-text">
            <span className="grow">{r.name}</span>
            {r.detail && <small>{r.detail}</small>}
            <b>{r.label}</b>
          </div>
          <Share value={r.seconds / max} color={r.muted ? "var(--ent-border)" : i === 0 ? "var(--ent-action)" : "var(--ent-blue-light)"} />
        </div>
      ))}
    </div>
  );
}

/** Client and project as one tag; internal projects show the project only, and no project reads "Needs a project". */
export function ProjectTag({ project, color }: { project: ProjectLabel | null; color: string }) {
  if (!project) return <span className="tag unattributed">Needs a project</span>;
  const text = project.internal ? project.name : `${project.clientName} · ${project.name}`;
  return (
    <span className="tag" title={text}>
      <span className="swatch" style={{ background: color }} />
      {text}
    </span>
  );
}

/** A timesheet's state as a dot and its name, or as a tinted pill where it heads a panel. */
export function TimesheetStatus({ status, pill }: { status: keyof typeof STATUS; pill?: boolean }) {
  return <span className={`status ${status}${pill ? " pill" : ""}`}>{STATUS[status]}</span>;
}

const APPS: Record<string, [string, string]> = {
  Excel: ["X", "#1f7a48"],
  Word: ["W", "#2b5aa8"],
  Outlook: ["O", "#1a6fc0"],
  Teams: ["T", "#5b5fc7"],
  Edge: ["E", "#1b8a9e"],
  Acrobat: ["A", "#b8342b"],
  PowerPoint: ["P", "#c4532b"],
};

export function AppIcon({ app }: { app: string }) {
  const [letter, color] = APPS[app] ?? [app[0] ?? "?", "var(--text-3)"];
  return (
    <span className="app-icon" title={app} style={{ background: color }}>
      {letter}
    </span>
  );
}

/** An empty screen: one short sentence to the person, and at most one line and one action under it. */
export function Empty({ lede, line, action }: { lede: string; line?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <p className="lede">{lede}</p>
      {line && <p>{line}</p>}
      {action}
    </div>
  );
}
