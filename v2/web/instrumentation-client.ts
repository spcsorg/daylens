import { crashReporter } from "../app/shared/crashReports";

const report = crashReporter(process.env.NEXT_PUBLIC_SENTRY_DSN);
if (report) {
  window.addEventListener("error", () => { void report("BrowserException"); });
  window.addEventListener("unhandledrejection", () => { void report("BrowserRejection"); });
}
