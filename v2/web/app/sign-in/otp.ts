// How long a wrong code stays on screen, red, before it clears from the right (sign-in.css).
export const WRONG_CODE_HOLD_MS = 700;

export interface OtpState {
  code: string;
  cursor: number;
  clearing: boolean;
  attempt: number;
}

export const INITIAL_OTP: OtpState = { code: "", cursor: 0, clearing: false, attempt: 0 };

export function digitsOnly(value: string): string {
  return value.replace(/\D/g, "").slice(0, 6);
}

export function pastedCode(text: string): string | null {
  const digits = text.replace(/\D/g, "");
  return digits.length === 6 ? digits : null;
}

// Typing or deleting over a wrong code starts a fresh attempt so each digit rises cleanly into its box.
export function applyOtpInput(state: OtpState, rawValue: string, wasInvalid: boolean): OtpState {
  const code = digitsOnly(rawValue);
  return {
    code,
    cursor: code.length,
    clearing: false,
    attempt: wasInvalid ? state.attempt + 1 : state.attempt,
  };
}

export function clearOtpAfterAnimation(state: OtpState): OtpState {
  return { ...state, code: "", cursor: 0, clearing: false };
}

export function otpClassName(busy: "send" | "verify" | null, clearing: boolean): string {
  return busy === "verify" ? "wl-code checking" : clearing ? "wl-code clearing" : "wl-code";
}
