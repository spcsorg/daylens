import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import Desktop from "@/app/sign-in/desktop/page";

const { identity, signOut } = vi.hoisted(() => ({ identity: vi.fn(), signOut: vi.fn<(props: { redirectUrl: string }) => null>(() => null) }));
vi.mock("@/lib/auth", () => ({ webIdentity: identity }));
vi.mock("@/lib/web-config", () => ({ webSignIn: () => ({ origin: "https://work.example" }) }));
vi.mock("@clerk/nextjs", () => ({ SignOutButton: signOut }));
vi.mock("next/navigation", () => ({ redirect: (target: string) => { throw new Error("Unexpected redirect to " + target); } }));

const params = { port: "51861", state: "s".repeat(43), challenge: "c".repeat(43) };
const next = "/sign-in/desktop?" + new URLSearchParams(params);

it.each([401, 403, 503])("keeps the desktop return on retry or account change after %s", async (status) => {
  identity.mockResolvedValueOnce({ status });
  const page = await Desktop({ searchParams: Promise.resolve({ ...params, arbitrary: "ignored" }) });
  const html = renderToStaticMarkup(page);
  expect(html).toContain(status === 503 ? "We couldn’t check your access" : "This account can’t sign in");
  expect(html).toContain(`href="${next.replaceAll("&", "&amp;")}"`);
  expect(signOut.mock.lastCall?.[0].redirectUrl).toBe(next);
  expect(html).not.toContain("ignored");
});

it("asks someone with a stale link to start again in the app", async () => {
  const html = renderToStaticMarkup(await Desktop({ searchParams: Promise.resolve({}) }));
  expect(html).toContain("Start in Daylens");
  expect(html).not.toContain("Continue to Daylens");
});
