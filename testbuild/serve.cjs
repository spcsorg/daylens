// The TEST build's own server: a database and the dashboard, on this computer only. It stops when it is told to.
const { execFileSync, spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PARTS = __dirname;
const DATA = path.join(os.homedir(), "Library", "Application Support", "Daylens Enterprise TEST Server");
const SHELL = path.join(os.homedir(), "Library", "Application Support", "Daylens V2 Shell Enterprise TEST");
const APP = path.join(PARTS, "Daylens Enterprise TEST.app", "Contents");
const at = (name) => path.join(DATA, name);
const PG = path.join(PARTS, "postgres", "bin");
const DB = "postgres://daylens@127.0.0.1:54873/daylens";
const ORIGIN = "http://localhost:4873";
const env = { HOME: os.homedir(), PATH: "/usr/bin:/bin", TMPDIR: process.env.TMPDIR ?? "/tmp", LANG: "en_US.UTF-8", DATABASE_URL: DB, DAYLENS_DEV_SIGN_IN: "1", DAYLENS_WEB_URL: ORIGIN };
if (process.env.TZ) env.TZ = process.env.TZ;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (line) => console.log(new Date().toISOString(), line);

let database, web, stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  rmSync(at("ready"), { force: true });
  const gone = (child) => !child || child.exitCode !== null || child.signalCode ? null : new Promise((r) => child.once("exit", r));
  const webGone = gone(web), databaseGone = gone(database);
  web?.kill("SIGTERM");
  await Promise.race([webGone, wait(3000)]);
  web?.kill("SIGKILL");
  database?.kill("SIGINT");
  await Promise.race([databaseGone, wait(10_000)]);
  rmSync(at("pid"), { force: true });
  log("stopped");
  process.exit(code);
}
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => void stop(0));

function start(name, file, args, more = {}) {
  const child = spawn(file, args, { env: { ...env, ...more }, stdio: "inherit" });
  child.once("error", (e) => void failed(e));
  child.once("exit", (code, signal) => { if (!stopping) void failed(new Error(`${name} stopped (${code ?? signal})`)); });
  return child;
}
async function failed(error) {
  if (stopping) return;
  log("failed " + (error.stack ?? error));
  writeFileSync(at("failed"), `Daylens TEST couldn’t start: ${error.message.split("\n")[0]}. The full story is in ${at("log.txt")}`);
  await stop(1);
}
async function until(what, check) {
  for (let i = 0; i < 240; i++) {
    if (stopping) return;
    if (await check()) return;
    await wait(250);
  }
  throw new Error(`${what} didn’t answer`);
}

(async () => {
  mkdirSync(DATA, { recursive: true });
  writeFileSync(at("pid"), String(process.pid));
  const first = !existsSync(at("filled"));
  if (first) {
    log("making the database");
    rmSync(at("db"), { recursive: true, force: true });
    execFileSync(path.join(PG, "initdb"), ["-D", at("db"), "-U", "daylens", "-A", "trust", "-E", "UTF8", "--locale=C", "--no-sync"], { env, stdio: "inherit" });
  }
  database = start("The database", path.join(PG, "postgres"), ["-D", at("db"), "-h", "127.0.0.1", "-p", "54873", "-c", "unix_socket_directories=", "-c", "max_connections=40"]);
  await until("The database", () => new Promise((r) => {
    const s = require("node:net").connect(54873, "127.0.0.1", () => { s.destroy(); r(true); });
    s.once("error", () => r(false));
  }));
  await wait(500);
  const node = process.execPath;
  if (first) {
    log("filling it with the invented firms");
    execFileSync(node, [path.join(PARTS, "test-firm.mjs"), path.join(PARTS, "drizzle"), at("days.json")], { env, stdio: "inherit" });
    const people = JSON.parse(readFileSync(at("days.json"), "utf8"));
    writeFileSync(at("days.json"), JSON.stringify({ ...people, shell: SHELL }));
    execFileSync(path.join(APP, "MacOS", "Daylens Enterprise TEST"), [path.join(APP, "Resources", "app.asar", "build", "app", "app", "tools", "testRecord.js"), at("days.json")], { env: { ...env, ELECTRON_RUN_AS_NODE: "1" }, stdio: "inherit" });
    writeFileSync(at("secret"), randomBytes(32).toString("base64"), { mode: 0o600 });
    writeFileSync(at("filled"), new Date().toISOString());
  }
  if (stopping) return;
  web = start("The dashboard", node, [path.join(PARTS, "server", "web", "server.js")], { NODE_ENV: "production", HOSTNAME: "localhost", PORT: "4873", ODOO_KEY_SECRET: readFileSync(at("secret"), "utf8"), NEXT_TELEMETRY_DISABLED: "1" });
  await until("The dashboard", () => fetch(ORIGIN + "/sign-in").then((r) => r.ok, () => false));
  if (stopping) return;
  writeFileSync(at("ready"), "");
  log("ready");
})().catch(failed);
