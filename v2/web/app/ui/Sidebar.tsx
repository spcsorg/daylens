"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { roleLabel, type Role } from "@/lib/domain/model";
import { initials } from "@/lib/format";
import { Icon, Mark, type IconName } from "./Icon";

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
  const [menu, setMenu] = useState(false);
  const nav = (href: string, label: string, icon: IconName, count?: number) => {
    const current = path === href || path.startsWith(href + "/");
    return (
      <Link className="nav" href={href} aria-current={current ? "page" : undefined}>
        <Icon name={icon} filled={current} />
        {label}
        {!!count && <span className="count" aria-label={`${count} waiting`}>{count}</span>}
      </Link>
    );
  };
  return (
    <aside className="sidebar">
      <div className="org">
        <Mark />
        {org}
      </div>
      {nav("/overview", "Overview", "overview")}
      {nav("/people", "People report", "overview")}
      {nav("/directory", "People & clients", "people")}
      {nav("/clients", "Clients and projects", "briefcase")}
      {nav("/timesheets", "Timesheets", "timesheet", waiting)}
      {nav("/attendance", "Attendance and leave", "calendar")}
      <span className="spacer" />
      {nav("/settings", "Settings", "settings")}
      <div style={{ position: "relative" }}>
        {menu && (
          <div className="popover" style={{ top: "auto", bottom: "calc(100% + 6px)" }}>{signOut}</div>
        )}
        <button type="button" className="admin" aria-expanded={menu} onClick={() => setMenu(!menu)}>
          <span className="avatar">{initials(admin.name)}</span>
          <span>
            <b>{admin.name}</b>
            <small>
              {roleLabel(admin.role)} · {admin.scope ? admin.scope.join(", ") : "Whole firm"}
            </small>
          </span>
        </button>
      </div>
    </aside>
  );
}
