/** Open rules stop capture. Closed intervals keep delayed uploads private. */
export type AppRule = { name: string; from: number; to?: number }
export const appKey = (name: string) => name.trim().toLowerCase().replace(/\.exe$/, '')

export function validAppName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 90 && !!appKey(value) && !/[\\/:*?"<>|\p{Cc}]/u.test(value)
}

export function validAppRules(value: unknown): value is AppRule[] {
  return Array.isArray(value) && value.every((rule) => rule && validAppName(rule.name) && Number.isSafeInteger(rule.from) &&
    (rule.to === undefined || (Number.isSafeInteger(rule.to) && rule.to >= rule.from)))
}

export function appCuts(rules: AppRule[], start: number, end: number, app?: string | null, id?: string | null) {
  const names = [appKey(app ?? ''), appKey(id ?? '')]
  return rules.filter((rule) => end > rule.from && start < (rule.to ?? Infinity) && names.includes(appKey(rule.name)))
    .map((rule) => ({ startMs: Math.max(start, rule.from), until: Math.min(end, rule.to ?? Infinity) }))
}
