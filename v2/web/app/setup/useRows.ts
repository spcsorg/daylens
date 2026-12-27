"use client";

import { useState } from "react";

type Saved = { ok: true; id?: string } | { ok: false; message: string };

/** A list that saves as it's edited: a change shows at once, and goes back with the reason under its row if Daylens refuses it. */
export function useRows<T extends { id: string }>(initial: T[]) {
  const [rows, setRows] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const patch = (id: string, changes: (row: T) => Partial<T>) => setRows((all) => all.map((r) => (r.id === id ? { ...r, ...changes(r) } : r)));
  async function save(row: T, changes: Partial<T>, call: () => Promise<Saved>): Promise<Saved> {
    patch(row.id, () => changes);
    setErrors((e) => ({ ...e, [row.id]: "" }));
    const r = await call().catch((): Saved => ({ ok: false, message: "We couldn’t save that. Check your connection and try again." }));
    if (!r.ok) {
      patch(row.id, () => Object.fromEntries(Object.keys(changes).map((k) => [k, row[k as keyof T]])) as Partial<T>);
      setErrors((e) => ({ ...e, [row.id]: r.message }));
    }
    return r;
  }
  return { rows, errors, patch, save, remove: (id: string) => setRows((all) => all.filter((r) => r.id !== id)) };
}
