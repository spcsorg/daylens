"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { Setup } from "@/lib/data/setup";
import { longDate } from "@/lib/format";
import { CopyButton } from "../../ui/CopyButton";
import { ToastView, useToast } from "../../ui/controls";
import { Icon } from "../../ui/Icon";
import { finish, firstDay } from "../actions";
import { Narrow, saveFailed } from "../SetupFrame";
import { PaperCalendar } from "./PaperCalendar";

const first = (name: string) => name.split(" ")[0]!;

export function invitation({ day, link, from }: { day: string; link: string; from: string }) {
  return `Hi all,

We start using Daylens on ${longDate(day)}. It fills in your timesheet from the work you do on your computer.

On your work computer, open ${link}, sign in with your work email, and download Daylens.

You can fix anything, and you send your own week.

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
  const message = edited ?? invitation({ day, link, from: data.you });

  const pick = (next: string) => {
    const before = day;
    setDay(next);
    // Words the owner has changed stay theirs; only the day in them moves.
    setEdited((words) => words?.replaceAll(longDate(before), longDate(next)) ?? null);
    start(async () => {
      const r = await firstDay(next).catch(saveFailed);
      if (r.ok) return setSaved(next);
      setDay(before);
      setEdited((words) => words?.replaceAll(longDate(next), longDate(before)) ?? null);
      notify({ text: r.message, error: true });
    });
  };
  const carryOn = () => start(async () => {
    if (saved !== day) {
      const kept = await firstDay(day).catch(saveFailed);
      if (!kept.ok) return notify({ text: kept.message, error: true });
      setSaved(day);
    }
    const r = await finish("share").catch(saveFailed);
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
      <Narrow step="share" foot={<button type="button" className="btn quiet small" onClick={() => router.push(data.checksAccess ? "/setup/access" : "/setup/people")}>Back</button>}>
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
      </Narrow>
      <div className="setup-calendar"><PaperCalendar value={day} today={today} workingDays={data.workingDays} onPick={pick} /></div>
      <ToastView toast={toast} />
    </>
  );
}
