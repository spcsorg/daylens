"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { roleLabel, type Role } from "@/lib/domain/model";
import { initials } from "@/lib/format";
import { Icon, type IconName } from "./Icon";

export function Sidebar({
  org,
  admin,
  waiting,
  signOut,
}: {
  org: string;
  waiting: number;
  admin: { name: string; role: Role; scope: string[] | null };
  signOut: ReactNode;
}) {
  const path = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function settings(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key !== "," || !event.ctrlKey || event.altKey || event.shiftKey || document.querySelector('[aria-modal="true"], dialog[open]')) return;
      event.preventDefault();
      menu.current?.hidePopover();
      router.push("/settings");
    }
    window.addEventListener("keydown", settings);
    return () => window.removeEventListener("keydown", settings);
  }, [router]);

  const nav = (href: string, label: string, icon: IconName, count?: number) => {
    const current = path === href || path.startsWith(href + "/");
    const settings = href === "/settings";
    return (
      <Link className="nav" href={href} aria-current={current ? "page" : undefined} title={collapsed ? label : undefined}
        aria-keyshortcuts={settings ? "Control+," : undefined} onClick={() => menu.current?.hidePopover()}>
        <Icon name={icon} />
        <span>{label}</span>
        {!!count && <span className="count" aria-label={`${count} waiting`}>{count}</span>}
        {settings && <kbd aria-hidden="true">Ctrl+,</kbd>}
      </Link>
    );
  };
  const links = (
    <div className="rail-links">
      {nav("/overview", admin.scope ? "My Team" : "My Firm", "overview")}
      {nav("/my-week", "My week", "timesheet")}
      {nav("/attendance", "Attendance and leave", "calendar")}
      {nav("/people", "People report", "columns")}
      <hr />
      {nav("/directory", "People & clients", "people")}
      {nav("/timesheets", "Approvals", "approvals", waiting)}
      {nav("/reports", "Reports", "overview")}
    </div>
  );
  return (
    <nav className="sidebar" aria-label="Daylens" data-collapsed={collapsed}>
      <div className="rail-brand">
        <span className="rail-logo" aria-hidden="true" />
        <span>Daylens</span>
        <button type="button" className="icon-btn rail-collapse" aria-expanded={!collapsed} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => setCollapsed(!collapsed)}>
          <Icon name="sidebar" />
        </button>
        <button type="button" className="icon-btn rail-mobile" popoverTarget="rail-menu" aria-label="Navigation menu">
          <Icon name="menu" size={20} />
        </button>
      </div>
      {links}
      <button type="button" className="admin" popoverTarget="rail-menu" aria-label="Profile and settings" title={admin.name}>
        <span className="avatar">{initials(admin.name)}</span>
        <span className="grow"><b>{admin.name}</b><small>{org}</small></span>
        <Icon name="chevrons" size={14} />
      </button>
      <div popover="auto" ref={menu} id="rail-menu">
        <div className="rail-user">
          <b>{admin.name}</b>
          <small>{org} · {roleLabel(admin.role)} · {admin.scope ? admin.scope.join(", ") : "Whole firm"}</small>
        </div>
        {links}
        {nav("/clients", "Clients and projects", "briefcase")}
        {nav("/settings", "Settings", "settings")}
        <hr />
        {signOut}
      </div>
    </nav>
  );
}
