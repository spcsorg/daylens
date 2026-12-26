// What Enterprise's welcome and sign-in say.

export const WELCOME_STEPS = [
  { phase: 1, title: 'Your calendar fills itself in', lead: 'Meetings, documents and email become your day, grouped by client.' },
  { phase: 2, title: 'Calls are picked up for you', lead: 'Teams calls land in your day on their own.' },
  { phase: 3, title: 'Change anything by asking', lead: 'Type a sentence to fix an entry.' },
] as const

/** Shown with the last step when a work account syncs. Settings says the same at more length. */
export const FIRM_GETS = 'Your firm gets times, apps, clients, projects and your edits, never window titles or browsing.'

export const WRONG_CODE = 'That code didn’t work. Try the newest email.'

/** The countdown in place of Resend code until another code can be sent. */
export const resendIn = (seconds: number) => `Resend in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
