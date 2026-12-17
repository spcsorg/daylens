import { ClerkProvider } from "@clerk/nextjs";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { webSignIn } from "@/lib/web-config";
import "./globals.css";

export const metadata: Metadata = { title: "Daylens Enterprise" };

const THEME = `(() => { const m = matchMedia("(prefers-color-scheme: dark)"); const set = () => document.documentElement.dataset.theme = m.matches ? "dark" : "light"; set(); m.addEventListener("change", set); })()`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-GB" data-edition="enterprise" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME }} />
      </head>
      <body>
        {webSignIn() ? <ClerkProvider signInUrl="/sign-in" afterSignOutUrl="/sign-in">{children}</ClerkProvider> : children}
      </body>
    </html>
  );
}
