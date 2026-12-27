import { afterEach, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ after: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("reports browser and server failures without copying exceptions or request context", async () => {
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://" + "b".repeat(32) + "@o1.ingest.us.sentry.io/42");
  const send = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal("fetch", send);
  const browser = new EventTarget();
  vi.stubGlobal("window", browser);
  await import("@/instrumentation-client");
  browser.dispatchEvent(Object.assign(new Event("error"), { message: "sample work title" }));
  const { onRequestError } = await import("@/instrumentation");
  type Args = Parameters<typeof onRequestError>;
  await onRequestError(
    new Error("private@example.test") as Args[0],
    { path: "/sample?code=123456", method: "GET", headers: { authorization: "Bearer sample" } } as Args[1],
    { routeType: "render", routePath: "/private" } as Args[2],
  );
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]![1].body).toContain("BrowserException");
  expect(send.mock.calls[1]![1].body).toContain("NextRender");
  expect(JSON.stringify(send.mock.calls)).not.toMatch(/sample|private|123456|authorization|Bearer|stacktrace/);
});

it("lets a page refuse Back before the router hears of it", async () => {
  const browser = new EventTarget();
  vi.stubGlobal("window", browser);
  await import("@/instrumentation-client");
  const router = vi.fn();
  browser.addEventListener("popstate", router);
  browser.dispatchEvent(new Event("popstate"));
  expect(router).toHaveBeenCalledTimes(1);
  const refuse = (event: Event) => event.preventDefault();
  browser.addEventListener("daylens:moved", refuse);
  browser.dispatchEvent(new Event("popstate"));
  expect(router).toHaveBeenCalledTimes(1);
  browser.removeEventListener("daylens:moved", refuse);
  browser.dispatchEvent(new Event("popstate"));
  expect(router).toHaveBeenCalledTimes(2);
});
