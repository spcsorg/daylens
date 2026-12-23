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
  [/^claude\.ai$/, 'Claude'],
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
  [/^(.+\.)?moviebox\.[a-z.]+$/, 'Moviebox'],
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

/** A sentence with the sites it gives by address given by name; a page's or an email address is left whole. */
export const withSiteNames = (text: string): string =>
  text.replace(/(?<![\w@./-])(?:www\.)?((?:[a-z\d-]+\.)+[a-z]{2,})(?![\w@/-]|\.\w)/gi, (all: string, host: string) => {
    const name = siteTitle(host.toLowerCase())
    return name === host.toLowerCase() ? all : name
  })
