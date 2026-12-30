// What a window or page was for: the project its evidence names, and the kind of work its app or site is for.
import os from 'node:os'
import { projectName, projectOf } from '../../capture/agents/project.ts'
import { knownBrowser } from '../../capture/normalize.ts'
import type { Reader, Span } from './queries.ts'

export type Kind = 'code' | 'ai' | 'documents' | 'design' | 'meetings' | 'messages' | 'web' | 'media' | 'other'

export const KINDS: Record<Kind, { name: string; color: number }> = {
  code: { name: 'Code', color: 1 },
  ai: { name: 'AI chats', color: 6 },
  documents: { name: 'Documents', color: 3 },
  design: { name: 'Design', color: 4 },
  meetings: { name: 'Meetings', color: 2 },
  web: { name: 'Web', color: 5 },
  messages: { name: 'Email and messages', color: 0 },
  media: { name: 'Music and video', color: 0 },
  other: { name: 'Other', color: 0 },
}

// The busiest project gets the first, so the ones a person sees most never share a colour. Code and Design seldom
// stand apart from a project, so their colours go first, and Documents' goes last.
const PROJECT_COLORS = [1, 4, 6, 5, 2, 3]

const APPS: [Kind, RegExp][] = [
  ['meetings', /^(zoom(\.us)?|(microsoft )?teams|google meet|facetime|webex|around|tuple)$/i],
  ['ai', /^(claude|chatgpt|gemini|perplexity|copilot|codex|capy|conductor|t3 code|grok|lm studio|ollama)\b/i],
  ['code', /^(cursor|code|visual studio( code.*)?|vscodium|windsurf|zed|xcode|android studio|terminal|iterm2?|warp|ghostty|kitty|alacritty|wezterm|hyper|rex|windows terminal|powershell|command prompt|sublime text|nova|github desktop|tower|fork|simulator|docker desktop|postman|tableplus|intellij.*|webstorm|pycharm.*|goland|rider|clion|phpstorm|rubymine|datagrip|vim|neovide|emacs)$/i],
  ['design', /^(figma|sketch|adobe .*|photoshop|illustrator|indesign|affinity.*|framer|blender|canva|pixelmator.*|principle|cinema 4d|autocad.*|revit.*|sketchup.*)$/i],
  ['messages', /^(mail|outlook|microsoft outlook|new outlook|spark|superhuman|thunderbird|airmail|slack|discord|whatsapp|messages|telegram|signal|messenger|wechat|beeper|mimestream|shortwave)$/i],
  ['documents', /^((microsoft )?(word|excel|powerpoint|onenote)|pages|numbers|keynote|notion.*|obsidian|notes|textedit|notepad.*|bear|craft|preview|adobe acrobat.*|google (docs|sheets|slides)|libreoffice.*|calendar|reminders|linear|things|todoist|evernote|granola|goodnotes)$/i],
  ['media', /^(spotify|music|tv|podcasts|vlc|quicktime player|photos|iina|netflix|apple music)$/i],
  ['web', /^(google chrome.*|chrome|safari|firefox.*|microsoft edge.*|arc|brave.*|dia|opera|vivaldi|orion|chromium|aside|zen.*|comet|helium)$/i],
]

const SITES: [Kind, RegExp][] = [
  ['meetings', /^(meet\.google\.com|(.+\.)?zoom\.us|teams\.(microsoft|live)\.com|whereby\.com)$/],
  ['ai', /^(claude\.ai|chatgpt\.com|chat\.openai\.com|gemini\.google\.com|(www\.)?perplexity\.ai|aistudio\.google\.com|copilot\.microsoft\.com|grok\.com)$/],
  ['code', /^((.+\.)?github\.com|gitlab\.com|bitbucket\.org|localhost|127\.0\.0\.1|vercel\.com|stackoverflow\.com|(.+\.)?npmjs\.com|(.+\.)?convex\.dev|supabase\.com|(.+\.)?sentry\.io|console\..+)$/],
  ['design', /^((www\.)?figma\.com|(www\.)?canva\.com|(www\.)?framer\.com|dribbble\.com|mobbin\.com)$/],
  ['messages', /^(mail\.google\.com|outlook\.(live|office|office365)\.com|outlook\.cloud\.microsoft|(app\.)?slack\.com|web\.whatsapp\.com|web\.telegram\.org|discord\.com|(www\.)?messenger\.com|messages\.google\.com|mail\..+)$/],
  ['documents', /^((docs|sheets|slides|drive|calendar|keep)\.google\.com|(www\.)?notion\.(so|com|site)|linear\.app|(.+\.)?sharepoint\.com|(.+\.)?atlassian\.net|(www\.)?office\.com|coda\.io|airtable\.com)$/],
  ['media', /^((www\.|m\.|music\.)?youtube\.com|(www\.)?netflix\.com|open\.spotify\.com|(www\.)?twitch\.tv|(www\.)?primevideo\.com)$/],
]

// Some apps put a direction mark before their name.
const plain = (name: string) => name.replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/\.exe$/i, '').trim()

// A month asks this of every window switch in it, and there are only so many apps and sites.
const kinds = new Map<string, Kind>()
export function kindOfWork({ app_id, app_name, site }: { app_id: string; app_name: string; site: string | null }): Kind {
  const key = site || `${app_id}\u0000${app_name}`
  let kind = kinds.get(key)
  if (!kind) kinds.set(key, (kind = site ? (SITES.find(([, re]) => re.test(site))?.[0] ?? 'web') : kindOfApp(app_id, app_name)))
  return kind
}

// On Windows and Linux an app's identifier is its path. A browser goes by it, as its name can be anything.
const kindOfApp = (id: string, name: string): Kind => (knownBrowser({ app_id: id, path: id }) ? 'web' : (APPS.find(([, re]) => re.test(plain(name)))?.[0] ?? 'other'))

/** The time on each kind of work, longest first, with Other last. */
export function byKind<T extends { app_id: string; app_name: string; site: string | null; s: number; e: number }>(spans: readonly T[]): { kind: Kind; name: string; ms: number; spans: T[] }[] {
  const all = [...Map.groupBy(spans, kindOfWork)].map(([kind, of]) => ({ kind, name: KINDS[kind].name, ms: of.reduce((n, x) => n + x.e - x.s, 0), spans: of }))
  return all.sort((a, b) => Number(a.kind === 'other') - Number(b.kind === 'other') || b.ms - a.ms)
}

/** Whether an app is a browser: where pages were, never the work itself. */
export const isBrowser = ({ app_id, app_name }: { app_id: string; app_name: string }): boolean => kindOfWork({ app_id, app_name, site: null }) === 'web'

/** "larkspur-web" as a person writes it: "Larkspur web". */
export function projectTitle(name: string): string {
  // Folder names cannot contain a slash. A separated repository is saved as folder/host/owner/repo.
  if (name.includes('/')) {
    return name.slice(name.indexOf('/') + 1).replace(/^github\.com\//, '')
  }
  const words = name.replace(/[-_]+/g, ' ').trim()
  return words === words.toLowerCase() ? words.charAt(0).toUpperCase() + words.slice(1) : words
}

const EDITOR = /^(cursor|code|visual studio code.*|vscodium|windsurf|zed|sublime text)$/i
// Folders everyone has, and words too common to mean a project when a title says them.
const COMMON = new Set(['home', 'users', 'code', 'codes', 'docs', 'documents', 'desktop', 'downloads', 'projects', 'project', 'workspace', 'website', 'server', 'client', 'tests', 'design', 'notes', 'pictures', 'github', 'source', 'repos', 'agents', 'scripts', 'default', 'untitled', 'settings', 'welcome'])

// A folder a tool named with an id.
const MADE_UP = /[0-9a-f]{12}/i
const WORKTREES_FOLDER = /(?:^|[\\/])([^\\/]+)-worktrees(?=[\\/]|$)/

// Only host/owner/repository addresses can become saved choices. Local remotes still group copies.
const canSeparate = (name: string, remote: string) => name.length + 1 + remote.length <= 512 && /^[\w-]+(?:\.[\w-]+)*(?::\d+)?(?:\/[\w.-]+){2,}$/.test(remote)

const most = (by: ReadonlyMap<string, number>) => [...by].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0]

/** The projects a record names, and which one a moment or a title belongs to. */
export class Projects {
  private readonly colors = new Map<string, number>()
  private readonly mention: RegExp | null
  private readonly qualified: RegExp | null
  private readonly byMention = new Map<string, string>()
  private readonly byTitle = new Map<string, string | null>()
  private readonly prompts: { t: number; project: string }[]
  // Each folder's name, and the one its project goes by.
  private readonly same = new Map<string, string>()
  private readonly names: ReadonlyMap<string, number>
  private readonly merges: ReadonlyMap<string, string[]>
  private readonly ids = new Map<string, string>()
  private readonly busy = new Map<string, number>()
  private readonly choices = new Map<string, string[]>()
  private readonly splitNames = new Set<string>()

  private readonly directories = new Map<string, ReturnType<typeof projectOf>>()
  private folder(dir: string): ReturnType<typeof projectOf> {
    let f = this.directories.get(dir)
    if (!f) {
      f = projectOf(dir)
      if (f.name !== null && (COMMON.has(f.name.toLowerCase()) || MADE_UP.test(f.name) || dir === os.homedir())) f.name = null
      if (f.remote) f.remote = f.remote.replace(/(?:\.git)?[?#].*$/, '')
      this.directories.set(dir, f)
    }
    return f
  }

  private key({ name, remote }: ReturnType<typeof projectOf>): string | null {
    if (!name || !remote || !this.splitNames.has(name) || !canSeparate(name, remote)) return name
    const key = `${name}/${remote}`
    return this.choices.get(name)?.includes(key) ? name : key
  }

  /** From and to bound the prompts `prompted` looks through; the names and colours come from the whole record. */
  constructor(r: Pick<Reader, 'agentProjects' | 'agentPrompts' | 'projectSplits' | 'projectMerges'>, from = 0, to = from) {
    const apart = r.projectSplits()
    for (const key of apart) if (key.includes('/')) this.splitNames.add(key.split('/')[0]!)
    this.merges = r.projectMerges()
    const linked = new Set([...this.merges].flatMap(([from, into]) => [from, ...into]))
    const dirs = r.agentProjects()
    const addresses = new Map<string, Set<string>>()
    for (const { dir } of dirs) {
      const { name, remote } = this.folder(dir)
      if (!name || !remote) continue
      const keys = addresses.get(name) ?? new Set<string>()
      addresses.set(name, keys.add(`${name}/${remote}`))
    }
    for (const [name, keys] of addresses) {
      if (keys.size < 2 && !this.splitNames.has(name)) continue
      const rest = [...keys].filter((x) => !apart.has(x) && canSeparate(name, x.slice(name.length + 1)))
      // Older merges into the shared name stay with the repository left behind.
      if (this.splitNames.has(name) && rest.length === 1 && linked.has(name)) this.same.set(name, rest[0]!)
      // A later fork cannot take a repository out of a merge saved under its own address.
      const together = rest.filter((x) => !linked.has(x))
      if (together.length > 1) this.choices.set(name, together.sort())
    }
    const names = new Map<string, number>()
    const shared = new Map<string, Map<string, number>>()
    const held = new Map<string, Map<string, number>>()
    const guessed = new Set<string>()
    const count = (by: Map<string, Map<string, number>>, key: string, name: string, n: number) => {
      const m = by.get(key) ?? new Map<string, number>()
      by.set(key, m.set(name, (m.get(name) ?? 0) + n))
    }
    for (const { dir, n } of dirs) {
      const folder = this.folder(dir)
      const { found, remote } = folder
      const name = this.key(folder)
      if (!name) continue
      const short = WORKTREES_FOLDER.exec(dir)?.[1]
      if (found || short !== name) guessed.delete(name)
      else if (!names.has(name)) guessed.add(name)
      names.set(name, (names.get(name) ?? 0) + n)
      // A name kept at two addresses says nothing about which of them another folder is.
      if (remote && (name.includes('/') || addresses.get(name)?.size === 1)) count(shared, remote, name, n)
      if (short) count(held, short, name, n)
    }
    // A recorded merge can outlive the checkout that gave its repository a name.
    for (const id of new Set([...apart, ...linked])) {
      const slash = id.indexOf('/')
      if (slash > 0 && this.splitNames.has(id.slice(0, slash))) {
        const by = shared.get(id.slice(slash + 1))
        if (by && !by.has(id)) by.set(id, 0)
      }
    }
    for (const by of shared.values()) {
      const separated = new Map([...by].filter(([name]) => name.includes('/')))
      const id = most(separated) ?? most(by)!
      for (const name of by.keys()) this.same.set(name, id)
    }
    // "larkspur-worktrees" holds larkspur-web's worktrees: a removed one, which can no longer say so, is the one project
    // the others there are, else the one project its name starts. That project then goes by the shorter name the person
    // gave the folder, unless it is another's too.
    const projects = (of: Iterable<string>) => [...new Set([...of].filter((x) => !guessed.has(x)).map((x) => this.same.get(x) ?? x))]
    for (const short of [...guessed].sort((a, b) => b.length - a.length || (a < b ? -1 : 1))) {
      const beside = projects(held.get(short)!.keys())
      const like = projects([...names.keys()].filter((x) => x.toLowerCase().startsWith(`${short.toLowerCase()}-`)))
      const [id, another] = beside.length ? beside : like
      if (id === undefined || another !== undefined) continue
      const goes = like.length === 1 && like[0] === id ? short : id
      for (const x of names.keys()) if ((this.same.get(x) ?? x) === id) this.same.set(x, goes)
      this.same.set(short, goes)
    }
    this.names = names
    // What the person separated leaves its project, and the rest stays together.
    const separatedFolder = (x: string) => !x.includes('/') && apart.has(x)
    for (const id of new Set(this.same.values())) {
      const all = this.folders(id)
      const rest = all.filter((x) => !separatedFolder(x))
      for (const x of all) this.same.set(x, separatedFolder(x) ? x : separatedFolder(id) ? rest[0]! : id)
    }
    for (const [name, n] of names) this.busy.set(this.id(name), (this.busy.get(this.id(name)) ?? 0) + n)
    for (const [i, [name]] of [...this.busy].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).entries()) this.colors.set(name, PROJECT_COLORS[i % PROJECT_COLORS.length]!)
    const said: string[] = []
    const qualified: string[] = []
    for (const [name, n] of names) {
      if (name.includes('/')) {
        for (const label of new Set([projectTitle(name), name.slice(name.indexOf('/') + 1)])) {
          qualified.push(label)
          this.byMention.set(label, this.id(name))
        }
      } else if (n > 1 && name.length >= 5 && !guessed.has(name) && !this.splitNames.has(name)) {
        said.push(name)
        this.byMention.set(name.toLowerCase().replace(/[-_ ]+/g, ' '), this.id(name))
      }
    }
    const alternatives = (names: string[]) => names.sort((a, b) => b.length - a.length).map(n => n.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')).join('|')
    this.mention = said.length ? new RegExp("(?<![\\p{L}\\p{N}])(" + alternatives(said).replace(/[-_ ]+/g, '[-_ ]') + ")(?![\\p{L}\\p{N}])", 'iu') : null
    this.qualified = qualified.length ? new RegExp("(?:(?<=://)|(?<![\\w./-]))(" + alternatives(qualified) + ")(?![\\w.-])", 'i') : null
    this.prompts = r.agentPrompts(from, to).flatMap(({ t, dir }) => {
      const name = this.key(this.folder(dir))
      return name ? [{ t, project: this.id(name) }] : []
    })
  }

  /** The one name a folder's project goes by, with what the person merged. */
  private id(name: string): string {
    const known = this.ids.get(name)
    if (known !== undefined) return known
    let id = this.same.get(name) ?? name
    const seen = new Set<string>()
    while (!seen.has(id)) {
      seen.add(id)
      const merged = [id, ...this.folders(id)].find((x) => this.merges.has(x))
      if (merged === undefined) break
      const all = this.merges.get(merged)!
      const into = all.find((x) => this.names.has(x)) ?? all[0]!
      id = this.same.get(into) ?? into
    }
    for (const part of seen) this.ids.set(part, id)
    this.ids.set(name, id)
    return id
  }

  /** The name a person knows a session's folder by: its project's, or its own when it is no project. */
  title(dir: string | null): string | null {
    if (dir === null) return null
    const key = this.key(this.folder(dir))
    const name = key === null ? projectName(dir) : this.id(key)
    return name === null ? null : projectTitle(name)
  }

  /** The folders a project has before any merge, busiest first, or its name when only an editor or a merge gives it. A merge keeps them all on both sides, so it holds when old days go and take one with them. */
  folders(id: string): string[] {
    const all = [...this.names].filter(([x]) => (this.same.get(x) ?? x) === id).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([x]) => x)
    const bare = id.split('/')[0]!
    if (bare !== id && this.same.get(bare) === id && this.merges.has(bare) && !all.includes(bare)) all.push(bare)
    return all.length ? all : [id]
  }

  /** The folders Daylens joined that the person can separate: of two, separating the other one is enough. */
  joined(id: string): string[] {
    const all = this.folders(id).filter(x => this.names.has(x))
    const folders = all.length > 2 ? all : all.filter((x) => x !== id)
    return [...folders, ...all.flatMap((x) => this.choices.get(x) ?? [])]
  }

  /** The busiest projects besides this one, which it could be merged into. */
  others(name: string): string[] {
    const frequent = [...this.busy].filter(([id, n]) => n > 1 || id.includes('/')).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([x]) => x)
    const editors = [...this.ids.values()].filter((id) => !this.busy.has(id))
    return [...new Set([...frequent, ...editors])].filter((x) => x !== name).slice(0, 5)
  }

  /** What the person merged into this project. */
  merged(name: string): string[] {
    // A project separates as it was merged, with earlier merges intact so Undo restores the same links.
    const folders = this.folders(name)
    const all = [...this.merges].filter(([x, into]) => this.ids.has(this.same.get(x) ?? x) && into.some((f) => folders.includes(f) || this.same.get(f) === name)).map(([x]) => this.same.get(x) ?? x)
    return [...new Set(all)].filter((x) => x !== name && this.id(x) === name)
  }

  color(name: string): number {
    // A project only an editor names has no sessions to rank it by, so its own name picks its colour.
    return this.colors.get(name) ?? PROJECT_COLORS[[...name].reduce((n, c) => (n * 31 + c.codePointAt(0)!) >>> 0, 7) % PROJECT_COLORS.length]!
  }

  /** The project a text names, if it names one the record knows. */
  named(text: string): string | null {
    const address = this.qualified?.exec(text)?.[1]
    if (address) {
      const [host, ...parts] = address.split('/')
      const label = parts.length === 1 || host!.toLowerCase() === 'github.com' ? address.toLowerCase() : [host!.toLowerCase(), ...parts].join('/')
      return this.byMention.get(label) ?? null
    }
    const m = this.mention?.exec(text)
    return m ? (this.byMention.get(m[1]!.toLowerCase().replace(/[-_ ]+/g, ' ')) ?? null) : null
  }

  /** What the window itself says: an editor's folder, or a project's name in its title or address. */
  of(x: Span): string | null {
    const key = `${x.app_name}\u0000${x.title ?? ''}\u0000${x.url ?? ''}`
    let project = this.byTitle.get(key)
    if (project !== undefined) return project
    project = null
    if (x.title && !x.url && EDITOR.test(plain(x.app_name))) {
      const parts = x.title.split(/ [—–-] /).map((p) => p.trim()).filter((p) => p && !EDITOR.test(p))
      const folder = parts.length > 1 ? parts.at(-1)! : null
      if (folder && /^[\w.@-]+$/.test(folder) && !COMMON.has(folder.toLowerCase()) && !this.splitNames.has(folder)) project = this.id(folder)
    }
    project ??= this.named(`${x.title ?? ''} ${x.url ?? ''}`)
    this.byTitle.set(key, project)
    return project
  }

  /** The project a person was sending a coding agent work for closest to the moment, within `ms`. */
  prompted(from: number, to: number, ms: number): string | null {
    // The first prompt after `to`: a month can have thousands, in time order, and every window switch in it asks.
    let [i, end] = [0, this.prompts.length]
    while (i < end) {
      const mid = (i + end) >> 1
      if (this.prompts[mid]!.t > to) end = mid
      else i = mid + 1
    }
    const [before, after] = [this.prompts[i - 1], this.prompts[i]]
    const since = before ? Math.max(0, from - before.t) : Number.POSITIVE_INFINITY
    const until = after ? after.t - to : Number.POSITIVE_INFINITY
    if (Math.min(since, until) > ms) return null
    return until <= since ? after!.project : before!.project
  }
}
