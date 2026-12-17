/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require("node:child_process");
const { constants, copyFileSync, cpSync, mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

const web = path.resolve(__dirname, "..");
const output = path.join(web, ".next/dashboard");
const root = mkdtempSync(path.join(tmpdir(), "daylens-build-"));
const build = path.join(root, "web");
const copy = (from, to, dereference = false) => cpSync(from, to, {
  recursive: true,
  dereference,
  mode: constants.COPYFILE_FICLONE,
  filter: (file) => !path.basename(file).toLowerCase().startsWith(".env"),
});

try {
  // Next reads local env files at build time and copies some into standalone output.
  for (const entry of ["app", "lib", "node_modules", "package.json", "tsconfig.json", "next.config.ts",
    "proxy.ts", "instrumentation.ts", "instrumentation-client.ts", "../app/shared", "../app/renderer/src"]) {
    copy(path.join(web, entry), path.join(build, entry));
  }
  const env = { ...process.env, DAYLENS_LOCAL_BUILD: "1", NEXT_TELEMETRY_DISABLED: "1" };
  for (const name of Object.keys(env)) {
    if (/^(NEXT_PUBLIC_|CLERK_|DATABASE_URL|DAYLENS_WEB_URL|DAYLENS_DEV_SIGN_IN)/i.test(name)) delete env[name];
  }
  execFileSync(process.execPath, ["node_modules/next/dist/bin/next", "build"], { cwd: build, env, stdio: "inherit" });

  rmSync(output, { recursive: true, force: true });
  // Next links pg and pdfkit into its generated server. A portable ZIP needs the actual files.
  copy(path.join(build, ".next/standalone"), output, true);
  copy(path.join(build, ".next/static"), path.join(output, "web/.next/static"));
  copyFileSync(process.execPath, path.join(output, process.platform === "win32" ? "node.exe" : "node"));
  for (const name of ["start.cjs", "Daylens Dashboard.cmd"]) {
    copyFileSync(path.join(__dirname, name), path.join(output, name));
  }
  console.log(output);
} finally {
  rmSync(root, { recursive: true, force: true });
}
