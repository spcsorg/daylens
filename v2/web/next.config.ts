import path from "node:path";
import type { NextConfig } from "next";

const config: NextConfig = {
  ...(process.env.DAYLENS_LOCAL_BUILD === "1" && { output: "standalone" }),
  devIndicators: false,
  // Nothing frames the dashboard, so no site may: a framed page could be dressed up to steer an admin's clicks.
  headers: async () => [{ source: "/:path*", headers: [
    { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    // Browsers ignore it over plain HTTP, so the local dashboard on http://localhost is unaffected.
    { key: "Strict-Transport-Security", value: "max-age=31536000" },
  ] }],
  poweredByHeader: false,
  serverExternalPackages: ["pdfkit"],
  outputFileTracingIncludes: { "/*": ["node_modules/next/dist/compiled/@vercel/og/Geist-Regular.ttf"] },
  // Shared stylesheets, fonts and onboarding/Ask components live in v2/app, outside this folder.
  experimental: { externalDir: true },
  turbopack: { root: path.resolve(import.meta.dirname, "..") },
  outputFileTracingRoot: path.resolve(import.meta.dirname, ".."),
};

export default config;
