"use client";

import { useEffect, useState } from "react";

const kept = new Map<string, unknown>();

export const forget = (key: string) => kept.delete(key);

/** State that's still there after going to another page and back, so a list nobody has added yet isn't lost. Reloading clears it. */
export function useKept<T>(key: string, first: T) {
  const [value, setValue] = useState(() => (kept.has(key) ? (kept.get(key) as T) : first));
  useEffect(() => {
    kept.set(key, value);
  }, [key, value]);
  return [value, setValue] as const;
}
