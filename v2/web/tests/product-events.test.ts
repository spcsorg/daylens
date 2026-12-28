import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ write: vi.fn(), after: vi.fn() }));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ memberId: "sample-member" }) }));
vi.mock("@/lib/data/my-week", () => ({ saveMyWeek: mocks.write }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.resetModules();
});

it("schedules an anonymous event only after a submitted week commits", async () => {
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_" + "sample".repeat(5));
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", "https://eu.i.posthog.com");
  const send = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal("fetch", send);
  const { saveWeek } = await import("@/app/my-week/actions");
  const { AccessError } = await import("@/lib/data/access");
  const input = { weekStart: "2031-01-06", version: 0, submit: true, lines: [] };
  expect(await saveWeek(input, "another-member")).toMatch(/sign-in changed/);
  expect(mocks.write).not.toHaveBeenCalled();
  mocks.write.mockRejectedValueOnce(new AccessError("denied"));
  expect(await saveWeek(input, "sample-member")).toBe("denied");
  expect(await saveWeek({ ...input, submit: false }, "sample-member")).toBeNull();
  expect(mocks.after).not.toHaveBeenCalled();
  expect(await saveWeek(input, "sample-member")).toBeNull();
  expect(mocks.after).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  await mocks.after.mock.calls[0]![0]();
  expect(send).toHaveBeenCalledOnce();
  const body = send.mock.calls[0]![1].body;
  expect(JSON.parse(body)).toMatchObject({ event: "week_submitted", properties: { source: "server" } });
  expect(body).not.toContain("sample-member");
  expect(body).not.toContain(input.weekStart);

  mocks.after.mockImplementation(() => { throw new Error("unavailable"); });
  expect(await saveWeek(input, "sample-member")).toBeNull();
});

it("uses the dashboard's public settings when the browser bundle was built without keys", async () => {
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", undefined);
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", undefined);
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", undefined);
  const dataset = {
    posthogKey: "phc_" + "sample".repeat(5),
    posthogHost: "https://us.i.posthog.com",
    sentryDsn: "https://" + "b".repeat(32) + "@o1.ingest.us.sentry.io/42",
  };
  const send = vi.fn().mockResolvedValue(new Response());
  const browser = new EventTarget();
  vi.stubGlobal("fetch", send);
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", { documentElement: { dataset } });
  const { webEvent } = await import("@/lib/productEvents");
  await import("@/instrumentation-client");
  await webEvent("reports_opened");
  browser.dispatchEvent(new Event("error"));
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    "https://us.i.posthog.com/i/v0/e/",
    "https://o1.ingest.us.sentry.io/api/42/envelope/",
  ]);
  expect(JSON.parse(send.mock.calls[0]![1].body)).toMatchObject({ api_key: dataset.posthogKey, properties: { source: "web" } });
});
