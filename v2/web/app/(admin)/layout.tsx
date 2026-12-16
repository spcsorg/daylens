import { SignOutButton } from "@clerk/nextjs";
import type { ReactNode } from "react";
import { webSignIn } from "@/lib/web-config";
import { AccessError } from "@/lib/data/access";
import { loadMe } from "@/lib/session";
import { signOut } from "../actions";
import { Sidebar } from "../ui/Sidebar";
import { Empty } from "../ui/parts";

export const dynamic = "force-dynamic";

function Exit({ className }: { className: string }) {
  return webSignIn() ? (
    <SignOutButton redirectUrl="/sign-in"><button type="button" className={className}>Sign out</button></SignOutButton>
  ) : (
    <form action={signOut}><button type="submit" className={className}>Sign out</button></form>
  );
}

export default async function AdminLayout({ children }: { children: ReactNode }) {
  let me;
  try {
    me = await loadMe();
  } catch (e) {
    if (!(e instanceof AccessError)) throw e;
    return (
      <main className="signin">
        <Empty
          lede={e.message}
          line="The dashboard is for the firm’s admins. Your own day is in the Daylens app on your computer."
          action={<Exit className="btn secondary small" />}
        />
      </main>
    );
  }
  return (
    <div className="window">
      <Sidebar org={me.org.shortName} admin={me.member} waiting={me.waitingTimesheets} signOut={<Exit className="menu-item" />} />
      <main className="main">{children}</main>
    </div>
  );
}
