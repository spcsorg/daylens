import path from "node:path";
import { defineConfig } from "vitest/config";

// The Odoo job installs the desktop dependencies to exercise the recorder with its native SQLite driver.
const sqlite: Record<string, string> = process.env.DAYLENS_TEST_REAL_ODOO === "1" || process.env.DAYLENS_TEST_DESKTOP_WEEK ? {} : { "better-sqlite3": path.resolve(import.meta.dirname, "tests/sqlite.ts") };

export default defineConfig({
  // Next swaps server-only for an empty module on the server; tests run there too.
  resolve: { dedupe: ["react"], alias: { "@": path.resolve(import.meta.dirname), "server-only": "next/dist/compiled/server-only/empty.js", ...sqlite } },
  test: { include: ["tests/**/*.test.ts"], globalSetup: ["tests/global.ts"], testTimeout: 120_000, hookTimeout: 120_000, fileParallelism: false },
});
