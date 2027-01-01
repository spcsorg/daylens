type WindowInfo = {
  app_id: string
  app_name: string
  title: string | null
  site: string | null
  url: string | null
  private?: boolean
}

const privateTerms = [
  /\b(private|personal|incognito|inprivate|tor browser|passwords?|1password|onepassword7?|bitwarden|keepassxc|keepass|keychain access|dashlane|lastpass|proton pass|enpass)\b/,
  /\b(whatsapp(?:desktop)?|messages|direct message|sms|mobilesms|imessage|ichat|telegram|signal|messenger|wechat|viber|beeper|discord|facetime|chat|dms?)\b/,
  /\b(instagram|facebook|tiktok|snapchat|twitter|reddit|pinterest|tinder|bumble)\b/,
  /\b(vlc|media player|wmplayer|quicktime(?:playerx)?|iina|spotify|youtube|netflix|prime ?video|twitch|hulu|disneyplus|imdb|cinema|steam|xbox|gaming|entertainment)\b/,
  /\b(movies?|films?|trailers?|episodes?|s\d{1,2}e\d{1,3}|mkv|mp4|avi|mov|m4v|webm|1080p|watch online|streaming|tv)\b/,
  /\b(music|mp3|lyrics|songs?|concert|comedy|games?|football|group stage|photos|podcasts?)\b/,
  /\b(linkedin|indeed|glassdoor|jobinrwanda|brightermonday|myjobmag|jobsearch|jobs?(?! costing\b)|careers?|vacanc(?:y|ies)|hiring|resume|cv|cover letter|interview)\b/,
  /\b(?:[a-z0-9]*bank|bankofamerica|wellsfargo|hsbc|barclays|revolut|monzo)\b(?! (?:account )?reconciliation\b)/,
  /\b(physician|doctors|dentists|myhealth|healthcare|hospitals|clinics|diagnosis|medication|radiology|telehealth|patientportal|disney plus|hbo max|paramount plus)\b/,
  /\b(banking|(?:online|net|mobile|e) ?bank(?:ing)?|my bank|bank (of|login|balance|transfers?|statements?|accounts?)(?! reconciliation\b))\b/,
  /\b(account balance|savings|checking account|credit card|mortgage|paypal|venmo|access your account)\b/,
  /\b(health|healthcare|medical|mychart|patients?|hospital|clinic|doctor|dentist|pharmacy|prescription|therapy|therapist|lab results|appointment)\b/,
  /\b(shop|shopping|checkout|cart|basket|ebay|etsy|amazon|aliexpress|jumia|walmart|for sale|near me|booking com|airbnb|hotels in|book a room)\b/,
  /\b(gmail|googlemail|hotmail|yahoo mail|protonmail|outlook com|icloud com|yahoo com|live com|proton me)\b/,
  /\bmy (tax|taxes|return|budget|expenses|finances|documents|notes|diary|journal|account)\b/,
  /\b(home budget|family|household|wedding|birthday|holiday|vacation|groceries|dinner|lunch|brunch|date night)\b/,
  /\b(sister|brother|mum|dad|nanny|nannies|divorce|custody|church|meme|livestream|mobile money|loan calculator|investment tips|trading app|insurance renewal|fitness|gym|school fees|house rent|our house|electricity bill|sanitation bill|land title|real estate in|highway map|flights to|recipe|energy drinks|premier league|news today|weather|women s day)\b/,
]

function words(value: string): string {
  return value.normalize('NFKD').toLowerCase().replace(/[\p{M}\p{Cf}\0]/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ')
}

function sensitive(text: string): boolean {
  return privateTerms.some(pattern => pattern.test(text))
}

const privateSource = /\b([a-z0-9]*bank(?:ing)?|bankofamerica|chase|wellsfargo|hsbc|barclays|revolut|monzo|webmd|nhs)\b/
const privateSite = /\b(x com|youtu be|mail google com|mail yahoo com|t me)\b/

function privateAddress(value: string | null): boolean {
  if (!value) return false
  let address = value
  for (let i = 0; i < 3 && address.includes('%'); i++) {
    try {
      address = decodeURIComponent(address)
    } catch {
      return true
    }
  }
  if (address.includes('%')) return true
  const host = address.replace(/^(?:https?:)?\/\//i, '').split(/[/?#]/, 1)[0]!
  const text = words(address)
  return privateSite.test(text) || sensitive(text) || privateSource.test(words(host))
}

export function isPrivateWindow(w: WindowInfo): boolean {
  if (w.private) return true
  for (const app of [w.app_id, w.app_name]) {
    const text = words(app)
    if (privateSource.test(text) || sensitive(text)) return true
  }
  return privateAddress(w.site) || privateAddress(w.url) || sensitive(words(w.title ?? ''))
}
