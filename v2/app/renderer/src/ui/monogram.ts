// An app with no icon this computer can draw gets its initial on a tile, never an empty square: the first letter of its
// name, or of the meaningful part of a bundle id or address ("com.google.Chrome" is C, "docs.example.com" is D).
const TOP_LEVEL = new Set(['com', 'org', 'net', 'io', 'app', 'co', 'us', 'dev'])
const SKIPPED = new Set([...TOP_LEVEL, 'www'])

export function monogram(label: string | null): string {
  if (!label) return ''
  const parts = label.split('.').filter(Boolean)
  const reversed = parts.length > 1 && TOP_LEVEL.has(parts[0]!.toLowerCase()) && !TOP_LEVEL.has(parts.at(-1)!.toLowerCase())
  const word = label.includes(' ') ? label : reversed ? parts.at(-1)! : (parts.find((w) => !SKIPPED.has(w.toLowerCase())) ?? label)
  return word.match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? ''
}
