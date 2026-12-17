/* eslint-disable @typescript-eslint/no-require-imports */
const { spawn } = require("node:child_process");
const { channel } = require("node:diagnostics_channel");
const { lookup } = require("node:dns");
const { existsSync, readFileSync } = require("node:fs");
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
  if (!/^pk_test_[\w-]+={0,2}$/.test(key) || !/^[a-z\d.-]+\.[a-z]+\$$/i.test(Buffer.from(key.slice(8), "base64url").toString()) ||
      !/^sk_test_\S+$/.test(env.CLERK_SECRET_KEY)) {
    fail("Check the Clerk test key pair in the private .env file.");
  }
  const db = URL.parse(env.DATABASE_URL);
  if (!db?.hostname || !["postgres:", "postgresql:"].includes(db.protocol)) {
    fail("Set DATABASE_URL to the firm's PostgreSQL connection string.");
  }

  for (const name of ["DATABASE_URL", "CLERK_SECRET_KEY", "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
    "NEXT_PUBLIC_POSTHOG_KEY", "NEXT_PUBLIC_POSTHOG_HOST", "NEXT_PUBLIC_SENTRY_DSN"]) {
    if (env[name]) process.env[name] = env[name];
    else delete process.env[name];
  }
  delete process.env.DAYLENS_DEV_SIGN_IN;
  Object.assign(process.env, { NODE_ENV: "production", HOSTNAME: url.hostname, PORT: url.port, DAYLENS_WEB_URL: url.origin });
  return { url, open: !values["no-open"] };
}

function openWindow(origin) {
  const edge = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]
    .filter(Boolean).map(dir => path.join(dir, "Microsoft/Edge/Application/msedge.exe")).find(file => existsSync(file));
  const fallback = () => console.log("Open " + origin + " in your browser.");
  if (!edge) return fallback();
  const env = { ...process.env };
  delete env.CLERK_SECRET_KEY;
  delete env.DATABASE_URL;
  const browser = spawn(edge, ["--app=" + origin], { detached: true, stdio: "ignore", env });
  browser.on("error", fallback);
  browser.unref();
}

const { url, open } = settings();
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
