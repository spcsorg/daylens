import { ClerkProvider } from "@clerk/nextjs";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { publicDsn } from "../../app/shared/crashReports";
import { analytics } from "@/lib/productEvents";
import { webSignIn } from "@/lib/web-config";
import "./globals.css";

export const metadata: Metadata = { title: "Daylens Enterprise" };

const THEME = `(() => { const m = matchMedia("(prefers-color-scheme: dark)"); const set = () => document.documentElement.dataset.theme = m.matches ? "dark" : "light"; set(); m.addEventListener("change", set); })()`;

export default function RootLayout({ children }: { children: ReactNode }) {
  // Local builds get public settings at launch. The root is available before browser instrumentation runs.
  return (
    <html lang="en-GB" data-edition="enterprise" suppressHydrationWarning
      data-posthog-key={analytics?.key} data-posthog-host={analytics?.host}
      data-sentry-dsn={publicDsn(process.env.NEXT_PUBLIC_SENTRY_DSN)}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME }} />
      </head>
      <body>
        {webSignIn() ? (
          <ClerkProvider publishableKey={process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY} signInUrl="/sign-in" afterSignOutUrl="/sign-in">
            {children}
          </ClerkProvider>
        ) : children}
      </body>
    </html>
  );
}
