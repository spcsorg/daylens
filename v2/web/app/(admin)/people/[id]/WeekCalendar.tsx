"use client";
// The person's week with the hour card (Figma 10b): a block opens its card beside it on a desktop, and as a bottom
// sheet over the page on a phone, where the week is a row of days and the chosen day's blocks as a list. The block
// stays put and nothing else moves. Esc, a click outside, the close button or the block close it.
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { hrs } from "@/lib/format";
import { placeBeside } from "../../../../../app/renderer/src/ui/anchor";
import { Icon } from "../../../ui/Icon";
import { AppIcon } from "../../../ui/parts";

export type CalendarBlock = {
  id: string;
  day: number;
  top: number;
  height: number;
  label: string;
  // The client's tone; none when the block still needs a project.
  tone: string;
  // The length shows under the title only when the block is tall enough for a second line.
  tall: boolean;
  // When it starts, "9:00", and how long it ran, for the phone's list.
  at: string;
  length: string;
  when: string;
  work: string;
  summary?: string;
  parts: { app: string; title: string; where: string; length: string; seconds: number }[];
  ask: string;
};

// Days with time share the width; days without stay narrow.
type Day = { date: string; name: string; n: number; today: boolean; total?: string };

const PHONE = "(max-width: 760px)";
// A block is drawn twice, in the desktop week and the phone list; only one of them is shown.
const blockOf = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-hour="${id}"]`)].find((el) => el.offsetParent);

export function WeekCalendar({ days, hours, hourPx, blocks }: { days: Day[]; hours: string[]; hourPx: number; blocks: CalendarBlock[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  // The phone's day: the latest with time in a week still running, else the first.
  const [day, setDay] = useState(() => Math.max(0, days.some((d) => d.today) ? days.findLastIndex((d) => d.total) : days.findIndex((d) => d.total)));
  if (open !== null && open !== shown) setShown(open);
  const block = blocks.find((b) => b.id === shown);
  const toggle = (id: string) => setOpen(open === id ? null : id);
  const rows = blocks.filter((b) => b.day === day);
  return (
    <>
      <div className="week-phone">
        <div className="week-chips">
          {days.map((d, i) => (
            <button key={d.date} type="button" className={`week-chip${d.today ? " today" : ""}`} aria-pressed={i === day} onClick={() => setDay(i)}>
              <span>{d.name} {d.n}</span>
              <b>{d.total ?? hrs(0)}</b>
            </button>
          ))}
        </div>
        {rows.length ? (
          <div className="week-list">
            {rows.map((b) => (
              <button key={b.id} type="button" className="week-row" data-tone={b.tone} data-hour={b.id} aria-expanded={open === b.id} onClick={() => toggle(b.id)}>
                <span className="week-row-at">{b.at}</span>
                <span className="week-row-mark" />
                <b>{b.tone === "none" ? `${b.label}, needs a project` : b.label}</b>
                <span className="week-row-length">{b.length}</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="quiet-line">Nothing recorded.</p>
        )}
      </div>
      <div className="week" role="region" aria-label="Week calendar" tabIndex={0} style={{ gridTemplateColumns: `56px ${days.map((d) => (d.total ? "minmax(0, 1fr)" : "64px")).join(" ")}` }}>
        <div />
        {days.map((d) => (
          <div key={d.date} className={`week-day${d.today ? " today" : ""}`}>
            <span>{d.name}</span>
            <span className="week-date">
              <b>{d.n}</b>
              {d.total && <small>{d.total}</small>}
            </span>
          </div>
        ))}
        <div>
          {hours.map((h) => <div key={h} className="week-hour" style={{ height: hourPx }}>{h}</div>)}
        </div>
        {days.map((d, i) => (
          <div key={d.date} className="week-col" style={{ height: hours.length * hourPx }}>
            {blocks.filter((b) => b.day === i).map((b) => (
              <button
                key={b.id}
                type="button"
                className="week-block"
                data-tone={b.tone}
                data-hour={b.id}
                aria-expanded={open === b.id}
                title={`${b.label} · ${b.when}`}
                style={{ top: b.top, height: b.height }}
                onClick={() => toggle(b.id)}
              >
                <b>{b.tone === "none" ? `${b.label}, needs a project` : b.label}</b>
                {b.tall && <small>{b.length}</small>}
              </button>
            ))}
          </div>
        ))}
      </div>
      {block && <HourCard key={block.id} b={block} closing={open === null} onClose={() => setOpen(null)} onClosed={() => setShown(null)} />}
    </>
  );
}

function HourCard({ b, closing, onClose, onClosed }: { b: CalendarBlock; closing: boolean; onClose: () => void; onClosed: () => void }) {
  const card = useRef<HTMLDivElement>(null);
  const opened = useRef(0);
  const [sheet, setSheet] = useState(() => matchMedia(PHONE).matches);

  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    const phone = matchMedia(PHONE);
    const place = () => {
      setSheet(phone.matches);
      const a = blockOf(b.id)?.getBoundingClientRect();
      if (phone.matches || !a) return el.removeAttribute("style");
      // The whole window is the card's room: it may cover the side panel, never its own block.
      const p = placeBeside(a, { width: el.offsetWidth, height: el.offsetHeight }, { left: 0, top: 0, width: innerWidth, height: innerHeight });
      const y = Math.min(Math.max(a.top + a.height / 2 - p.top, 0), el.offsetHeight);
      const x = Math.min(Math.max(a.left + a.width / 2 - p.left, 0), el.offsetWidth);
      el.style.left = `${p.left}px`;
      el.style.top = `${p.top}px`;
      el.style.maxHeight = `${p.maxHeight}px`;
      el.style.transformOrigin = p.from === "left" ? `0 ${y}px` : p.from === "right" ? `100% ${y}px` : p.from === "top" ? `${x}px 0` : `${x}px 100%`;
    };
    place();
    const resized = new ResizeObserver(place);
    resized.observe(el);
    addEventListener("scroll", place, true);
    addEventListener("resize", place);
    phone.addEventListener("change", place);
    return () => {
      resized.disconnect();
      removeEventListener("scroll", place, true);
      removeEventListener("resize", place);
      phone.removeEventListener("change", place);
    };
  }, [b.id]);

  useEffect(() => {
    opened.current = performance.now();
    card.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (closing) return;
    const onClick = (e: MouseEvent) => {
      const t = e.target as Element;
      if (e.timeStamp < opened.current || (card.current && e.composedPath().includes(card.current)) || t.closest("[data-hour]")) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      onClose();
      blockOf(b.id)?.focus();
    };
    addEventListener("click", onClick);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("click", onClick);
      removeEventListener("keydown", onKey);
    };
  });

  const total = b.parts.reduce((s, p) => s + p.seconds, 0);
  return createPortal(
    <>
      {sheet && <div className="hour-scrim" data-closing={closing || undefined} />}
      <div
        ref={card}
        className="hour-card"
        role="dialog"
        aria-label={b.label}
        tabIndex={-1}
        data-sheet={sheet || undefined}
        data-closing={closing || undefined}
        inert={closing}
        onAnimationEnd={(e) => closing && e.target === e.currentTarget && onClosed()}
      >
        {sheet && <span className="hour-card-grabber" aria-hidden="true" />}
        <div className="hour-card-head">
          {b.parts[0] && <AppIcon app={b.parts[0].app} />}
          <span className="hour-card-when">{b.when}</span>
          <button
            type="button"
            className="hour-card-close"
            aria-label="Close"
            title="Close"
            onClick={() => {
              onClose();
              blockOf(b.id)?.focus();
            }}
          >
            <Icon name="x" />
          </button>
        </div>
        <div>
          <h2 className="hour-card-title">{b.label}</h2>
          <p className="hour-card-work">
            <span className="tone-dot" data-tone={b.tone} />
            {b.work}
          </p>
        </div>
        {b.summary && <p className="hour-card-lede">{b.summary}</p>}
        {b.parts.length > 1 && total > 0 && (
          <div className="hour-card-split" aria-hidden="true">
            {b.parts.map((p, i) => <span key={i} data-part={Math.min(i, 2)} style={{ flexGrow: p.seconds }} />)}
          </div>
        )}
        <div className="hour-card-parts">
          {b.parts.map((p, i) => (
            <div key={i} className="hour-card-part">
              <AppIcon app={p.app} />
              <span className="hour-card-part-text">
                <span>{p.title}</span>
                <small>{p.where}</small>
              </span>
              <span className="hour-card-part-length">{p.length}</span>
            </div>
          ))}
        </div>
        <div className="hour-card-actions">
          <Link className="btn small secondary" href={b.ask}>Ask about this</Link>
        </div>
      </div>
    </>,
    document.body,
  );
}
