"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { startTransition, useOptimistic, useEffect, useRef, useState, type ReactNode } from "react";
import { roleLabel, type Role } from "@/lib/domain/model";
import { Avatar } from "./Avatar";
import { Icon, type IconName } from "./Icon";

type Item = { href: string; label: string; icon: IconName };

/** The phone top bar's title for pages the sidebar doesn't list. */
const TITLES: [string, string][] = [
  ["/clients/summary", "Client summary"],
  ["/settings", "Settings"],
];

/** Kept while the app is open: My week has its own layout, so going there mounts the sidebar again. */
let wasCollapsed = false;

const inside = (path: string, href: string) => path === href || path.startsWith(href + "/");

export function Sidebar({
  org,
  admin,
  waiting,
  pages,
  signOut,
}: {
  org: string;
  waiting: number | null;
  admin: { id: string; name: string; role: Role; scope: string[] | null };
  /** What their access opens, from lib/pages.ts. */
  pages: string[];
  signOut: ReactNode;
}) {
  const path = usePathname();
  const [destination, navigate] = useOptimistic(path);
  const [collapsed, setCollapsed] = useState(wasCollapsed);
  const [sheet, setSheet] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const rail = useRef<HTMLElement>(null);
  useEffect(() => {
    function settings(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key !== "," || !event.ctrlKey || event.altKey || event.shiftKey || document.querySelector('[aria-modal="true"], dialog[open]')) return;
      event.preventDefault();
      // Through the link, so My week can ask about unsaved entries as it does for any other.
      menu.current?.querySelector<HTMLAnchorElement>('a[href="/settings"]')?.click();
    }
    window.addEventListener("keydown", settings);
    return () => window.removeEventListener("keydown", settings);
  }, []);
  useEffect(() => {
    if (!sheet) return;
    const back = opener.current;
    rail.current?.querySelector<HTMLElement>("a, button")?.focus();
    const close = (e: KeyboardEvent) => e.key === "Escape" && setSheet(false);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("keydown", close);
      back?.focus();
    };
  }, [sheet]);

  const top = admin.scope ? "Team" : "Firm";
  const all: (Item | null)[] = [
    { href: "/overview", label: top, icon: "grid" },
    { href: "/roster", label: "Staff and weeks", icon: "people" },
    { href: "/totals", label: "Team totals", icon: "grid" },
    { href: "/my-week", label: "My week", icon: "columns" },
    { href: "/attendance", label: "Attendance and leave", icon: "clipboard" },
    { href: "/people", label: "People report", icon: "chart" },
    null,
    { href: "/directory", label: "People", icon: "people" },
    { href: "/clients", label: "Clients", icon: "briefcase" },
    { href: "/team", label: "Your team", icon: "people" },
    { href: "/timesheets", label: "Approvals", icon: "approvals" },
    { href: "/reports", label: "Reports", icon: "chart" },
    { href: "/intelligence", label: "Intelligence", icon: "ask" },
  ];
  const items = all.filter((x) => !x || pages.includes(x.href)).filter((x, i, kept) => x || i < kept.length - 1);
  const current = items.find((x) => x && inside(path, x.href));
  const selectedItem = items.find((x) => x && inside(destination, x.href));
  const title = TITLES.find(([href]) => inside(path, href))?.[1] ?? current?.label ?? top;

  const nav = (href: string, label: string, icon: IconName, selected: boolean, count?: number | null) => {
    const settings = href === "/settings";
    return (
      <Link key={href} className="nav" href={href} prefetch={false} onNavigate={() => startTransition(() => navigate(href))} aria-current={selected ? "page" : undefined} title={collapsed ? label : undefined}
        aria-keyshortcuts={settings ? "Control+," : undefined} onClick={() => { menu.current?.hidePopover(); setSheet(false); }}>
        <Icon name={icon} />
        <span>{label}</span>
        {!!count && <span className="count" aria-label={`${count} waiting`}>{count}</span>}
        {settings && <kbd aria-hidden="true">Ctrl+,</kbd>}
      </Link>
    );
  };
  const avatar = <Avatar id={admin.id} name={admin.name} />;
  return (
    <>
      <header className="topbar">
        <button type="button" ref={opener} className="icon-btn" aria-label="Menu" aria-expanded={sheet} aria-controls="rail" onClick={() => setSheet(true)}>
          <Icon name="menu" size={20} />
        </button>
        <span className="topbar-title">{title}</span>
        <button type="button" className="topbar-me" popoverTarget="rail-menu" aria-label="Profile and settings">{avatar}</button>
      </header>
      {sheet && <div className="rail-scrim" aria-hidden="true" onClick={() => setSheet(false)} />}
      <nav id="rail" ref={rail} className="sidebar" aria-label="Daylens" data-collapsed={collapsed} data-open={sheet}>
        <div className="rail-brand">
          <span className="rail-logo" aria-hidden="true" />
          <span>Daylens</span>
          <button type="button" className="icon-btn rail-collapse" aria-expanded={!collapsed} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => setCollapsed((wasCollapsed = !collapsed))}>
            <Icon name="sidebar" />
          </button>
        </div>
        <div className="rail-links">
          {items.map((x, i) => (x ? nav(x.href, x.label, x.icon, x === selectedItem, x.href === "/timesheets" ? waiting : undefined) : <hr key={i} />))}
        </div>
        <button type="button" className="admin" popoverTarget="rail-menu" aria-label="Profile and settings" title={admin.name}>
          {avatar}
          <span className="grow"><b>{admin.name}</b><small>{org}</small></span>
          <Icon name="chevrons" />
        </button>
      </nav>
      <div popover="auto" ref={menu} id="rail-menu">
        <div className="rail-user">
          <b>{admin.name}</b>
          <small>{org} · {roleLabel(admin.role)} · {admin.scope ? admin.scope.join(", ") || "Totals only" : "Whole firm"}</small>
        </div>
        {pages.includes("/people") && nav("/how-it-works", "How Daylens works", "info", false)}
        {nav("/help", "Help", "ask", false)}
        {pages.includes("/settings") && nav("/settings", "Settings", "settings", inside(path, "/settings"))}
        <hr />
        {signOut}
      </div>
    </>
  );
}
