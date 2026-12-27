import { parsePublishableKey } from "@clerk/shared/keys";

/** The dev sign-in, which picks a seeded member. Off unless DAYLENS_DEV_SIGN_IN=1, and never on in production. */
export function devSignInEnabled(): boolean {
  return process.env.DAYLENS_DEV_SIGN_IN === "1" && process.env.NODE_ENV !== "production" &&
    !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && !process.env.CLERK_SECRET_KEY;
}

/** Where staff go to sign in and download Daylens. */
export const startLink = () => `${webSignIn()?.origin ?? "http://localhost:3000"}/start`;

/** Never infer a trusted token origin from the request's Host header. */
export function webSignIn() {
  const instance = parsePublishableKey(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);
  const url = URL.parse(process.env.DAYLENS_WEB_URL ?? "");
  if (!instance || !process.env.CLERK_SECRET_KEY?.trim() || !url || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) return null;
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !local) return null;
  return { origin: url.origin, issuer: `https://${instance.frontendApi}` };
}
