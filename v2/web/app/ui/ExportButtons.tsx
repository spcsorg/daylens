"use client";

import { useState } from "react";
import { Icon } from "./Icon";
import { ToastView, useToast } from "./controls";

/** Downloads of the table on screen, with the same filters. A failed export says so instead of saving an error page. */
export function ExportButtons({ table, params, disabled }: { table: "people" | "timesheets" | "attendance" | "audit"; params: Record<string, string | undefined>; disabled?: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, notify] = useToast();
  const query = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1]));

  const save = async (format: "xlsx" | "csv" | "pdf", sheet?: "summary") => {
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

  return (
    <>
      <button type="button" className="btn secondary small" disabled={disabled || !!busy} aria-busy={busy === "xlsx"} onClick={() => save("xlsx")}>
        <Icon name="download" />
        Excel
      </button>
      <button type="button" className="btn quiet small" disabled={disabled || !!busy} aria-busy={busy === "csv"} onClick={() => save("csv")}>
        {table === "timesheets" ? "CSV lines" : "CSV"}
      </button>
      {table === "timesheets" && (
        <>
          <button type="button" className="btn quiet small" disabled={disabled || !!busy} aria-busy={busy === "summary"} onClick={() => save("csv", "summary")}>
            CSV summary
          </button>
          <button type="button" className="btn quiet small" disabled={disabled || !!busy} aria-busy={busy === "pdf"} onClick={() => save("pdf")}>
            PDF
          </button>
        </>
      )}
      <ToastView toast={toast} />
    </>
  );
}
