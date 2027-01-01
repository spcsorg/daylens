"use client";

import Link from "next/link";
import { startTransition, useOptimistic } from "react";
import { Icon } from "./Icon";

export function Segmented({ options }: { options: { label: string; href: string; current: boolean }[] }) {
  const [selected, select] = useOptimistic(options.find(o => o.current)?.href);
  return (
    <nav className="segmented">
      {options.map((o) => (
        <Link key={o.label} href={o.href} aria-current={selected === o.href} onNavigate={() => startTransition(() => select(o.href))}>
          {o.label}
        </Link>
      ))}
    </nav>
  );
}

export function Steps({ earlier, later, label }: { earlier: string; later: string | null; label?: string }) {
  const [pending, setPending] = useOptimistic<string | null>(null);
  const step = (href: string) => ({
    href,
    "aria-disabled": pending === href || undefined,
    onNavigate: (event: { preventDefault: () => void }) => {
      if (pending === href) event.preventDefault();
      else startTransition(() => setPending(href));
    },
  });
  return (
    <div className="toolbar">
      <Link className="icon-btn outline" {...step(earlier)} aria-label="Earlier">
        <Icon name="chevron-left" />
      </Link>
      {later ? (
        <Link className="icon-btn outline" {...step(later)} aria-label="Later">
          <Icon name="chevron-right" />
        </Link>
      ) : (
        <span className="icon-btn outline" aria-disabled="true" aria-label="Later">
          <Icon name="chevron-right" />
        </span>
      )}
      {label && <span className="subhead">{label}</span>}
    </div>
  );
}
