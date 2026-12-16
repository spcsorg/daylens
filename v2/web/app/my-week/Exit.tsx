import { SignOutButton } from "@clerk/nextjs";
import { webSignIn } from "@/lib/web-config";
import { signOut } from "../actions";

export function Exit({ className = "btn secondary small" }: { className?: string }) {
  return webSignIn() ? (
    <SignOutButton redirectUrl="/sign-in"><button type="button" className={className}>Sign out</button></SignOutButton>
  ) : (
    <form action={signOut}><button type="submit" className={className}>Sign out</button></form>
  );
}
