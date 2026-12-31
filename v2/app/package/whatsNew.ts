// What each release says is new, in the words the owner approved for it. Older ones stay, so an older release can be
// published again.
import { noteLines } from '../shared/workRelease.ts'
import news from '../whatsNew.json' with { type: 'json' }

export const newsFor = (version: string) => noteLines((news as Record<string, string[]>)[version])
