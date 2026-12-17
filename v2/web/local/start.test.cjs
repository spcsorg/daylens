/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:net");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const config = `DATABASE_URL=postgresql://localhost/sample
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_${Buffer.from("clerk.example.com$").toString("base64url")}
CLERK_SECRET_KEY=sk_test_private
HOSTNAME=0.0.0.0
PORT=0
DAYLENS_DEV_SIGN_IN=1
`;

function fixture(t, origin) {
  const dir = mkdtempSync(path.join(tmpdir(), "daylens dashboard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, "web"));
  copyFileSync(path.join(__dirname, "start.cjs"), path.join(dir, "start.cjs"));
  writeFileSync(path.join(dir, "web/server.js"), `
    const e = process.env;
    require("node:http").createServer((req, res) => {
      res.end([e.NODE_ENV, e.HOSTNAME, e.PORT, e.DAYLENS_DEV_SIGN_IN].join("/"));
    }).listen(Number(e.PORT), e.HOSTNAME);
  `);
  const file = path.join(dir, ".env");
  writeFileSync(file, "\uFEFF" + config + "DAYLENS_WEB_URL=" + origin);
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

test("a busy port never opens the other application", async t => {
  const occupied = createServer().listen(0, "127.0.0.1");
  t.after(() => occupied.close());
  await once(occupied, "listening");
  const r = spawnSync(process.execPath, fixture(t, "http://localhost:" + occupied.address().port), { encoding: "utf8", timeout: 5000 });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /already in use/);
  assert.doesNotMatch(r.stdout, /Dashboard ready/);
});

test("localhost starts production on the configured loopback port only", { timeout: 10000 }, async t => {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  probe.close();
  await once(probe, "close");
  const child = spawn(process.execPath, fixture(t, "http://localhost:" + port));
  const closed = once(child, "close");
  try {
    const [ready] = await Promise.race([once(child.stdout, "data"), closed]);
    assert.match(String(ready), /Dashboard ready/);
    for (const ip of ["127.0.0.1", "[::1]"]) {
      const response = await fetch("http://" + ip + ":" + port);
      assert.equal(await response.text(), "production/localhost/" + port + "/");
    }
  } finally {
    child.kill();
    await closed;
  }
});
