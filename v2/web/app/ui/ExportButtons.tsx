"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "./Icon";
import { ToastView, useToast } from "./controls";

type Format = "xlsx" | "csv" | "pdf";

/**
 * One Export button that discloses a list of formats for the table on screen, with the same filters. Escape closes the list
 * and returns focus to the button. A failed export says so instead of saving an error page.
 */
export function ExportButtons({ table, params, disabled }: { table: "people" | "timesheets" | "attendance" | "audit" | "totals"; params: Record<string, string | undefined>; disabled?: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useId();
  const [toast, notify] = useToast();
  const query = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1]));

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const save = async (format: Format, sheet?: "summary") => {
    setOpen(false);
    setBusy(sheet ?? format);
    try {
      query.set("format", format);
      if (sheet) query.set("sheet", sheet);
      else query.delete("sheet");
      const res = await fetch(`/export/${table}?${query}`);
      if (!res.ok) {
        const message = res.headers.get("content-type")?.startsWith("text/plain") ? await res.text() : "";
        const text = /^Couldn’t export[.:] [^<>\r\n]+$/.test(message) ? message : "Couldn’t export: the file didn’t build. Try again.";
        return notify({ text, error: true });
      }
      if (!res.headers.get("content-disposition")?.startsWith("attachment;")) return notify({ text: "Couldn’t export. Check your sign-in and try again.", error: true });
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? `${table}.${format}`;
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement("a"), { href: url, download: name });
      a.click();
      URL.revokeObjectURL(url);
      notify({ text: `Saved ${name}` });
    } catch {
      notify({ text: "Couldn’t export: Daylens didn’t answer. Try again.", error: true });
    } finally {
      setBusy(null);
    }
  };

  const choices: [string, Format, "summary"?][] = table === "timesheets"
    ? [["Excel", "xlsx"], ["CSV lines", "csv"], ["CSV summary", "csv", "summary"], ["PDF", "pdf"]]
    : [["Excel", "xlsx"], ["CSV", "csv"]];
  return (
    <div className="filter-wrap" ref={ref}>
      <button ref={button} type="button" className="btn secondary small" disabled={disabled || !!busy} aria-busy={!!busy} aria-expanded={open} aria-controls={list} onClick={() => setOpen(!open)}>
        <Icon name="download" />
        Export
      </button>
      <ul id={list} className="popover export-menu" hidden={!open}>
        {choices.map(([label, format, sheet]) => (
          <li key={label}>
            <button type="button" className="menu-item" onClick={() => save(format, sheet)}>
              {label}
            </button>
          </li>
        ))}
      </ul>
      <ToastView toast={toast} />
    </div>
  );
}
