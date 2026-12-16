"use client";

import { ClerkFailed, useClerk, useSignIn } from "@clerk/nextjs";
import { useEffect, useRef, useState } from "react";
import { webEvent } from "@/lib/productEvents";
import { expiredCode, sendCode, verifyCode, wrongCode } from "./code";

export function WorkEmail() {
  const { signIn } = useSignIn();
  const { loaded } = useClerk();
  const [email, setEmail] = useState("");
  const [checking, setChecking] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(0);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!seconds) return;
    const timer = setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);

  async function submit(digits?: string) {
    if (busy || !loaded) return;
    setBusy(true);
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
      } else if (digits === undefined) {
        void webEvent("code_sent");
        setEmail(address);
        setCode("");
        setChecking(true);
        setSeconds(60);
        field.current?.focus();
      }
    } catch {
      void webEvent("sign_in_failed");
      setError("We couldn’t connect. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  function changeEmail() {
    if (busy) return;
    void signIn.reset();
    setChecking(false);
    setSeconds(0);
    setCode("");
    setError(null);
  }

  return (
    <form className="wl-content wl-sign-in" aria-busy={busy}
      onSubmit={(event) => { event.preventDefault(); void submit(checking ? code : undefined); }}
      onKeyDown={(event) => { if (checking && event.key === "Escape") changeEmail(); }}>
      <div className="wl-heading">
        <h1>{checking ? "Check your email" : "Sign in"}</h1>
        <p>{checking ? `Enter the 6-digit code sent to ${email}.` : "Use your work email and we’ll send you a code."}</p>
      </div>
      <div className="wl-field">
        {checking ? (
          <div className="wl-code" aria-invalid={error === wrongCode}>
            <input ref={field} autoFocus inputMode="numeric" autoComplete="one-time-code" aria-label="6-digit code"
              aria-invalid={error === wrongCode} aria-describedby={error ? "login-error" : undefined}
              readOnly={busy} value={code} onChange={(event) => {
                const digits = event.target.value.replace(/\D/g, "").slice(0, 6);
                setCode(digits);
                setError(null);
                if (digits.length === 6) void submit(digits);
              }} />
            {Array.from({ length: 6 }, (_, i) => (
              <span key={i} aria-hidden="true" className={i === code.length ? "current" : undefined}>{code[i]}</span>
            ))}
          </div>
        ) : (
          <label className="wl-email">
            Work email
            <input autoFocus type="email" autoComplete="email" required maxLength={254} readOnly={busy} value={email}
              aria-describedby={error ? "login-error" : undefined} onChange={(event) => { setError(null); setEmail(event.target.value); }} />
          </label>
        )}
        {error && <p id="login-error" role="alert">{error}</p>}
        <ClerkFailed><p role="alert">Sign-in couldn’t load. Refresh this page and try again.</p></ClerkFailed>
      </div>
      <div className="wl-actions">
        <button className="btn primary wl-continue" type="submit" disabled={!loaded || busy || (checking && code.length !== 6)}>Continue</button>
      </div>
      {checking && (
        <div className="wl-code-links">
          <button type="button" disabled={busy || seconds > 0} onClick={() => void submit()}>
            {seconds ? `Resend code in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` : "Resend code"}
          </button>
          <button type="button" disabled={busy} onClick={changeEmail}>Use a different email</button>
        </div>
      )}
    </form>
  );
}
