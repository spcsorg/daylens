import { after } from "next/server";
import { crashReporter, type Failure } from "../../app/shared/crashReports";

export const report = crashReporter(process.env.NEXT_PUBLIC_SENTRY_DSN);

export function serverFailure(failure: Failure) {
  if (!report) return;
  try {
    after(() => report(failure));
  } catch {
    // Preserve the original response even when the host cannot schedule work.
  }
}
