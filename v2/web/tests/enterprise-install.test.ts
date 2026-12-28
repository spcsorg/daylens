import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/desktop/enterprise-install/route";

const installable = vi.hoisted(() => vi.fn());
vi.mock("@/lib/installer", () => ({ installable }));

const ask = (platform: string, address = "203.0.113.1") =>
  GET(new Request(`https://firm.example/api/desktop/enterprise-install?platform=${platform}`, { headers: { "x-real-ip": address } }));

beforeEach(() => {
  process.env.DAYLENS_ENTERPRISE_INSTALL = "1";
  installable.mockResolvedValue({ version: "2.0.0-beta.4", signature: generateKeyPairSync("ed25519").publicKey.type });
});
afterEach(() => {
  delete process.env.DAYLENS_ENTERPRISE_INSTALL;
  installable.mockReset();
});

it("gives the signed release for Mac and Windows without a sign-in", async () => {
  const response = await ask("darwin");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(installable).toHaveBeenCalledWith("darwin");
  expect((await ask("win32")).status).toBe(200);
});

it("is switched off by the dashboard's own setting, with no new app", async () => {
  delete process.env.DAYLENS_ENTERPRISE_INSTALL;
  expect((await ask("darwin", "203.0.113.2")).status).toBe(404);
  expect(installable).not.toHaveBeenCalled();
});

it("answers nothing else, and says nothing about a failure", async () => {
  expect((await ask("linux", "203.0.113.3")).status).toBe(404);
  installable.mockResolvedValue(null);
  expect((await ask("darwin", "203.0.113.3")).status).toBe(404);
  installable.mockRejectedValue(new Error("bucket keys"));
  const failed = await ask("darwin", "203.0.113.3");
  expect(failed.status).toBe(503);
  expect(await failed.json()).toEqual({ error: "unavailable" });
});

it("turns one address away after ten asks", async () => {
  for (let i = 0; i < 10; i++) expect((await ask("darwin", "203.0.113.4")).status).toBe(200);
  expect((await ask("darwin", "203.0.113.4")).status).toBe(429);
  expect((await ask("darwin", "203.0.113.5")).status).toBe(200);
});
