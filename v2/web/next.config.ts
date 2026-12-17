import path from "node:path";
import type { NextConfig } from "next";

const config: NextConfig = {
  ...(process.env.DAYLENS_LOCAL_BUILD === "1" && { output: "standalone" }),
  devIndicators: false,
  serverExternalPackages: ["pdfkit"],
  outputFileTracingIncludes: { "/*": ["node_modules/next/dist/compiled/@vercel/og/Geist-Regular.ttf"] },
  // The stylesheet imports V2's tokens and fonts from v2/app, outside this folder.
  turbopack: { root: path.resolve(import.meta.dirname, "..") },
  outputFileTracingRoot: path.resolve(import.meta.dirname, ".."),
};

export default config;
