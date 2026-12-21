"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { ToastView, useToast } from "./controls";

type Format = "xlsx" | "csv" | "pdf";

/** One Export button with a menu of formats for the table on screen, with the same filters. A failed export says so instead of saving an error page. */
export function ExportButtons({ table, params, disabled }: { table: "people" | "timesheets" | "attendance" | "audit"; params: Record<string, string | undefined>; disabled?: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const [toast, notify] = useToast();
  const query = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1]));

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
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
      if (!res.ok) throw new Error((await res.text()) || "Couldn’t export: the file didn’t build. Try again.");
      if (!res.headers.get("content-disposition")?.startsWith("attachment;")) throw new Error("Couldn’t export. Check your sign-in and try again.");
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? `${table}.${format}`;
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement("a"), { href: url, download: name });
      a.click();
      URL.revokeObjectURL(url);
      notify({ text: `Saved ${name}` });
    } catch (e) {
      notify({ text: e instanceof TypeError ? "Couldn’t export: Daylens didn’t answer. Try again." : (e as Error).message, error: true });
    } finally {
      setBusy(null);
    }
  };

  const choices: [string, Format, "summary"?][] = table === "timesheets"
    ? [["Excel", "xlsx"], ["CSV lines", "csv"], ["CSV summary", "csv", "summary"], ["PDF", "pdf"]]
    : [["Excel", "xlsx"], ["CSV", "csv"]];
  return (
    <div className="filter-wrap" ref={ref}>
      <button type="button" className="btn secondary small" disabled={disabled || !!busy} aria-busy={!!busy} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="download" />
        Export
      </button>
      {open && (
        <div className="popover export-menu" role="menu">
          {choices.map(([label, format, sheet]) => (
            <button key={label} type="button" className="menu-item" role="menuitem" onClick={() => save(format, sheet)}>
              {label}
            </button>
          ))}
        </div>
      )}
      <ToastView toast={toast} />
    </div>
  );
}
