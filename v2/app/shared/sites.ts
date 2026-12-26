/** A browser's time on pages nothing names. */
export const OTHER_PAGES = 'Other pages'

// What people call a site, by its address.
const NAMES: [RegExp, string][] = [
  [/^mail\.google\.com$/, 'Gmail'],
  [/^google\.[a-z.]+$/, 'Google'],
  [/^docs\.google\.com$/, 'Google Docs'],
  [/^drive\.google\.com$/, 'Google Drive'],
  [/^calendar\.google\.com$/, 'Google Calendar'],
  [/^meet\.google\.com$/, 'Google Meet'],
  [/^maps\.google\.com$/, 'Google Maps'],
  [/^gemini\.google\.com$/, 'Gemini'],
  [/^messages\.google\.com$/, 'Google Messages'],
  [/^(m\.)?youtube\.com$|^youtu\.be$/, 'YouTube'],
  [/^music\.youtube\.com$/, 'YouTube Music'],
  [/^outlook\.(live|office|office365)\.com$|^outlook\.cloud\.microsoft$/, 'Outlook'],
  [/^teams\.(microsoft|live)\.com$/, 'Microsoft Teams'],
  [/^office\.com$/, 'Microsoft 365'],
  [/^admin\.(microsoft|cloud\.microsoft)(\.com)?$/, 'Microsoft Admin'],
  [/^web\.whatsapp\.com$/, 'WhatsApp'],
  [/^web\.telegram\.org$/, 'Telegram'],
  [/^(.+\.)?slack\.com$/, 'Slack'],
  [/^discord\.com$/, 'Discord'],
  [/^messenger\.com$/, 'Messenger'],
  [/^(.+\.)?zoom\.us$/, 'Zoom'],
  [/^github\.com$/, 'GitHub'],
  [/^gitlab\.com$/, 'GitLab'],
  [/^stackoverflow\.com$/, 'Stack Overflow'],
  [/^vercel\.com$/, 'Vercel'],
  [/^supabase\.com$/, 'Supabase'],
  [/^resend\.com$/, 'Resend'],
  [/^news\.ycombinator\.com$/, 'Hacker News'],
  [/^(dashboard\.)?stripe\.com$/, 'Stripe'],
  [/^docs\.stripe\.com$/, 'Stripe Docs'],
  [/^claude\.(ai|com)$/, 'Claude'],
  [/^chatgpt\.com$|^chat\.openai\.com$/, 'ChatGPT'],
  [/^perplexity\.ai$/, 'Perplexity'],
  [/^grok\.com$/, 'Grok'],
  [/^figma\.com$/, 'Figma'],
  [/^canva\.com$/, 'Canva'],
  [/^mobbin\.com$/, 'Mobbin'],
  [/^(app\.)?notion\.(so|com|site)$/, 'Notion'],
  [/^linear\.app$/, 'Linear'],
  [/^trello\.com$/, 'Trello'],
  [/^primevideo\.com$/, 'Prime Video'],
  [/^linkedin\.com$/, 'LinkedIn'],
  [/^x\.com$|^(mobile\.)?twitter\.com$/, 'X'],
  [/^(m\.)?facebook\.com$/, 'Facebook'],
  [/^instagram\.com$/, 'Instagram'],
  [/^tiktok\.com$/, 'TikTok'],
  [/^(old\.)?reddit\.com$/, 'Reddit'],
  [/^pinterest\.com$/, 'Pinterest'],
  [/^netflix\.com$/, 'Netflix'],
  [/^(.+\.)?moviebox(watch)?\.[a-z.]+$/, 'MovieBox'],
  [/^open\.spotify\.com$/, 'Spotify'],
  [/^twitch\.tv$/, 'Twitch'],
  [/^amazon\.[a-z.]+$/, 'Amazon'],
  [/^([a-z]+\.)?(m\.)?wikipedia\.org$/, 'Wikipedia'],
]

// Google's editors share one address; a page's path says which it is.
const EDITORS = new Map([['spreadsheets', 'Google Sheets'], ['presentation', 'Google Slides'], ['forms', 'Google Forms']])
export const GOOGLE_EDITORS = [...EDITORS.values()]
const editorOf = (site: string | null, url: string | null | undefined): string | null => (site === 'docs.google.com' && EDITORS.get(/^https?:\/\/[^/]+\/(?:a\/[^/]+\/)?(\w+)/.exec(url ?? '')?.[1] ?? '')) || null

/** "Gmail" for mail.google.com; a site nobody has a name for goes by its address. A page's own address tells Google Sheets from Docs. */
export const siteTitle = (host: string, url?: string | null): string => editorOf(host, url) ?? NAMES.find(([at]) => at.test(host))?.[1] ?? host

/** What a page's time counts under: its site, or the Google editor it was in. */
export const siteKey = (x: { site: string | null; url: string | null }): string | null => editorOf(x.site, x.url) ?? x.site

/** The address a site has its icon under. */
export const siteHost = (key: string): string => (GOOGLE_EDITORS.includes(key) ? 'docs.google.com' : key)

// The second-level names under a country's own ending, as in example.co.uk.
const UNDER_COUNTRY = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'go', 'gob', 'govt', 'edu', 'mil', 'sch', 'ne', 'or'])
// Hosts where everyone's site is a name of its own under the host's, as in mill-lane.github.io.
const SHARED_HOSTS = new Set(['github.io', 'gitlab.io', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev', 'herokuapp.com', 'web.app', 'firebaseapp.com', 'onrender.com', 'fly.dev', 'blogspot.com', 'wordpress.com', 'substack.com', 'notion.site', 'azurewebsites.net'])

/** What to show for a site: "Gmail" for mail.google.com, and for one nobody has a name for, its own name in words, so
 * example-movies.com is Example Movies. An address that isn't a name (localhost, a number, one in another script)
 * shows as it is. Chat's pages and time answers name sites by siteTitle, which keeps the address. */
export function siteName(host: string, url?: string | null): string {
  const title = siteTitle(host, url)
  const parts = host.split('.')
  if (title !== host || parts.length < 2 || /^[\d.:]+$/.test(host) || parts.some((p) => p.startsWith('xn--'))) return title
  const shared = parts.length > 2 && SHARED_HOSTS.has(parts.slice(-2).join('.'))
  const own = shared || (parts.length > 2 && parts.at(-1)!.length === 2 && UNDER_COUNTRY.has(parts.at(-2)!)) ? parts.at(-3)! : parts.at(-2)!
  // learn.chatgpt.com is ChatGPT, not Chatgpt.
  const parent = NAMES.find(([at]) => !shared && at.test(parts.slice(-2).join('.')))?.[1]
  if (parent) return parent
  const words = own.split(/[-_]+/).filter(Boolean)
  return words.length ? words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ') : host
}

/** A sentence with the sites it gives by address given by name; a page's or an email address is left whole. */
export const withSiteNames = (text: string): string =>
  text.replace(/(?<![\w@./-])(?:www\.)?((?:[a-z\d-]+\.)+[a-z]{2,})(?![\w@/-]|\.\w)/gi, (all: string, host: string) => {
    const name = siteTitle(host.toLowerCase())
    return name === host.toLowerCase() ? all : name
  })
