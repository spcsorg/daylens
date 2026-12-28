"use client";

import { useEffect, useRef, useState } from "react";
import { Avatar } from "../../ui/Avatar";
import { cardPose, DWELL_MS, INTENT_MS, LINGER_MS, type FolderState } from "../../../../app/renderer/src/screens/today/folderPose";

const SHUT: FolderState = { active: false, open: false, raised: null };
const MOST = 4;
// The same outline as a day's folder in the desktop app: a lip along the top, higher at the right.
const BACK = "M0 .0748Q0 0 .0627 0H.3351C.406 0 .3924 .085 .4768 .085H.9401Q1 .085 1 .1633V.9252Q1 1 .9401 1H.0599Q0 1 0 .9252Z";
const FACE = "M0 .2136Q0 .1019 .0627 .1019H.4169C.4959 .1019 .4823 0 .5668 0H.9373Q1 0 1 .1117V.8835Q1 1 .9373 1H.0627Q0 1 0 .8835Z";
const u = (n: number) => `calc(${n} * var(--u))`;

/** A team as a folder of its clients. Resting on it or pressing it fans three of them out, and one under the pointer lifts. */
export function TeamFolder({ name, tone, clients, people }: { name: string; tone: number; clients: string[]; people: { id: string; name: string }[] }) {
  const [s, setS] = useState(SHUT);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const later = (next: FolderState, ms: number) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setS(next), ms);
  };
  const cards = clients.slice(0, 3).reverse();
  const count = `${clients.length} ${clients.length === 1 ? "client" : "clients"}`;
  return (
    <div
      className="folder"
      data-tone={tone}
      data-open={s.open}
      onPointerEnter={(e) => {
        if (e.pointerType === "touch") return;
        clearTimeout(timer.current);
        if (s.open) return setS({ ...s, active: true });
        timer.current = window.setTimeout(() => {
          setS({ ...SHUT, active: true });
          later({ active: true, open: true, raised: null }, DWELL_MS - INTENT_MS);
        }, INTENT_MS);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === "touch") return;
        setS((now) => ({ ...now, active: false, raised: null }));
        later(SHUT, LINGER_MS);
      }}
    >
      <svg width="0" height="0" aria-hidden="true">
        <clipPath id="folder-back" clipPathUnits="objectBoundingBox"><path d={BACK} /></clipPath>
        <clipPath id="folder-face" clipPathUnits="objectBoundingBox"><path d={FACE} /></clipPath>
      </svg>
      <div className="folder-back" />
      <div className="folder-cards" aria-hidden="true">
        {cards.map((client, i) => {
          const [x, y, deg, k] = cardPose(i, cards.length, s);
          return (
            <span
              key={client}
              style={{ zIndex: s.raised === i ? 10 : i, transform: `translate(${u(x)}, ${u(y)}) rotate(${deg}deg) scale(${k})`, animationDelay: `${i * 90 + tone * 60}ms` }}
              onPointerEnter={() => s.open && setS({ ...s, raised: i })}
              onPointerLeave={() => setS((now) => (now.raised === i ? { ...now, raised: null } : now))}
            >
              {client}
            </span>
          );
        })}
      </div>
      <button
        type="button"
        className="folder-face"
        aria-expanded={s.open}
        aria-label={`${name}, ${count}, ${people.length} ${people.length === 1 ? "person" : "people"}`}
        onClick={() => {
          clearTimeout(timer.current);
          setS(s.open ? SHUT : { active: true, open: true, raised: null });
        }}
        onBlur={() => setS(SHUT)}
      >
        <b>{name}</b>
        <span>{count}</span>
        <span className="folder-people">
          {people.slice(0, MOST).map((p) => <Avatar key={p.id} id={p.id} name={p.name} />)}
          {people.length > MOST && <span className="avatar">+{people.length - MOST}</span>}
        </span>
      </button>
    </div>
  );
}
