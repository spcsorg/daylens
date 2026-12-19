import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { ValidationError } from "@/lib/data/catalog";
import { rotateOdooKeys } from "@/lib/data/odoo-rotate";
import { openKey, sealKey } from "@/lib/odoo-key";
import { seededDatabase } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const OLD = randomBytes(32).toString("base64");
const NEW = randomBytes(32).toString("base64");
const OTHER = randomBytes(32).toString("base64");
const ALDER = { id: randomUUID(), name: "Alder & Finch", url: "https://alder.odoo.example", key: "alder-sample-key-0001" };
const BIRCH = { id: randomUUID(), name: "Birchwood Advisory", url: "https://birch.odoo.example", key: "birch-sample-key-0002" };
type Firm = typeof ALDER;
const named = (...firms: Firm[]) => firms.map(({ id, name }) => ({ id, name }));
const label = (firm: Firm) => `${firm.name} (${firm.id})`;

const q = async <T,>(text: string, values: unknown[] = []) => (await env.pool.query(text, values)).rows as T[];
const rows = () => q<{ org_id: string; url: string; api_key: string }>("select org_id, url, api_key from odoo_connections order by org_id");
const stored = async (firm: Firm) => (await q<{ api_key: string }>("select api_key from odoo_connections where org_id = $1", [firm.id]))[0]!.api_key;
const rotatedAudit = () => q<{ org_id: string; target: string; detail: string; actor_id: string | null }>("select org_id, target, detail, actor_id from audit_log where action = 'org.odoo_key_rotated' order by org_id");

function withSecret<T>(secret: string, fn: () => T) {
  vi.stubEnv("ODOO_KEY_SECRET", secret);
  try {
    return fn();
  } finally {
    vi.unstubAllEnvs();
  }
}
const seal = (secret: string, firm: Firm, plain = firm.key) => withSecret(secret, () => sealKey(plain, firm.id, firm.url));
const opens = (secret: string, firm: Firm, sealed: string, orgId = firm.id, url = firm.url) => withSecret(secret, () => {
  try { return openKey(sealed, orgId, url); } catch { return null; }
});
async function store(firm: Firm, sealed: string) {
  await env.pool.query(`insert into odoo_connections (org_id, url, database, login, api_key) values ($1, $2, 'sample', 'api@example.com', $3)
    on conflict (org_id) do update set url = excluded.url, api_key = excluded.api_key`, [firm.id, firm.url, sealed]);
}

const script = (args: string[], secrets: Record<string, string | undefined>) => {
  const childEnv: Record<string, string | undefined> = { ...process.env, DATABASE_URL: env.url, ...secrets };
  for (const k of Object.keys(childEnv)) if (childEnv[k] === undefined) delete childEnv[k];
  return promisify(execFile)("npx", ["tsx", "scripts/rotate-odoo-key.ts", ...args], { env: childEnv as NodeJS.ProcessEnv })
    .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }), (e) => ({ code: e.code as number, stdout: e.stdout as string, stderr: e.stderr as string }));
};

beforeAll(async () => {
  env = await seededDatabase();
  for (const firm of [ALDER, BIRCH]) {
    await env.pool.query("insert into orgs (id, name, short_name, domains, policy, retention) values ($1, $2, $2, '{}', '{}', '{}')", [firm.id, firm.name]);
  }
}, 600_000);
afterAll(async () => {
  await env.pool.end();
  await env.drop();
});
beforeEach(async () => {
  await env.pool.query("delete from odoo_connections");
  await env.pool.query("delete from audit_log where action = 'org.odoo_key_rotated'");
  await store(ALDER, seal(OLD, ALDER));
  await store(BIRCH, seal(OLD, BIRCH));
});
afterEach(() => vi.unstubAllEnvs());

it("only counts in a dry run, opening every key with the old secret and writing nothing", async () => {
  const before = await rows();
  expect(await rotateOdooKeys(env.db, { oldSecret: OLD, newSecret: NEW })).toEqual({ resealed: named(ALDER, BIRCH), alreadyNew: [], applied: false });
  expect(await rows()).toEqual(before);
  expect(await rotatedAudit()).toEqual([]);
});

it("re-seals every key under the new secret, to the same key, bound to the same firm and address, with an audit row per firm", async () => {
  expect(await rotateOdooKeys(env.db, { oldSecret: OLD, newSecret: NEW, apply: true })).toEqual({ resealed: named(ALDER, BIRCH), alreadyNew: [], applied: true });
  for (const firm of [ALDER, BIRCH]) {
    const sealed = await stored(firm);
    expect(sealed).toMatch(/^v1:/);
    expect(opens(NEW, firm, sealed)).toBe(firm.key);
    expect(opens(OLD, firm, sealed)).toBeNull();
    const other = firm === ALDER ? BIRCH : ALDER;
    expect(opens(NEW, firm, sealed, other.id)).toBeNull();
    expect(opens(NEW, firm, sealed, firm.id, other.url)).toBeNull();
  }
  expect((await rows()).map((r) => r.url).sort()).toEqual([ALDER.url, BIRCH.url].sort());
  expect(await rotatedAudit()).toEqual([ALDER, BIRCH].sort((a, b) => a.id.localeCompare(b.id)).map((firm) => (
    { org_id: firm.id, target: `org:${firm.id}`, detail: "Odoo API key sealed again under a new ODOO_KEY_SECRET", actor_id: null })));
});

it("reports keys already under the new secret on a rerun and changes nothing", async () => {
  await rotateOdooKeys(env.db, { oldSecret: OLD, newSecret: NEW, apply: true });
  const after = await rows();
  expect(await rotateOdooKeys(env.db, { oldSecret: OLD, newSecret: NEW })).toEqual({ resealed: [], alreadyNew: named(ALDER, BIRCH), applied: false });
  expect(await rotateOdooKeys(env.db, { oldSecret: OLD, newSecret: NEW, apply: true })).toEqual({ resealed: [], alreadyNew: named(ALDER, BIRCH), applied: true });
  expect(await rows()).toEqual(after);
  expect(await rotatedAudit()).toHaveLength(2);
});

it("re-seals only the keys still under the old secret when some already use the new one", async () => {
  await store(BIRCH, seal(NEW, BIRCH));
  const birch = await stored(BIRCH);
  expect(await rotateOdooKeys(env.db, { oldSecret: OLD, newSecret: NEW, apply: true })).toEqual({ resealed: named(ALDER), alreadyNew: named(BIRCH), applied: true });
  expect(opens(NEW, ALDER, await stored(ALDER))).toBe(ALDER.key);
  expect(await stored(BIRCH)).toBe(birch);
  expect((await rotatedAudit()).map((r) => r.org_id)).toEqual([ALDER.id]);
});

it("changes nothing, in a dry run or with apply, when any key opens with neither secret, and names the firms", async () => {
  await store(BIRCH, seal(OTHER, BIRCH));
  const before = await rows();
  for (const apply of [false, true]) {
    const e = await rotateOdooKeys(env.db, { oldSecret: OLD, newSecret: NEW, apply }).catch((x) => x);
    expect(e).toBeInstanceOf(ValidationError);
    const message = Object.values((e as ValidationError).fields).join(" ");
    expect(message).toContain(`${label(BIRCH)} opens with neither`);
    expect(message).not.toContain(ALDER.name);
    expect(message).toContain("Nothing was changed.");
    for (const leak of [OLD, NEW, OTHER, ALDER.key, BIRCH.key, ...before.map((r) => r.api_key)]) expect(message).not.toContain(leak);
    expect(await rows()).toEqual(before);
    expect(await rotatedAudit()).toEqual([]);
  }
});

it("treats a key whose row points at another address as one that won't open", async () => {
  await env.pool.query("update odoo_connections set url = 'https://elsewhere.odoo.example' where org_id = $1", [ALDER.id]);
  const before = await rows();
  const e = await rotateOdooKeys(env.db, { oldSecret: OLD, newSecret: NEW, apply: true }).catch((x) => x);
  expect(Object.values((e as ValidationError).fields).join(" ")).toContain(label(ALDER));
  expect(await rows()).toEqual(before);
});

it("asks for db:migrate first when a key is still stored in plain text, changing nothing", async () => {
  await env.pool.query("alter table odoo_connections drop constraint odoo_connections_api_key_sealed");
  try {
    await env.pool.query("update odoo_connections set api_key = $2 where org_id = $1", [ALDER.id, ALDER.key]);
    const before = await rows();
    for (const apply of [false, true]) {
      const message = Object.values(((await rotateOdooKeys(env.db, { oldSecret: OLD, newSecret: NEW, apply }).catch((x) => x)) as ValidationError).fields).join(" ");
      expect(message).toContain(`${label(ALDER)} is stored in plain text. Run db:migrate`);
      expect(message).not.toContain("neither");
      expect(message).not.toContain(ALDER.key);
      expect(await rows()).toEqual(before);
    }
  } finally {
    await env.pool.query("delete from odoo_connections where api_key not like 'v1:%'");
    await env.pool.query("alter table odoo_connections add constraint odoo_connections_api_key_sealed check (api_key like 'v1:%')");
  }
});

it("refuses secrets that are missing, not 32 bytes of standard base64, or the same", async () => {
  const bad = ["", "short", randomBytes(16).toString("base64"), OLD.replace(/=$/, "")];
  for (const value of bad) {
    for (const [oldSecret, newSecret, name] of [[value, NEW, "ODOO_KEY_SECRET_OLD"], [OLD, value, "ODOO_KEY_SECRET"]] as const) {
      const e = await rotateOdooKeys(env.db, { oldSecret, newSecret, apply: true }).catch((x) => x);
      expect(e).toBeInstanceOf(ValidationError);
      const message = Object.values((e as ValidationError).fields).join(" ");
      expect(message).toContain(name);
      if (value.length > 4) expect(message).not.toContain(value);
    }
  }
  const same = await rotateOdooKeys(env.db, { oldSecret: OLD, newSecret: ` ${OLD} `, apply: true }).catch((x) => x);
  expect(same).toBeInstanceOf(ValidationError);
  expect(Object.values((same as ValidationError).fields).join(" ")).toMatch(/same/);
  expect(opens(OLD, ALDER, await stored(ALDER))).toBe(ALDER.key);
});

it("waits for a save in progress and re-seals what it saved", async () => {
  const client = await env.pool.connect();
  try {
    await client.query("begin");
    await client.query("select 1 from odoo_connections where org_id = $1 for update", [ALDER.id]);
    let settled = false;
    const run = rotateOdooKeys(env.db, { oldSecret: OLD, newSecret: NEW, apply: true }).finally(() => { settled = true; });
    await new Promise((r) => setTimeout(r, 500));
    expect(settled).toBe(false);
    await client.query("update odoo_connections set api_key = $2 where org_id = $1", [ALDER.id, seal(OLD, ALDER, "alder-sample-key-0003")]);
    await client.query("commit");
    expect(await run).toMatchObject({ resealed: named(ALDER, BIRCH) });
    expect(opens(NEW, ALDER, await stored(ALDER))).toBe("alder-sample-key-0003");
  } finally {
    client.release();
  }
});

it("gives up after 10 seconds waiting for a save in progress, changing nothing", async () => {
  const before = await rows();
  const client = await env.pool.connect();
  try {
    await client.query("begin");
    await client.query("select 1 from odoo_connections where org_id = $1 for update", [BIRCH.id]);
    const started = Date.now();
    const e = await rotateOdooKeys(env.db, { oldSecret: OLD, newSecret: NEW, apply: true }).catch((x) => x);
    expect(Date.now() - started).toBeGreaterThanOrEqual(9_000);
    expect(Object.values((e as ValidationError).fields).join(" ")).toMatch(/^Another change to a firm's Odoo connection held it for 10 seconds\. Nothing was changed/);
    await client.query("rollback");
  } finally {
    client.release();
  }
  expect(await rows()).toEqual(before);
});

it("the script takes both secrets from the environment, is a dry run unless given --apply, and never prints a secret or key", async () => {
  const before = await rows();
  const secrets = { ODOO_KEY_SECRET_OLD: OLD, ODOO_KEY_SECRET: NEW };
  const leaks = (out: { stdout: string; stderr: string }, extra: string[] = []) => {
    for (const leak of [OLD, NEW, OTHER, ALDER.key, BIRCH.key, ...before.map((r) => r.api_key), ...extra]) {
      expect(out.stdout).not.toContain(leak);
      expect(out.stderr).not.toContain(leak);
    }
  };

  const missing = await script([], { ODOO_KEY_SECRET_OLD: undefined, ODOO_KEY_SECRET: NEW });
  expect(missing.code).toBe(1);
  expect(missing.stderr).toContain("ODOO_KEY_SECRET_OLD");
  leaks(missing);
  const flag = await script(["--old", OLD], secrets);
  expect(flag.code).toBe(1);
  expect(flag.stderr).toMatch(/^Usage: npm run db:rotate-odoo-key/);
  leaks(flag);
  const same = await script([], { ODOO_KEY_SECRET_OLD: OLD, ODOO_KEY_SECRET: OLD });
  expect(same.code).toBe(1);
  leaks(same);

  const dry = await script([], secrets);
  expect(dry.code).toBe(0);
  expect(dry.stdout).toContain(`${label(ALDER)}: would re-seal`);
  expect(dry.stdout).not.toContain("swapped");
  expect(dry.stdout).toContain("Dry run: nothing was changed. Run again with --apply to re-seal 2 keys.");
  leaks(dry);
  expect(await rows()).toEqual(before);

  const applied = await script(["--apply"], secrets);
  expect(applied.code).toBe(0);
  expect(applied.stdout).toContain(`${label(BIRCH)}: re-sealed`);
  expect(applied.stdout).toContain("Re-sealed 2 keys.");
  const after = await rows();
  leaks(applied, after.map((r) => r.api_key));
  expect(opens(NEW, ALDER, await stored(ALDER))).toBe(ALDER.key);

  const again = await script([], secrets);
  expect(again.code).toBe(0);
  expect(again.stdout).toContain(`${label(ALDER)}: already sealed with the new secret`);
  expect(again.stdout).toContain("No key opened with ODOO_KEY_SECRET_OLD. If you haven't applied a rotation yet, check the two secrets aren't swapped.");
  leaks(again, after.map((r) => r.api_key));
  const swapped = await script([], { ODOO_KEY_SECRET_OLD: OTHER, ODOO_KEY_SECRET: NEW });
  expect(swapped.code).toBe(0);
  expect(swapped.stdout).toContain("check the two secrets aren't swapped");

  await store(ALDER, seal(OLD, ALDER));
  await env.pool.query(`create function refuse_odoo_update() returns trigger language plpgsql as $$
    begin raise exception 'refused %', new.api_key; end $$`);
  await env.pool.query("create trigger refuse_odoo_update before update on odoo_connections for each row execute function refuse_odoo_update()");
  try {
    const refused = await script(["--apply"], secrets);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toBe("The rotation stopped on a database error (code P0001). Run the dry run to confirm nothing changed.\n");
    leaks(refused, (await rows()).map((r) => r.api_key));
    expect(refused.stdout + refused.stderr).not.toContain("v1:");
  } finally {
    await env.pool.query("drop trigger refuse_odoo_update on odoo_connections");
    await env.pool.query("drop function refuse_odoo_update");
  }

  await store(BIRCH, seal(OTHER, BIRCH));
  const broken = await rows();
  for (const args of [[], ["--apply"]]) {
    const failed = await script(args, secrets);
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain(label(BIRCH));
    expect(failed.stderr).toContain("Nothing was changed.");
    leaks(failed, broken.map((r) => r.api_key));
    expect(await rows()).toEqual(broken);
  }
}, 120_000);
