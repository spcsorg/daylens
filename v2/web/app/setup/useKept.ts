"use client";

import { useEffect, useState } from "react";

const kept = new Map<string, unknown>();

export const forget = (key: string) => kept.delete(key);

/** State that's still there after going to another page and back, so a list nobody has added yet isn't lost. Reloading clears it. */
export function useKept<T>(key: string, first: T, warnIf?: (value: T) => boolean) {
  const [value, setValue] = useState(() => (kept.has(key) ? (kept.get(key) as T) : first));
  const unsaved = warnIf?.(value);
  useEffect(() => {
    kept.set(key, value);
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (kept.has(key)) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [key, value, unsaved]);
  return [value, setValue] as const;
}
