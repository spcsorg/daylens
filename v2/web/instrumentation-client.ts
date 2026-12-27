import { crashReporter } from "../app/shared/crashReports";

const report = crashReporter(typeof document === "undefined"
  ? process.env.NEXT_PUBLIC_SENTRY_DSN
  : document.documentElement.dataset.sentryDsn);
if (report) {
  window.addEventListener("error", () => { void report("BrowserException"); });
  window.addEventListener("unhandledrejection", () => { void report("BrowserRejection"); });
}

// Every request says which visit to a firm the page shows, so the server can refuse a tab left open on another firm (lib/auth.ts).
const send = window.fetch;
window.fetch = (input, init) => {
  const from = input instanceof Request ? input : null;
  if (new URL(from?.url ?? String(input), window.location.href).origin !== window.location.origin) return send(input, init);
  const headers = new Headers(init?.headers ?? from?.headers);
  headers.set("x-daylens-visit", document.querySelector<HTMLElement>("[data-visit]")?.dataset.visit ?? "none");
  return send(input, { ...init, headers });
};

// This runs before the router starts, so a page with unsaved work can refuse Back before the router acts on it.
window.addEventListener("popstate", (event) => {
  if (!window.dispatchEvent(new Event("daylens:moved", { cancelable: true }))) event.stopImmediatePropagation();
});
