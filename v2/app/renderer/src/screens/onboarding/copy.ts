// What Enterprise's welcome and sign-in say.

/** By first name, when the firm gave one. */
export const welcomeTitle = (name = '') => {
  const first = name.trim().split(/\s+/)[0]!
  return first && !first.includes('@') ? `Welcome, ${first}` : 'Welcome'
}
export const WELCOME_LEAD = 'Daylens puts client work in your timesheet.'
export const WELCOME_ROWS = [
  ['clients', 'Work as usual', 'Daylens matches time to clients and projects.'],
  ['calendar', 'Review your week', 'Check the entries and add anything missing.'],
  ['send', 'Send for approval', 'Send your week when it’s ready.'],
] as const

// Settings › Account, and the web's /start. It must stay true of what syncs.
export const firmSees = (firm: string) => `What ${firm} sees`
export const FIRM_SEES = [
  ['today', 'When you work for a client, from the next day'],
  ['apps', 'The apps you used, time in each and the task, like preparing a VAT return'],
  ['directory', 'The client, the project if known and whether Daylens matched it'],
  ['pencil', 'Anything you change or write in an entry'],
] as const
export const OFF_DASHBOARD = 'What stays off the dashboard'
export const PRIVATE_ITEMS = [
  ['lock', 'Time that matches no client, unless you add it'],
  ['doc', 'Window titles or file names'],
  ['globe', 'Websites you visit'],
  ['mic', 'Screenshots, sound, or what you type in other apps'],
] as const
export const FIRM_WHO = 'The owner and managers with access to your team see your work the next day, or sooner if you send it. Your approver sees your week once you send it. HR can see your name, work email, whether you’ve joined and sent your week, and the total hours you sent.'
export const FIRM_WEEK = 'Saving or sending a week shares its hours, tasks and notes with your firm. Your reviewers see why you ask for a change, including requests you authorize in Claude.'
export const FIRM_FOLDERS = 'Your firm’s server saves your department and client choices to put your usual work first. They don’t change your assignments.'
export const FIRM_CHAT = 'If your firm offers both options, Daylens uses your signed-in Claude Code account or asks before using firm-hosted Chat. When you ask in firm-hosted Chat, your firm’s server passes the conversation and relevant activity to Anthropic. This can include titles, file names and web addresses. They stay out of the dashboard.'
export const FIRM_WHEN = 'Keep any session private in Today. Pause any time in Settings. Recording & privacy lists the apps your firm excludes.'
export const FIRM_TRANSFER = 'If you choose to add personal history, work that matches a client can sync to your firm, even from before you joined.'

export const WRONG_CODE = 'That code didn’t work. Try the newest email.'

/** The countdown in place of Resend code until another code can be sent. */
export const resendIn = (seconds: number) => `Resend in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
