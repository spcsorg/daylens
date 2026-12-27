import { rm } from "node:fs/promises";
import { Client } from "pg";
import type { TestProject } from "vitest/node";
import { seedFile } from "./seedFile";

declare module "vitest" {
  interface ProvidedContext {
    seedDatabase: string;
  }
}

/** Names the run's one filled database, which the first test that needs it makes (tests/db.ts), and removes it at the end. */
export default function setup({ provide }: TestProject) {
  const name = `daylens_seed_${Math.random().toString(36).slice(2, 10)}`;
  provide("seedDatabase", name);
  return async () => {
    for (const file of [seedFile(name), seedFile(name) + ".part"]) await rm(file, { force: true });
    if (!process.env.DATABASE_URL) return;
    const c = new Client({ connectionString: process.env.DATABASE_URL });
    await c.connect();
    try {
      await c.query(`drop database if exists ${name} with (force)`);
    } finally {
      await c.end();
    }
  };
}
