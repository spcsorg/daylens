import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { unstable_doesMiddlewareMatch, unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { afterEach, expect, it, vi } from "vitest";
import { assetUrl } from "../../app/renderer/src/screens/onboarding/Preview";
import { sendCode, verifyCode, wrongCode } from "@/app/sign-in/code";
import {
  applyOtpInput,
  clearOtpAfterAnimation,
  INITIAL_OTP,
  otpClassName,
  pastedCode,
  WRONG_CODE_HOLD_MS,
} from "@/app/sign-in/otp";
import { signInPhases, SignInShell } from "@/app/sign-in/SignInStage";
import { webSignIn } from "@/lib/web-config";
import nextConfig from "@/next.config";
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

it("tells the browser never to show a page, an export or a desktop answer inside another site's frame, never to guess a file's type, and to keep to HTTPS", async () => {
  for (const path of ["/", "/sign-in", "/settings?tab=members", "/people/1/2", "/export/people", "/api/desktop/sync"]) {
    const { headers } = await unstable_getResponseFromNextConfig({ url: "https://work.example" + path, nextConfig });
    expect(headers.get("content-security-policy"), path).toBe("frame-ancestors 'none'");
    expect(headers.get("x-frame-options"), path).toBe("DENY");
    expect(headers.get("x-content-type-options"), path).toBe("nosniff");
    expect(headers.get("strict-transport-security"), path).toBe("max-age=31536000");
  }
  expect(nextConfig.poweredByHeader).toBe(false);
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

it("renders the desktop Sky and Preview cards during SSR and progresses from email dawn to code morning", () => {
  expect(assetUrl("/assets/doc.svg")).toBe("/assets/doc.svg");
  expect(assetUrl({ src: "/_next/static/media/doc.svg" })).toBe("/_next/static/media/doc.svg");
  expect(signInPhases("email")).toEqual({ sky: 0, preview: 1 });
  expect(signInPhases("code")).toEqual({ sky: 1, preview: 2 });

  const emailProps = { step: "email" as const, children: "form" };
  const emailHtml = renderToStaticMarkup(createElement(SignInShell, emailProps));
  expect(emailHtml).toContain('data-phase="0"');
  expect(emailHtml).toContain('data-sky-phase="0"');
  expect(emailHtml).toContain('data-preview-phase="1"');
  expect(emailHtml).not.toContain('class="wl-sky"');
  expect(emailHtml).toContain("Reviewed sales forecasts");
  expect(emailHtml).toContain("2h 45m");
  expect(emailHtml).not.toContain("Tax planning call");
  expect(emailHtml).not.toContain("[object Object]");

  const codeProps = { step: "code" as const, children: "code" };
  const codeHtml = renderToStaticMarkup(createElement(SignInShell, codeProps));
  expect(codeHtml).toContain('data-phase="1"');
  expect(codeHtml).toContain('data-sky-phase="1"');
  expect(codeHtml).toContain('data-preview-phase="2"');
  expect(codeHtml).not.toContain('class="wl-sky"');
  expect(codeHtml).toContain("Tax planning call");
  expect(codeHtml).toContain("3h 45m");
  expect(codeHtml).not.toContain("[object Object]");
});

it("keeps the same lake beside the installer and desktop browser confirmation", () => {
  const props = { desktop: true, children: "Continue to Daylens" };
  const html = renderToStaticMarkup(createElement(SignInShell, props));
  expect(html).toContain('class="daylight"');
  expect(html).toContain('class="paper-pane">Continue to Daylens');
  expect(html).not.toContain('data-preview-phase');
});

it("handles animated OTP typing, pasting, deleting and wrong-code clearing state transitions", () => {
  expect(WRONG_CODE_HOLD_MS).toBe(700);
  expect(pastedCode("424 242")).toBe("424242");
  expect(pastedCode("424-242")).toBe("424242");
  expect(pastedCode("12345")).toBeNull();
  expect(pastedCode("1234567")).toBeNull();

  let state = applyOtpInput(INITIAL_OTP, "12a3", false);
  expect(state).toEqual({ code: "123", cursor: 3, clearing: false, attempt: 0 });
  state = applyOtpInput(state, "12", false);
  expect(state).toEqual({ code: "12", cursor: 2, clearing: false, attempt: 0 });

  expect(otpClassName("verify", false)).toBe("wl-code checking");
  expect(otpClassName(null, true)).toBe("wl-code clearing");
  expect(otpClassName(null, false)).toBe("wl-code");

  const clearing = { ...applyOtpInput(state, "111111", false), clearing: true };
  expect(clearOtpAfterAnimation(clearing)).toEqual({ code: "", cursor: 0, clearing: false, attempt: 0 });

  const retried = applyOtpInput(clearing, "4", true);
  expect(retried).toEqual({ code: "4", cursor: 1, clearing: false, attempt: 1 });
});

it("preserves web sign-in animations, dark-mode card ink and Docker/TS shared onboarding wiring", () => {
  const webRoot = path.resolve(import.meta.dirname, "..");
  const css = readFileSync(path.join(webRoot, "app/sign-in/work-email.css"), "utf8");
  expect(css).not.toContain("animation: none");
  expect(css).not.toContain("transition: none");
  expect(css).not.toContain("color-scheme: light");
  expect(css).not.toContain(".wl-stage::before");
  const welcome = readFileSync(path.join(webRoot, "../app/renderer/src/screens/onboarding/welcome.css"), "utf8");
  expect(welcome).toMatch(/\.wl-stage \{[^}]*--ink: #122b47/);

  const dockerfile = readFileSync(path.join(webRoot, "Dockerfile"), "utf8");
  for (const needed of ["Sky.tsx", "sunPath.ts", "Preview.tsx", "preview.css", "welcome.css", "sign-in.css", "onboarding/welcome"]) {
    expect(dockerfile).toContain(needed);
  }

  const tsconfig = JSON.parse(readFileSync(path.join(webRoot, "tsconfig.json"), "utf8")) as { compilerOptions?: { allowImportingTsExtensions?: boolean } };
  expect(tsconfig.compilerOptions?.allowImportingTsExtensions).toBe(true);
});
