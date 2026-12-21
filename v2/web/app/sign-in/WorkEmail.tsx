"use client";

import { ClerkFailed, useClerk, useSignIn } from "@clerk/nextjs";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { webEvent } from "@/lib/productEvents";
import { expiredCode, sendCode, verifyCode, wrongCode } from "./code";
import {
  applyOtpInput,
  clearOtpAfterAnimation,
  digitsOnly,
  INITIAL_OTP,
  otpClassName,
  pastedCode,
  WRONG_CODE_HOLD_MS,
  type OtpState,
} from "./otp";
import { SignInShell } from "./SignInStage";

export function WorkEmail() {
  const { signIn } = useSignIn();
  const { loaded } = useClerk();
  const [email, setEmail] = useState("");
  const [checking, setChecking] = useState(false);
  const [otp, setOtp] = useState<OtpState>(INITIAL_OTP);
  const [busy, setBusy] = useState<"send" | "verify" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const keepCode = () => {
    clearTimeout(hold.current);
    setOtp((state) => (state.clearing ? { ...state, clearing: false } : state));
  };

  useEffect(() => () => clearTimeout(hold.current), []);

  useEffect(() => {
    if (!seconds) return;
    const timer = setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);

  async function submit(digits?: string) {
    if (busy || !loaded) return;
    if (digits === undefined && checking && seconds > 0) return;
    if (digits !== undefined && digits.length !== 6) return;
    keepCode();
    setBusy(digits === undefined ? "send" : "verify");
    setError(null);
    try {
      if (digits === undefined) void webEvent("code_requested");
      const address = email.trim();
      const message = digits === undefined ? await sendCode(signIn, address) : await verifyCode(signIn, digits);
      if (message) {
        void webEvent("sign_in_failed");
        setError(message);
        if (message === expiredCode) setSeconds(0);
        field.current?.select();
        if (message === wrongCode) {
          hold.current = setTimeout(() => setOtp((state) => ({ ...state, clearing: true })), WRONG_CODE_HOLD_MS);
        }
      } else if (digits === undefined) {
        void webEvent("code_sent");
        setEmail(address);
        setOtp(INITIAL_OTP);
        setChecking(true);
        setSeconds(60);
        field.current?.focus();
      }
    } catch {
      void webEvent("sign_in_failed");
      setError("We couldn’t connect. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  const invalid = error === wrongCode;

  function inputCode(value: string) {
    clearTimeout(hold.current);
    const digits = digitsOnly(value);
    setOtp((state) => applyOtpInput(state, value, invalid));
    setError(null);
    if (digits.length === 6) void submit(digits);
  }

  function changeEmail() {
    if (busy) return;
    clearTimeout(hold.current);
    void signIn.reset();
    setChecking(false);
    setSeconds(0);
    setOtp(INITIAL_OTP);
    setError(null);
  }

  const submitting = busy === (checking ? "verify" : "send");

  return (
    <SignInShell step={checking ? "code" : "email"}>
      <form
        className="wl-content wl-sign-in"
        aria-busy={!!busy}
        onSubmit={(event) => { event.preventDefault(); void submit(checking ? otp.code : undefined); }}
        onKeyDown={(event) => { if (checking && event.key === "Escape") changeEmail(); }}
      >
        <div className="wl-heading" key={String(checking)}>
          <h1>{checking ? "Check your email" : "Sign in"}</h1>
          <p>{checking ? `Enter the 6-digit code sent to ${email}.` : "Use your work email and we’ll send you a code."}</p>
        </div>
        <div className="wl-field">
          {checking ? (
            <div className={otpClassName(busy, otp.clearing)} aria-invalid={invalid}>
              <input
                ref={field}
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                aria-label="6-digit code"
                aria-invalid={invalid}
                aria-describedby={error ? "login-error" : undefined}
                readOnly={!!busy}
                value={otp.code}
                onChange={(event) => inputCode(event.target.value)}
                onSelect={(event) => {
                  const pos = event.currentTarget.selectionStart ?? 0;
                  setOtp((state) => (state.cursor === pos ? state : { ...state, cursor: pos }));
                }}
                onPaste={(event) => {
                  const digits = pastedCode(event.clipboardData.getData("text"));
                  if (!busy && digits) {
                    event.preventDefault();
                    inputCode(digits);
                  }
                }}
              />
              {Array.from({ length: 6 }, (_, i) => (
                <span
                  key={i}
                  aria-hidden="true"
                  className={i === otp.cursor ? "current" : undefined}
                  style={{ "--i": i } as CSSProperties}
                  onAnimationEnd={(event) => {
                    if (i === 0 && event.animationName === "wl-code-clear") setOtp(clearOtpAfterAnimation);
                  }}
                >
                  {otp.code[i] && <i key={`${otp.attempt}:${i}`}>{otp.code[i]}</i>}
                </span>
              ))}
            </div>
          ) : (
            <label className="wl-email">
              Work email
              <input
                autoFocus
                type="email"
                autoComplete="email"
                required
                maxLength={254}
                readOnly={!!busy}
                value={email}
                aria-describedby={error ? "login-error" : undefined}
                onChange={(event) => { setError(null); setEmail(event.target.value); }}
              />
            </label>
          )}
          {error && <p id="login-error" role="alert">{error}</p>}
          <ClerkFailed><p role="alert">Sign-in couldn’t load. Refresh this page and try again.</p></ClerkFailed>
        </div>
        <div className="wl-actions">
          <button
            className="btn primary wl-continue"
            type="submit"
            aria-busy={submitting || undefined}
            disabled={!loaded || !!busy || (checking && otp.code.length !== 6)}
          >
            Continue
          </button>
        </div>
        <div className="wl-legal">
          <a href="https://christian-tonny.dev/daylens/terms" target="_blank" rel="noreferrer">Terms</a>
          <a href="https://christian-tonny.dev/daylens/work-privacy" target="_blank" rel="noreferrer">Privacy policy</a>
        </div>
        {checking && (
          <div className="wl-code-links">
            <button type="button" disabled={!!busy || seconds > 0} onClick={() => void submit()}>
              {seconds ? `Resend code in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` : "Resend code"}
            </button>
            <button type="button" disabled={!!busy} onClick={changeEmail}>Use a different email</button>
          </div>
        )}
      </form>
    </SignInShell>
  );
}
