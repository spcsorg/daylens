import { crashReporter } from "../app/shared/crashReports";

const report = crashReporter(typeof document === "undefined"
  ? process.env.NEXT_PUBLIC_SENTRY_DSN
  : document.documentElement.dataset.sentryDsn);
if (report) {
  window.addEventListener("error", () => { void report("BrowserException"); });
  window.addEventListener("unhandledrejection", () => { void report("BrowserRejection"); });
}

// This runs before the router starts, so a page with unsaved work can refuse Back before the router acts on it.
window.addEventListener("popstate", (event) => {
  if (!window.dispatchEvent(new Event("daylens:moved", { cancelable: true }))) event.stopImmediatePropagation();
});
