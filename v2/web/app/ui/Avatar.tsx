"use client";

import { createContext, useContext, useState, type HTMLAttributes, type ReactNode } from "react";
import { initials } from "@/lib/format";

const Saved = createContext<Record<string, number>>({});

/** Tells the pages inside who has a photo. */
export function Photos({ saved, children }: { saved: Record<string, number>; children?: ReactNode }) {
  return <Saved value={saved}>{children}</Saved>;
}

/** Someone's photo, or their initials when there's none. */
export function Avatar({ id, name, className = "", ...rest }: { id: string; name: string } & HTMLAttributes<HTMLSpanElement>) {
  const saved = useContext(Saved)[id];
  const [failed, setFailed] = useState(false);
  return (
    <span className={`avatar ${className}`.trim()} {...rest}>
      {/* eslint-disable-next-line @next/next/no-img-element -- next/image would keep a copy of a private photo on the server. */}
      {saved && !failed ? <img src={`/photos/${id}?v=${saved}`} alt="" loading="lazy" onError={() => setFailed(true)} /> : initials(name)}
    </span>
  );
}
