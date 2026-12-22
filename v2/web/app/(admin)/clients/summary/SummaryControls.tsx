"use client";

import { useRef, type FocusEvent, type KeyboardEvent } from "react";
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

/** The client applies as soon as it changes; a date applies on Enter or when it loses focus, so typing one doesn't reload the page. */
export function RangeForm({ client, options, from, to }: { client?: string; options: ClientOption[]; from: string; to: string }) {
  const apply = (e: { currentTarget: HTMLInputElement | HTMLSelectElement }) => e.currentTarget.form?.requestSubmit();
  const date = {
    onBlur: (e: FocusEvent<HTMLInputElement>) => e.currentTarget.value && e.currentTarget.value !== e.currentTarget.defaultValue && apply(e),
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      apply(e);
    },
  };
  return (
    <form className="summary-range" action="/clients/summary" aria-label="Client and dates">
      <select className="field small" name="client" aria-label="Client" defaultValue={client} onChange={apply}>
        {options.map((c) => <option key={c.id} value={c.id}>{c.name}{c.archived ? " (archived)" : ""}</option>)}
      </select>
      <label className="date-field">
        <Icon name="calendar" />
        <input className="field small" type="date" name="from" aria-label="From" defaultValue={from} required {...date} />
      </label>
      <span className="muted">to</span>
      <label className="date-field">
        <Icon name="calendar" />
        <input className="field small" type="date" name="to" aria-label="To" defaultValue={to} required {...date} />
      </label>
    </form>
  );
}
