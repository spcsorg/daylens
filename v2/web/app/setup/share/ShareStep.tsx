"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { Setup } from "@/lib/data/setup";
import { longDate, weekdayName } from "@/lib/format";
import { CopyButton } from "../../ui/CopyButton";
import { ToastView, useToast } from "../../ui/controls";
import { Icon } from "../../ui/Icon";
import { finish, firstDay } from "../actions";
import { STEPS } from "../steps";
import { PaperCalendar } from "./PaperCalendar";

const first = (name: string) => name.split(" ")[0]!;
/** Monday to Sunday by number; past 7 it's the week after. */
const weekday = (n: number) => weekdayName(`2026-06-0${((n - 1) % 7) + 1}`);

export function invitation({ day, link, dueDay, from }: { day: string; link: string; dueDay: number; from: string }) {
  return `Hi all,

We start using Daylens on ${longDate(day)}. It fills in your timesheet from the work you do on your computer.

On your work computer, open ${link}, sign in with your work email, and download Daylens.

You can fix anything, and you send your own week on ${weekday(dueDay)}s.

${first(from)}`;
}

export function ShareStep({ data, today, suggested, link }: { data: Setup; today: string; suggested: string; link: string }) {
  const router = useRouter();
  const [saved, setSaved] = useState(data.firstDay);
  const [day, setDay] = useState(data.firstDay ?? suggested);
  const [edited, setEdited] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [done, setDone] = useState(false);
  const [busy, start] = useTransition();
  const [toast, notify] = useToast();
  const message = edited ?? invitation({ day, link, dueDay: data.dueDay, from: data.you });

  const pick = (next: string) => {
    const before = day;
    setDay(next);
    // Words the owner has changed stay theirs; only the day in them moves.
    setEdited((words) => words?.replaceAll(longDate(before), longDate(next)) ?? null);
    start(async () => {
      const r = await firstDay(next);
      if (r.ok) return setSaved(next);
      setDay(before);
      setEdited((words) => words?.replaceAll(longDate(next), longDate(before)) ?? null);
      notify({ text: r.message, error: true });
    });
  };
  const carryOn = () => start(async () => {
    const kept = saved === day ? { ok: true as const } : await firstDay(day);
    const r = kept.ok ? await finish("share") : kept;
    if (r.ok) setDone(true);
    else notify({ text: r.message, error: true });
  });

  if (done) return (
    <section className="setup-end">
      <h1>You’re welcome, {first(data.you)}.</h1>
      <p>{data.firm} is ready for {longDate(day)}.</p>
      <button type="button" className="btn primary" autoFocus onClick={() => router.push("/overview")}>Open Daylens</button>
    </section>
  );
  return (
    <>
      <div className="setup-left">
        <span role="img" aria-label="Daylens" className="login-logo" />
        <div className="wl-spacer" />
        <div className="wl-content">
          <div className="wl-heading">
            <h1>Share this link with your team</h1>
            <p>They sign in, download Daylens and start.</p>
          </div>
          <div className="setup-link">
            <b>{link.replace(/^https?:\/\//, "")}</b>
            <CopyButton text={link} className={`btn ${copied ? "secondary" : "primary"}`} onCopied={() => setCopied(true)}>Copy link</CopyButton>
          </div>
          <div className="setup-day"><span>First day</span><b aria-live="polite">{longDate(day)}</b></div>
          <button type="button" className="setup-more" aria-expanded={writing} onClick={() => setWriting(!writing)}>
            Copy a message with it
            <Icon name={writing ? "chevron-down" : "chevron-right"} />
          </button>
          {writing && (
            <div className="setup-message">
              <textarea className="field" aria-label="Message to your team" rows={12} value={message} onChange={(e) => setEdited(e.target.value)} />
              <CopyButton text={message} className="btn secondary" onCopied={() => setCopied(true)}>Copy message</CopyButton>
            </div>
          )}
          {copied && <button type="button" className="btn primary setup-on" aria-busy={busy} disabled={busy} onClick={carryOn}>Continue</button>}
        </div>
        <div className="wl-spacer" />
        <footer className="setup-foot">
          <div className="wl-steps" role="img" aria-label={`Step ${STEPS.length} of ${STEPS.length}`}>
            {STEPS.map((x) => <span key={x} className={x === "share" ? "on" : undefined} />)}
          </div>
          <button type="button" className="btn quiet small" onClick={() => router.push("/setup/people")}>Back</button>
        </footer>
      </div>
      <div className="setup-calendar"><PaperCalendar value={day} today={today} workingDays={data.workingDays} onPick={pick} /></div>
      <ToastView toast={toast} />
    </>
  );
}
