import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Next swaps server-only for an empty module on the server; tests run there too.
  resolve: { alias: { "@": path.resolve(import.meta.dirname), "server-only": "next/dist/compiled/server-only/empty.js", "better-sqlite3": path.resolve(import.meta.dirname, "tests/sqlite.ts") } },
  test: { include: ["tests/**/*.test.ts"], globalSetup: ["tests/global.ts"], testTimeout: 120_000, hookTimeout: 120_000, fileParallelism: false },
});
