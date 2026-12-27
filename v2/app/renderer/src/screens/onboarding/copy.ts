// What Enterprise's welcome and sign-in say.

export const WELCOME_STEPS = [
  { phase: 1, title: 'Your calendar fills itself in', lead: 'Meetings, documents and email become your day, grouped by client.' },
  { phase: 2, title: 'Calls are picked up for you', lead: 'Teams calls land in your day on their own.' },
  { phase: 3, title: 'Ask about any day', lead: 'Chat answers from what you worked on.' },
] as const

// The last page, before anything is recorded, and Settings › Account. It must stay true of what syncs.
export const firmSees = (firm: string) => `What ${firm} sees`
export const FIRM_SEES = [
  ['today', 'When you work for a client, including right now'],
  ['apps', 'The app and the kind of work, like Excel or a meeting'],
  ['directory', 'The client and project'],
  ['pencil', 'Anything you change or write in an entry'],
] as const
export const FIRM_NEVER_SEES = [
  ['lock', 'Time that matches no client, unless you add it'],
  ['doc', 'Window titles or file names'],
  ['globe', 'Websites you visit'],
  ['mic', 'Screenshots, sound, or what you type in other apps'],
] as const
export const FIRM_WHO = 'Your firm’s owner, admins and anyone they give access see this as you work. Whoever approves your week sees it once you send it.'
export const FIRM_WHEN = 'Keep any session private in Today. Pause any time in Settings.'

export const WRONG_CODE = 'That code didn’t work. Try the newest email.'

/** The countdown in place of Resend code until another code can be sent. */
export const resendIn = (seconds: number) => `Resend in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
