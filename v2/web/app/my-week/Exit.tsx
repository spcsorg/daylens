import { SignOutButton } from "@clerk/nextjs";
import { webSignIn } from "@/lib/web-config";
import { signOut } from "../actions";

/** `data-leaves` lets My week ask about unsaved entries before signing out, as it does for links. */
export function Exit({ className = "btn secondary small" }: { className?: string }) {
  return webSignIn() ? (
    <SignOutButton redirectUrl="/sign-in"><button type="button" className={className} data-leaves>Sign out</button></SignOutButton>
  ) : (
    <form action={signOut}><button type="submit" className={className} data-leaves>Sign out</button></form>
  );
}
