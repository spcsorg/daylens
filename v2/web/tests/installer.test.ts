import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/desktop/update/route";
import { installerLink } from "@/app/start/actions";
import Start from "@/app/start/page";
import { WindowsSteps } from "@/app/start/Start";
import { currentSession, webIdentity } from "@/lib/auth";
import { appDb } from "@/lib/db/client";
import { requireSession } from "@/lib/session";
import { webSignIn } from "@/lib/web-config";
import { authenticateDesktop } from "@/lib/work-email";
import { seededDatabase } from "./db";

const agent = vi.hoisted(() => ({ value: "" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": agent.value }) }));
vi.mock("@/lib/auth", () => ({ currentSession: vi.fn(), webIdentity: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/web-config", () => ({ webSignIn: vi.fn() }));
vi.mock("@/lib/work-email", () => ({ authenticateDesktop: vi.fn() }));
vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));
vi.mock("@/app/sign-in/WorkEmail", () => ({ WorkEmail: ({ next }: { next: string }) => `sign in, then ${next}` }));

const release = { version: "2.0.0-beta.4", sha512: "A".repeat(86) + "==", size: 118 };
const windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/143.0";
const bucket = vi.fn<typeof fetch>();
let env: Awaited<ReturnType<typeof seededDatabase>>;
const person = (role: string) => env.tables.members.find((m) => m.role === role && m.status === "active")!;

beforeAll(async () => { env = await seededDatabase(); });
afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

beforeEach(() => {
  vi.stubEnv("INSTALLER_BUCKET_ENDPOINT", "https://storage.example.test");
  vi.stubEnv("INSTALLER_BUCKET", "installers");
  vi.stubEnv("INSTALLER_BUCKET_KEY_ID", "key");
  vi.stubEnv("INSTALLER_BUCKET_SECRET", "example-secret");
  vi.stubGlobal("fetch", bucket);
  bucket.mockImplementation(async () => Response.json(release));
  agent.value = windows;
  vi.mocked(appDb).mockReturnValue(env.db);
  vi.mocked(webSignIn).mockReturnValue({ origin: "https://work.example.test", issuer: "https://login.example.test" });
  vi.mocked(webIdentity).mockResolvedValue({ status: 200, member: {} } as never);
  vi.mocked(requireSession).mockResolvedValue({ memberId: person("employee").id });
  vi.mocked(currentSession).mockResolvedValue({ memberId: person("employee").id });
  vi.mocked(authenticateDesktop).mockResolvedValue({ status: 200, member: {} } as never);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const ask = (platform = "win32") => GET(new Request("https://work.example.test/api/desktop/update?platform=" + platform));
const page = async () => renderToStaticMarkup(createElement("div", null, await Start()));

it("answers a signed-in app with the newest version for its system and a short link to it", async () => {
  for (const [platform, kind] of [["win32", "exe"], ["darwin", "zip"]] as const) {
    const answer = await ask(platform);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const { url, ...rest } = await answer.json() as { url: string };
    expect(rest).toEqual(release);
    expect(new URL(url).host).toBe("installers.storage.example.test");
    expect(new URL(url).pathname).toBe(`/daylens-enterprise/Daylens-Enterprise-2.0.0-beta.4.${kind}`);
    expect(new URL(url).searchParams.get("X-Amz-Expires")).toBe("300");
    expect(url).not.toContain("example-secret");
    expect(String(bucket.mock.lastCall![0])).toContain(`latest-${platform}.json`);
  }
});

it("offers nothing without a bucket, a published version or a known system, and says when it can't tell", async () => {
  bucket.mockResolvedValueOnce(new Response(null, { status: 404 }));
  expect(await (await ask()).json()).toEqual({});
  expect(await (await ask("linux")).json()).toEqual({});
  for (const wrong of [new Response(null, { status: 403 }), Response.json({ version: "2.0.0-beta.4" })]) {
    bucket.mockResolvedValueOnce(wrong);
    expect((await ask()).status).toBe(503);
  }
  bucket.mockRejectedValueOnce(new Error("offline"));
  expect((await ask()).status).toBe(503);
  vi.stubEnv("INSTALLER_BUCKET_SECRET", "");
  expect(await (await ask()).json()).toEqual({});
});

it("gives no link to an app or a browser whose person isn't in the firm", async () => {
  for (const status of [401, 403, 503] as const) {
    vi.mocked(authenticateDesktop).mockResolvedValueOnce({ status });
    const answer = await ask();
    expect(answer.status).toBe(status);
    expect(await answer.json()).toEqual({ error: "denied" });
  }
  vi.mocked(currentSession).mockResolvedValueOnce(null);
  expect(await installerLink()).toBeNull();
  expect(bucket).not.toHaveBeenCalled();
  expect(await installerLink()).toContain("Daylens-Enterprise-2.0.0-beta.4.exe");
  bucket.mockRejectedValueOnce(new Error("offline"));
  expect(await installerLink()).toBeNull();
});

it("asks for a sign-in first and comes back to the download", async () => {
  vi.mocked(webIdentity).mockResolvedValueOnce(null);
  expect(await page()).toContain("sign in, then /start");
  // Someone signed in who isn't in the firm goes where every page sends them.
  vi.mocked(webIdentity).mockResolvedValueOnce({ status: 403 });
  vi.mocked(requireSession).mockRejectedValueOnce(new Error("NEXT_REDIRECT"));
  await expect(page()).rejects.toThrow("NEXT_REDIRECT");
});

it("returns to sign-in if membership disappears after the session check", async () => {
  vi.mocked(requireSession).mockResolvedValueOnce({ memberId: "00000000-0000-4000-8000-000000000000" });
  await expect(page()).rejects.toThrow("NEXT_REDIRECT");
});

it("offers the right download on Mac and Windows, and names the firm", async () => {
  const html = await page();
  expect(html).toContain("Get Daylens on this computer");
  expect(html).toContain("Download for Windows");
  expect(html).toContain(env.tables.orgs[0]!.name.replaceAll("&", "&amp;"));
  agent.value = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15";
  expect(await page()).toContain("Download for Mac");
  expect(await installerLink("darwin")).toContain("Daylens-Enterprise-2.0.0-beta.4.zip");
  agent.value = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Mobile/15E148";
  expect(await page()).not.toContain("Download for Mac");
  agent.value = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Mobile/15E148";
  const phone = await page();
  expect(phone).toContain("Open this on your work computer");
  expect(phone).not.toContain("Download for Windows");
});

it("shows the uncommon-download menu only in Edge, and the Windows warning in both browsers", async () => {
  for (const edge of [true, false]) {
    agent.value = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0 Safari/537.36${edge ? " Edg/143.0" : ""}`;
    const download = (await Start()).props.children;
    expect(download.props.edge).toBe(edge);
    const html = renderToStaticMarkup(createElement(WindowsSteps, download.props));
    expect(html).toContain("Windows protected your PC");
    expect(html).toContain("More info");
    expect(html).toContain("Run anyway");
    if (edge) {
      expect(html).toContain("isn’t commonly downloaded");
      expect(html).toContain("More actions, Keep, then the arrow next to Delete and Keep anyway");
      expect(html).toContain("Open file");
    } else {
      expect(html).not.toContain("Keep");
      expect(html).toContain("open the Daylens Enterprise file");
    }
  }
});
