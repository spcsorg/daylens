import { crashReporter } from "../app/shared/crashReports";

const report = crashReporter(typeof document === "undefined"
  ? process.env.NEXT_PUBLIC_SENTRY_DSN
  : document.documentElement.dataset.sentryDsn);
if (report) {
  window.addEventListener("error", () => { void report("BrowserException"); });
  window.addEventListener("unhandledrejection", () => { void report("BrowserRejection"); });
}
