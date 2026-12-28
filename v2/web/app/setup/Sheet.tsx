"use client";

import type { DragEvent, ReactNode } from "react";
import { Avatar } from "../ui/Avatar";
import { Icon, type IconName } from "../ui/Icon";
import { TeamIcon } from "./TeamIcon";

/** A list's name, with the way to add to it. */
export function SheetHead({ children, addLabel, onAdd, tools }: { children: ReactNode; addLabel?: string; onAdd?: () => void; tools?: ReactNode }) {
  return (
    <h2 className="sheet-head">
      <span>{children}</span>
      {tools}
      {onAdd && <button type="button" aria-label={addLabel} title={addLabel} onClick={onAdd}><Icon name="plus" size={20} /></button>}
    </h2>
  );
}

export function SheetSearch({ label, value, onChange }: { label: string; value: string; onChange: (q: string) => void }) {
  return (
    <label className="setup-sheet setup-row sheet-search">
      <Icon name="search" size={20} />
      <input placeholder={label} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** A row that opens. `open` only says how it starts: pressing it is the owner's. */
export function Fold({ icon, title, value, open, className = "", children }: { icon: IconName; title: string; value?: string; open?: boolean; className?: string; children: ReactNode }) {
  return (
    <details className={`fold ${className}`.trim()} open={open || undefined}>
      <summary className="setup-row"><Icon name={icon} size={20} /><b>{title}</b>{value && <span className="sheet-value" aria-live="polite">{value}</span>}<Icon name="chevron-down" /></summary>
      {children}
    </details>
  );
}

/** A team and what's in it, closed until it's pressed. */
export function TeamFold({ name, count, people = [], open, over, onDragOver, onDrop, children }: {
  name: string; count: number; people?: { id: string; name: string }[]; open?: boolean; over?: boolean; onDragOver?: (e: DragEvent) => void; onDrop?: (e: DragEvent) => void; children: ReactNode;
}) {
  return (
    <details className="fold fold-team" open={open || undefined} data-over={over} onDragOver={onDragOver} onDrop={onDrop}>
      <summary className="setup-row">
        <TeamIcon name={name} />
        <b>{name}</b>
        <span className="sheet-value">{count}</span>
        {people.length > 0 && <span className="setup-faces">{people.slice(0, 3).map((p) => <Avatar key={p.id} id={p.id} name={p.name} title={p.name} />)}</span>}
        <Icon name="chevron-down" />
      </summary>
      <div className="fold-rows">{children}</div>
    </details>
  );
}

export function Field({ label, detail, children }: { label: string; detail?: string; children: ReactNode }) {
  return <div className="sheet-field"><span>{label}{detail && <small>{detail}</small>}</span>{children}</div>;
}
