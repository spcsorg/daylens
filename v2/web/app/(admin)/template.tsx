import type { ReactNode } from "react";

/** A template mounts again on every page change, so each page fades in while the sidebar stays put. */
export default function PageChange({ children }: { children: ReactNode }) {
  return <div className="page">{children}</div>;
}
