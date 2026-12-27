import { tmpdir } from "node:os";
import path from "node:path";

/** The rows in the run's filled database, for the tests to compare with. */
export const seedFile = (name: string) => path.join(tmpdir(), name);
