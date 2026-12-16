import { parsePublishableKey } from "@clerk/shared/keys";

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
