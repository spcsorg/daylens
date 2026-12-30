import type { SessionView } from './sessions.ts'

export const labels = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'none', 'mixed', 'unknown'] as const
export type StudyStatus = { phase: 'new' | 'off' | 'deleting' } | { phase: 'on'; since: number }
export type StudyAction =
  | { a: 'study_choice'; on: boolean }
  | { a: 'study_preview'; date: string; start: number }
  | { a: 'study_label'; label: string; block: string }

function category(app: string) {
  switch (app) {
    case 'Google Chrome': case 'Chrome': case 'Safari': case 'Arc': case 'Firefox': case 'Microsoft Edge': case 'Dia': return 'Browser'
    case 'Code': case 'Visual Studio Code': case 'Terminal': case 'Cursor': return 'Development'
    case 'Microsoft Word': case 'Microsoft Excel': case 'Notion': case 'Notes': case 'Pages': return 'Documents'
    case 'Zoom': case 'Microsoft Teams': case 'FaceTime': return 'Meeting'
    case 'Mail': case 'Slack': case 'Messages': case 'Microsoft Outlook': return 'Communication'
    case 'Figma': case 'Sketch': return 'Design'
    default: return 'Other'
  }
}

function day(ms: number) {
  const d = new Date(ms)
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000
}

export function studyBlock(s: SessionView, since: number) {
  const app = s.places[0]?.app
  if (!s.studyReady || !app || s.places.some(p => p.app.id !== app.id) || s.current || s.recorded || s.start_ms < since) return null
  const seconds = Math.round((s.ms ?? 0) / 1000)
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 86400) return null
  return { day: day(s.start_ms) - day(since) + 1, category: category(app.name), seconds }
}

export type StudyPreview = NonNullable<ReturnType<typeof studyBlock>> & {
  study: string
  block: string
  label: typeof labels[number] | null
}
