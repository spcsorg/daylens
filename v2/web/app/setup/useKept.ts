"use client";

import { useEffect, useState } from "react";

const kept = new Map<string, unknown>();

const pending = new Set<string>();
const warn = (event: BeforeUnloadEvent) => event.preventDefault();

function watch(key: string, unsaved: boolean) {
  if (unsaved) pending.add(key);
  else pending.delete(key);
  if (pending.size) window.addEventListener("beforeunload", warn);
  else window.removeEventListener("beforeunload", warn);
}

export function forget(key: string) {
  kept.delete(key);
  watch(key, false);
}

/** State that's still there after going to another page and back, so a list nobody has added yet isn't lost. Reloading clears it. */
export function useKept<T>(key: string, first: T, warnIf?: (value: T) => boolean) {
  const [value, setValue] = useState(() => (kept.has(key) ? (kept.get(key) as T) : first));
  const unsaved = warnIf?.(value);
  useEffect(() => {
    kept.set(key, value);
    watch(key, !!unsaved);
  }, [key, value, unsaved]);
  return [value, setValue] as const;
}
