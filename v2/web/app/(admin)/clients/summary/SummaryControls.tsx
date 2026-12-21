"use client";

import { useRef } from "react";
import type { ClientOption } from "@/lib/data/client-summary";
import { ToastView, useToast } from "../../../ui/controls";
import { Icon } from "../../../ui/Icon";

/** Copies the summary as words for a bill. Success pulses the button; a refused clipboard says so. */
export function CopyText({ text }: { text: string }) {
  const button = useRef<HTMLButtonElement>(null);
  const [toast, notify] = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      const b = button.current!;
      b.classList.remove("pulse");
      void b.offsetWidth;
      b.classList.add("pulse");
    } catch {
      notify({ text: "Couldn’t copy. Your browser blocked the clipboard.", error: true });
    }
  };
  return (
    <>
      <button ref={button} type="button" className="btn small secondary" onClick={copy}>
        <Icon name="doc" />
        Copy as text
      </button>
      <ToastView toast={toast} />
    </>
  );
}

/** The client and dates, applied as soon as one changes. */
export function RangeForm({ client, options, from, to }: { client?: string; options: ClientOption[]; from: string; to: string }) {
  return (
    <form className="summary-range" action="/clients/summary" aria-label="Client and dates" onChange={(e) => e.currentTarget.requestSubmit()}>
      <select className="field small" name="client" aria-label="Client" defaultValue={client}>
        {options.map((c) => <option key={c.id} value={c.id}>{c.name}{c.archived ? " (archived)" : ""}</option>)}
      </select>
      <label className="date-field">
        <Icon name="calendar" />
        <input className="field small" type="date" name="from" aria-label="From" defaultValue={from} required />
      </label>
      <span className="muted">to</span>
      <label className="date-field">
        <Icon name="calendar" />
        <input className="field small" type="date" name="to" aria-label="To" defaultValue={to} required />
      </label>
    </form>
  );
}
