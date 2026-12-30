"use client";

import { useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { addDays, isoWeekday } from "@/lib/domain/time";
import { longDate, monthName } from "@/lib/format";
import { Icon } from "../../ui/Icon";

const step = (month: string, by: number) => {
  const n = Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1 + by;
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
};

export function daysOf(month: string) {
  const first = `${month}-01`;
  const out: string[] = [];
  for (let d = first; d.startsWith(month); d = addDays(d, 1)) out.push(d);
  return { days: out, blanks: isoWeekday(first) - 1 };
}

/** How far up its own height the corner has to be pulled before letting go turns the page. */
const TURNS_AT = 0.27;

type Turning = { month: string; way: "on" | "back"; from: number };

/** A month on a pad hanging from its rings. The arrows, or pulling the corner up, turn the page over them. */
export function PaperCalendar({ value, today, workingDays, onPick }: { value: string; today: string; workingDays: number[]; onPick?: (date: string) => void }) {
  const [month, setMonth] = useState(value.slice(0, 7));
  const [turning, setTurning] = useState<Turning | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const pull = useRef<{ y: number; share: number; moved: boolean } | null>(null);
  const earliest = today.slice(0, 7);

  const turn = (way: "on" | "back", from = 0) => {
    if (turning || (way === "back" && month <= earliest)) return;
    const next = step(month, way === "on" ? 1 : -1);
    setTurning({ month: way === "on" ? month : next, way, from });
    // Going back, the page on the pad stays until the older one has fallen over it.
    if (way === "on") setMonth(next);
  };
  const settle = () => {
    if (turning?.way === "back") setMonth(turning.month);
    setTurning(null);
  };
  const lift = (share: number) => page.current!.style.setProperty("--pull", `${Math.max(0, Math.min(1, share)) * 110}deg`);
  const held = {
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      if (turning) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      pull.current = { y: e.clientY, share: 0, moved: false };
    },
    onPointerMove: (e: PointerEvent<HTMLButtonElement>) => {
      const p = pull.current;
      if (!p) return;
      p.share = (p.y - e.clientY) / page.current!.offsetHeight;
      if (Math.abs(p.y - e.clientY) > 4) p.moved = true;
      if (!p.moved) return;
      page.current!.dataset.held = "true";
      lift(p.share);
    },
    onPointerUp: () => {
      const p = pull.current;
      pull.current = null;
      delete page.current!.dataset.held;
      if (!p) return;
      lift(0);
      if (!p.moved) turn("on");
      else if (p.share > TURNS_AT) turn("on", Math.min(1, p.share) * 110);
    },
    onPointerCancel: () => {
      pull.current = null;
      delete page.current!.dataset.held;
      lift(0);
    },
    // The pointer has turned it already; a click without one is the keyboard's.
    onClick: (e: { detail: number }) => { if (e.detail === 0) turn("on"); },
  };

  const sheet = (m: string) => {
    const { days, blanks } = daysOf(m);
    return (
      <>
        <div className="paper-head"><b aria-live="polite">{monthName(`${m}-01`)} {m.slice(0, 4)}</b></div>
        <div className="paper-days">
          {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => <span key={i} aria-hidden="true">{d}</span>)}
          {days.map((d, i) => (
            <button
              key={d}
              type="button"
              style={i === 0 ? { gridColumnStart: blanks + 1 } : undefined}
              data-off={!workingDays.includes(isoWeekday(d))}
              aria-label={longDate(d)}
              aria-pressed={d === value}
              disabled={!onPick || d < today}
              onClick={() => onPick?.(d)}
            >
              {Number(d.slice(8))}
            </button>
          ))}
        </div>
      </>
    );
  };

  return (
    <div className="paper" role="group" aria-label="First day">
      <div className="paper-under" aria-hidden="true" inert>{sheet(step(month, 1))}</div>
      <div className="paper-page" ref={page}>
        {sheet(month)}
        <button type="button" className="paper-corner" aria-label="Next month" {...held} />
      </div>
      {turning && (
        <div
          key={`${turning.way}${turning.month}`}
          className="paper-page paper-turning"
          data-way={turning.way}
          style={{ "--from": `${turning.from}deg` } as CSSProperties}
          aria-hidden="true"
          inert
          onAnimationEnd={settle}
        >
          <div className="paper-front">{sheet(turning.month)}</div>
          <div className="paper-back" />
        </div>
      )}
      <div className="paper-rings" aria-hidden="true">{Array.from({ length: 12 }, (_, i) => <span key={i} />)}</div>
      <div className="paper-arrows">
        <button type="button" aria-label="Month before" disabled={month <= earliest} onClick={() => turn("back")}><Icon name="chevron-left" /></button>
        <button type="button" aria-label="Month after" onClick={() => turn("on")}><Icon name="chevron-right" /></button>
      </div>
    </div>
  );
}
