/* eslint-disable @typescript-eslint/no-require-imports */
const { spawn } = require("node:child_process");
const { channel } = require("node:diagnostics_channel");
const { lookup } = require("node:dns");
const { randomUUID } = require("node:crypto");
const { existsSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:net");
const path = require("node:path");
const { parseArgs, parseEnv } = require("node:util");

function fail(message) {
  console.error("Daylens Dashboard could not start. " + message);
  process.exit(1);
}

function settings() {
  const { values } = parseArgs({ options: { config: { type: "string" }, "no-open": { type: "boolean" } } });
  const file = values.config ?? path.join(process.env.LOCALAPPDATA ?? "", "Daylens Dashboard", ".env");
  if (!path.isAbsolute(file)) fail("Provide an absolute path to the private configuration file.");
  let env;
  try {
    env = parseEnv(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    fail("Check %LOCALAPPDATA%\\Daylens Dashboard\\.env or the file specified with --config.");
  }

  const url = URL.parse(env.DAYLENS_WEB_URL);
  if (!Number(url?.port) || url.hostname !== "localhost" ||
      url.protocol !== "http:" || url.origin !== env.DAYLENS_WEB_URL.replace(/\/$/, "")) {
    fail("Set DAYLENS_WEB_URL to http://localhost:3000 or another port on localhost.");
  }
  const key = env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? "";
  const encoded = /^pk_test_([\w-]+)={0,2}$/.exec(key)?.[1];
  const issuer = Buffer.from(encoded ?? "", "base64url");
  if (issuer.toString("base64url") !== encoded ||
      !/^(?!-)[a-z0-9-]{1,63}(?<!-)(?:\.clerk)?\.accounts\.dev\$$/.test(issuer.toString()) ||
      !/^sk_test_\S+$/.test(env.CLERK_SECRET_KEY)) {
    fail("Check the Clerk test key pair in the private .env file.");
  }
  const db = URL.parse(env.DATABASE_URL);
  if (!db?.hostname || !["postgres:", "postgresql:"].includes(db.protocol)) {
    fail("Set DATABASE_URL to the firm's PostgreSQL connection string.");
  }

  for (const name of ["DATABASE_URL", "CLERK_SECRET_KEY", "ODOO_KEY_SECRET", "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
    "NEXT_PUBLIC_POSTHOG_KEY", "NEXT_PUBLIC_POSTHOG_HOST", "NEXT_PUBLIC_SENTRY_DSN"]) {
    if (env[name]) process.env[name] = env[name];
    else delete process.env[name];
  }
  delete process.env.DAYLENS_DEV_SIGN_IN;
  Object.assign(process.env, { NODE_ENV: "production", HOSTNAME: url.hostname, PORT: url.port, DAYLENS_WEB_URL: url.origin });
  const open = !values["no-open"];
  const desktopDir = process.platform === "win32" && !values.config ? path.dirname(file) : null;
  const desktop = { server: url.origin, publishableKey: key };
  // The standalone launcher has no TypeScript dependencies. Match project() and publicDsn().
  const { NEXT_PUBLIC_POSTHOG_KEY: token, NEXT_PUBLIC_POSTHOG_HOST: host, NEXT_PUBLIC_SENTRY_DSN: dsn } = env;
  if (/^phc_[A-Za-z0-9_-]{20,100}$/.test(token) && ["https://eu.i.posthog.com", "https://us.i.posthog.com"].includes(host)) {
    desktop.analytics = { key: token, host };
  }
  if (/^https:\/\/[a-f0-9]{32}@o\d+\.ingest(?:\.(?:us|de))?\.sentry\.io\/\d+$/.test(dsn)) desktop.sentryDsn = dsn;
  return { url, open, desktopDir, desktop };
}

function publishDesktop(dir, desktop) {
  // Replace the directory entry instead of writing through an existing link.
  const temp = path.join(dir, randomUUID() + ".tmp");
  try {
    if (!lstatSync(dir).isDirectory()) fail("Use a private Daylens Dashboard folder in your Windows profile.");
    writeFileSync(temp, JSON.stringify(desktop), { flag: "wx", mode: 0o600 });
    try {
      renameSync(temp, path.join(dir, "desktop.json"));
    } finally {
      rmSync(temp, { force: true });
    }
  } catch {
    fail("Check write access to desktop.json in your Daylens Dashboard folder.");
  }
}

function openWindow(origin) {
  const edge = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]
    .filter(Boolean).map(dir => path.join(dir, "Microsoft/Edge/Application/msedge.exe")).find(file => existsSync(file));
  const fallback = () => console.log("Open " + origin + " in your browser.");
  if (!edge) return fallback();
  const env = { ...process.env };
  delete env.CLERK_SECRET_KEY;
  delete env.ODOO_KEY_SECRET;
  delete env.DATABASE_URL;
  const browser = spawn(edge, ["--app=" + origin], { detached: true, stdio: "ignore", env });
  browser.on("error", fallback);
  browser.unref();
}

const { url, open, desktopDir, desktop } = settings();
function bindError(err) {
  if (err.code === "EADDRINUSE") fail("Port " + url.port + " is already in use. Close the other application and try again.");
  fail("Could not listen on port " + url.port + ". Check the configured address and port.");
}
async function ready() {
  try {
    const response = await fetch(url.origin + "/sign-in", { redirect: "manual", signal: AbortSignal.timeout(30000) });
    await response.body?.cancel();
    if (!response.ok) fail("Check the dashboard configuration and restart.");
  } catch {
    fail("The sign-in page did not respond.");
  }
  if (desktopDir) publishDesktop(desktopDir, desktop);
  console.log("Daylens Dashboard ready at " + url.origin);
  if (open) openWindow(url.origin);
}

// Watch our own listener. Probing a busy port could open an unrelated application.
const loopback = ["127.0.0.1", "::1"];
const listening = channel("tracing:net.server.listen:asyncStart");
listening.subscribe(function start({ server, options }) {
  if (options.host !== url.hostname || options.port !== Number(url.port)) return;
  listening.unsubscribe(start);
  server.prependOnceListener("error", bindError);
  server.prependOnceListener("listening", () => {
    const bound = server.address().address;
    if (!loopback.includes(bound)) fail("The dashboard must run on this computer only.");
    // Windows browsers and desktop clients can resolve localhost to different address families.
    const other = createServer(socket => server.emit("connection", socket));
    other.once("error", err => ["EADDRNOTAVAIL", "EAFNOSUPPORT"].includes(err.code) ? ready() : bindError(err));
    other.listen(Number(url.port), bound === "::1" ? "127.0.0.1" : "::1", ready);
  });
});

// Next rewrites loopback IPs to localhost. Keep Clerk and Next on that same host.
lookup(url.hostname, { all: true }, (err, addresses) => {
  if (err || !addresses.length || addresses.some(a => !loopback.includes(a.address))) {
    fail("Check that localhost points only to this computer.");
  }
  require("./web/server.js");
});
