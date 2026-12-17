import path from "node:path";
import type { NextConfig } from "next";

const config: NextConfig = {
  ...(process.env.DAYLENS_LOCAL_BUILD === "1" && { output: "standalone" }),
  devIndicators: false,
  serverExternalPackages: ["pdfkit"],
  outputFileTracingIncludes: { "/*": ["node_modules/next/dist/compiled/@vercel/og/Geist-Regular.ttf"] },
  // Shared stylesheets, fonts and onboarding/Ask components live in v2/app, outside this folder.
  experimental: { externalDir: true },
  turbopack: { root: path.resolve(import.meta.dirname, "..") },
  outputFileTracingRoot: path.resolve(import.meta.dirname, ".."),
};

export default config;
