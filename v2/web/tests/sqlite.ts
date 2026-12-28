import { DatabaseSync, type SQLInputValue } from "node:sqlite";

/** As much of better-sqlite3 as the app's sync queue uses, so the dashboard's tests can run the app's side too. */
export default class Database {
  private readonly db: DatabaseSync;
  private depth = 0;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
  }

  exec(sql: string) {
    this.db.exec(sql);
  }

  pragma(query: string) {
    return this.db.prepare("PRAGMA " + query).all();
  }

  prepare(sql: string) {
    const statement = this.db.prepare(sql);
    let plucked = false;
    const value = (row: Record<string, unknown> | undefined) => (row && plucked ? Object.values(row)[0] : row);
    const api = {
      pluck: () => {
        plucked = true;
        return api;
      },
      get: (...args: SQLInputValue[]) => value(statement.get(...args)),
      all: (...args: SQLInputValue[]) => statement.all(...args).map(value),
      run: (...args: SQLInputValue[]) => statement.run(...args),
    };
    return api;
  }

  transaction<A extends unknown[], R>(fn: (...args: A) => R) {
    return (...args: A): R => {
      const name = "s" + this.depth++;
      this.db.exec("SAVEPOINT " + name);
      try {
        const result = fn(...args);
        this.db.exec("RELEASE " + name);
        return result;
      } catch (e) {
        this.db.exec("ROLLBACK TO " + name + "; RELEASE " + name);
        throw e;
      } finally {
        this.depth--;
      }
    };
  }

  close() {
    this.db.close();
  }
}
