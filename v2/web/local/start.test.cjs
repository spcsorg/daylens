/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:net");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const publicKey = "pk_test_" + Buffer.from("example.clerk.accounts.dev$").toString("base64url");
const config = `DATABASE_URL=postgresql://localhost/sample
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=${publicKey}
CLERK_SECRET_KEY=sk_test_private
HOSTNAME=0.0.0.0
PORT=0
DAYLENS_DEV_SIGN_IN=1
`;

function fixture(t, origin, telemetry = "") {
  const dir = mkdtempSync(path.join(tmpdir(), "daylens dashboard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, "web"));
  copyFileSync(path.join(__dirname, "start.cjs"), path.join(dir, "start.cjs"));
  writeFileSync(path.join(dir, "web/server.js"), `
    const e = process.env;
    require("node:http").createServer((req, res) => {
      if (req.url === "/odoo") return res.end(e.ODOO_KEY_SECRET ?? "unset");
      res.end([e.NODE_ENV, e.HOSTNAME, e.PORT, e.DAYLENS_DEV_SIGN_IN].join("/"));
    }).listen(Number(e.PORT), e.HOSTNAME);
  `);
  mkdirSync(path.join(dir, "Daylens Dashboard"));
  const file = path.join(dir, "Daylens Dashboard", ".env");
  writeFileSync(file, "\uFEFF" + config + telemetry + "\nDAYLENS_WEB_URL=" + origin);
  return [path.join(dir, "start.cjs"), "--config", file, "--no-open"];
}

test("invalid setup never exposes credentials or listens on the network", t => {
  for (const url of ["http://0.0.0.0:3000", "http://localhost:0", "http://127.0.0.1:3000", "http://other@localhost:3000"]) {
    const r = spawnSync(process.execPath, fixture(t, url), { encoding: "utf8", timeout: 5000 });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /DAYLENS_WEB_URL/);
    assert.doesNotMatch(r.stderr, /sk_test_private|postgresql/);
  }
});

test("rejects issuers that the local desktop cannot trust", t => {
  const args = fixture(t, "http://localhost:3000");
  const invalid = "pk_test_" + Buffer.from("untrusted.example$").toString("base64url");
  writeFileSync(args[2], readFileSync(args[2], "utf8").replace(publicKey, invalid));
  const r = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 2500 });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Check the Clerk test key pair/);
});

test("a busy port never opens the other application", async t => {
  const occupied = createServer().listen(0, "127.0.0.1");
  t.after(() => occupied.close());
  await once(occupied, "listening");
  const r = spawnSync(process.execPath, fixture(t, "http://localhost:" + occupied.address().port), { encoding: "utf8", timeout: 5000 });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /already in use/);
  assert.doesNotMatch(r.stdout, /Dashboard ready/);
});

async function freePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  probe.close();
  await once(probe, "close");
  return port;
}

async function checkReady(child, check) {
  const closed = once(child, "close");
  try {
    const [ready] = await Promise.race([once(child.stdout, "data"), closed]);
    assert.match(String(ready), /Dashboard ready/);
    await check();
  } finally {
    child.kill();
    await closed;
  }
}

test("localhost starts production on the configured loopback port only", { timeout: 10000 }, async t => {
  const port = await freePort();
  const args = fixture(t, "http://localhost:" + port);
  await checkReady(spawn(process.execPath, args), async () => {
    assert(!existsSync(path.join(path.dirname(args[2]), "desktop.json")));
    for (const ip of ["127.0.0.1", "[::1]"]) {
      const response = await fetch("http://" + ip + ":" + port);
      assert.equal(await response.text(), "production/localhost/" + port + "/");
    }
  });
});

test("the server gets ODOO_KEY_SECRET from the private file and nowhere else", { timeout: 10000 }, async t => {
  const secret = Buffer.alloc(32, 7).toString("base64");
  for (const [extra, expected, inherited] of [["ODOO_KEY_SECRET=" + secret, secret, undefined], ["", "unset", secret]]) {
    const port = await freePort();
    const args = fixture(t, "http://localhost:" + port, extra);
    const env = { ...process.env };
    if (inherited) env.ODOO_KEY_SECRET = inherited;
    await checkReady(spawn(process.execPath, args, { env }), async () => {
      assert.equal(await (await fetch("http://127.0.0.1:" + port + "/odoo")).text(), expected);
    });
  }
});

async function checkDesktop(t, telemetry, extra, args = []) {
  const server = "http://localhost:" + await freePort();
  const [launcher, , file] = fixture(t, server, telemetry);
  const target = path.join(path.dirname(file), "desktop.json");
  const original = readFileSync(file, "utf8");
  if (process.platform === "win32") linkSync(file, target);
  else symlinkSync(file, target);
  const cwd = path.dirname(launcher);
  const child = spawn(process.execPath, ["-e", `
    Object.defineProperty(process, "platform", { value: "win32" });
    require("./start.cjs");
  `, "--", ...args], { cwd, env: { ...process.env, LOCALAPPDATA: cwd, ProgramFiles: "", "ProgramFiles(x86)": "" } });
  await checkReady(child, () => {
    assert.equal(readFileSync(file, "utf8"), original);
    assert.deepEqual(JSON.parse(readFileSync(target, "utf8")), { server, publishableKey: publicKey, ...extra });
  });
}

test("the Windows dashboard shares only public settings without following links", { timeout: 10000 }, async t => {
  await checkDesktop(t, "", {}, ["--no-open"]);
  await checkDesktop(t, `NEXT_PUBLIC_POSTHOG_KEY=phx_personal_key_not_allowed
NEXT_PUBLIC_POSTHOG_HOST=https://us.i.posthog.com
NEXT_PUBLIC_SENTRY_DSN=https://sample@example.com/1`, {});
});

test("valid public telemetry settings opt in the local desktop", { timeout: 10000 }, async t => {
  const analytics = { key: "phc_" + "A".repeat(24), host: "https://eu.i.posthog.com" };
  const sentryDsn = "https://" + "a".repeat(32) + "@o1.ingest.de.sentry.io/2";
  await checkDesktop(t, `NEXT_PUBLIC_POSTHOG_KEY=${analytics.key}
NEXT_PUBLIC_POSTHOG_HOST=${analytics.host}
NEXT_PUBLIC_SENTRY_DSN=${sentryDsn}`, { analytics, sentryDsn });
});
