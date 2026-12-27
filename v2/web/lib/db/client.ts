import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgTransactionConfig } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import { AccessError } from "../data/access";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export function connect(url: string): { db: Db; pool: Pool } {
  const pool = new Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 5_000, query_timeout: 15_000 });
  return { db: drizzle(pool, { schema, casing: "snake_case" }), pool };
}

let shared: Db | undefined;

/** The app's connection, from DATABASE_URL and nothing else, so any stock Postgres host works. */
export function appDb(): Db {
  if (shared) return shared;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  shared = connect(url).db;
  return shared;
}

export const LOOKING = "You’re only looking. Choose Make changes first";

/**
 * Runs fn as the daylens_app role with the admin set, so row-level security checks every read again. For Daylens support, app_enter
 * lets them in only during an open visit and makes the transaction read only until they've chosen to make changes.
 */
export async function asAdmin<T>(db: Db, adminId: string, fn: (tx: Tx) => Promise<T>, config?: PgTransactionConfig): Promise<T> {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`set local role daylens_app`);
      await tx.execute(sql`select app_enter(${adminId})`);
      return fn(tx);
    }, config);
  } catch (e) {
    const { code, cause } = e as { code?: string; cause?: { code?: string } };
    if ((code ?? cause?.code) === "25006") throw new AccessError(LOOKING);
    throw e;
  }
}
