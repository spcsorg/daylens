import type { SignInFutureResource } from "@clerk/shared/types";
import { webEvent } from "@/lib/productEvents";

type Attempt = Pick<SignInFutureResource, "create" | "emailCode" | "status" | "finalize">;
export const wrongCode = "That code didn’t work. Check the latest email and try again.";
export const expiredCode = "That code expired. Request a new code and try again.";
const unavailable = "We couldn’t sign you in. Try again.";

export async function sendCode(signIn: Attempt, email: string) {
  const created = await signIn.create({ identifier: email });
  if (created.error) return "We couldn’t send a code. Check your work email and try again.";
  const sent = await signIn.emailCode.sendCode({ emailAddress: email });
  return sent.error ? "We couldn’t send a code. Try again in a moment." : null;
}

export async function verifyCode(signIn: Attempt, code: string, next = "/overview") {
  if (!/^\d{6}$/.test(code)) return wrongCode;
  const { error } = await signIn.emailCode.verifyCode({ code });
  if (error) return error.code === "verification_expired" ? expiredCode : wrongCode;
  if (signIn.status !== "complete") return "Your account needs another sign-in step. Contact your admin.";
  const result = await signIn.finalize({ navigate: ({ decorateUrl }) => {
    void webEvent("code_verified");
    window.location.replace(decorateUrl(next));
  } });
  return result.error ? unavailable : null;
}
