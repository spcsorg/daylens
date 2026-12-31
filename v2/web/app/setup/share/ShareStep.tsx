"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { Setup } from "@/lib/data/setup";
import { longDate } from "@/lib/format";
import { CopyButton } from "../../ui/CopyButton";
import { ToastView, useToast } from "../../ui/controls";
import { Icon } from "../../ui/Icon";
import { finish, firstDay } from "../actions";
import { Back, Narrow, saveFailed } from "../SetupFrame";
import { Fold } from "../Sheet";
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
  const [copied, setCopied] = useState(false);
  const [done, setDone] = useState(false);
  const [left, setLeft] = useState<string | null>(null);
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
      setSaved(null);
      setDay(before);
      setEdited(edited);
      notify({ text: r.message, error: true });
    });
  };
  const carryOn = () => start(async () => {
    setLeft(null);
    if (saved !== day) {
      const kept = await firstDay(day).catch(saveFailed);
      if (!kept.ok) return notify({ text: kept.message, error: true });
      setSaved(day);
    }
    const r = await finish("share").catch(saveFailed);
    if (r.ok) setDone(true);
    else if ("field" in r && r.field === "people") setLeft(r.message);
    else notify({ text: r.message, error: true });
  });

  if (done) return (
    <Narrow step="share">
      <section className="wl-content setup-end">
        <div className="wl-heading">
          <h1>You’re welcome, {first(data.you)}.</h1>
          <p>{data.firm} is ready for {longDate(day)}.</p>
        </div>
        <div className="wl-actions"><button type="button" className="btn primary wl-continue" autoFocus onClick={() => router.push("/overview")}>Open Daylens</button></div>
      </section>
    </Narrow>
  );
  return (
    <>
      <Narrow step="share">
        <div className="wl-content">
          <div className="wl-heading">
            <h1>Share this link with your team</h1>
            <p>They sign in, download Daylens and start.</p>
          </div>
          <div className="setup-sheet" inert={busy}>
            <div className="setup-row setup-link">
              <Icon name="link" size={20} />
              <b>{link.replace(/^https?:\/\//, "")}</b>
              {copied && <CopyButton text={link} className="btn quiet small">Copy</CopyButton>}
            </div>
            <Fold icon="calendar" title="First day" value={longDate(day)}>
              <PaperCalendar value={day} today={today} workingDays={data.workingDays} onPick={busy ? undefined : pick} />
            </Fold>
            <Fold icon="edit" title="Copy a message with it">
              <div className="setup-message">
                <textarea className="field" aria-label="Message to your team" rows={12} value={message} onChange={(e) => setEdited(e.target.value)} />
                <CopyButton text={message} className="btn secondary" onCopied={() => setCopied(true)}>Copy message</CopyButton>
              </div>
            </Fold>
          </div>
          {left && <p role="alert">{left} <Link href="/clients">Open Clients</Link></p>}
          <div className="wl-actions">
            <Back disabled={busy} onClick={() => router.push(data.checksAccess ? "/setup/access" : "/setup/people")} />
            {copied
              ? <button type="button" className="btn primary wl-continue" aria-busy={busy} disabled={busy} onClick={carryOn}>Continue</button>
              : <CopyButton text={link} className="btn primary wl-continue" onCopied={() => setCopied(true)}>Copy link</CopyButton>}
          </div>
        </div>
      </Narrow>
      <ToastView toast={toast} />
    </>
  );
}
