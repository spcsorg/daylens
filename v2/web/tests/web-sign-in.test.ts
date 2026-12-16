import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { afterEach, expect, it, vi } from "vitest";
import { sendCode, verifyCode, wrongCode } from "@/app/sign-in/code";
import { webSignIn } from "@/lib/web-config";
import { config } from "@/proxy";

vi.mock("@clerk/nextjs/server", () => ({ clerkMiddleware: vi.fn() }));

afterEach(() => { vi.unstubAllEnvs(); });

it("requires a trusted site origin and both Clerk keys and leaves desktop routes untouched", () => {
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_" + Buffer.from("login.example.test$").toString("base64"));
  vi.stubEnv("CLERK_SECRET_KEY", "test-only");
  for (const value of ["", "invalid", "http://work.example", "https://work.example/path", "https://someone@work.example"]) {
    vi.stubEnv("DAYLENS_WEB_URL", value);
    expect(webSignIn()).toBeNull();
  }
  vi.stubEnv("DAYLENS_WEB_URL", "https://work.example/");
  expect(webSignIn()).toEqual({ origin: "https://work.example", issuer: "https://login.example.test" });
  vi.stubEnv("CLERK_SECRET_KEY", "");
  expect(webSignIn()).toBeNull();
  for (const url of ["/sign-in", "/overview", "/export/people"]) expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
  for (const url of ["/api/desktop/me", "/api/desktop/sync"]) expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
});

it("sends only an email code and activates only a complete sign-in with six digits", async () => {
  const ok = { error: null };
  const signIn = {
    status: "complete" as const,
    create: vi.fn().mockResolvedValue(ok),
    emailCode: { sendCode: vi.fn().mockResolvedValue(ok), verifyCode: vi.fn().mockResolvedValue(ok) },
    finalize: vi.fn().mockResolvedValue(ok),
  };
  const email = "staff@example.test";
  signIn.create.mockResolvedValueOnce({ error: { code: "not_found" } });
  expect(await sendCode(signIn, email)).toBeTruthy();
  expect(signIn.emailCode.sendCode).not.toHaveBeenCalled();
  expect(await sendCode(signIn, email)).toBeNull();
  expect(signIn.create).toHaveBeenCalledWith({ identifier: email });
  expect(signIn.emailCode.sendCode).toHaveBeenCalledWith({ emailAddress: email });
  expect(await verifyCode(signIn, "12345")).toBe(wrongCode);
  expect(signIn.emailCode.verifyCode).not.toHaveBeenCalled();
  signIn.emailCode.verifyCode.mockResolvedValueOnce({ error: { code: "incorrect" } });
  expect(await verifyCode(signIn, "111111")).toBe(wrongCode);
  expect(await verifyCode({ ...signIn, status: "needs_second_factor" }, "424242")).toBeTruthy();
  expect(signIn.finalize).not.toHaveBeenCalled();
  expect(await verifyCode(signIn, "424242")).toBeNull();
  expect(signIn.emailCode.verifyCode).toHaveBeenLastCalledWith({ code: "424242" });
  expect(signIn.finalize).toHaveBeenCalledOnce();
});
