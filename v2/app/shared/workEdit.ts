// Only the first line of a saved summary can explicitly assign work.
export function readAssignment(summary: string): { client?: string; project?: string } | null {
  const first = summary.split(/\r?\n/, 1)[0]!
  const match = /^(?:Client: ([^·]+?)(?: · Project: ([^·]+))?|Project: ([^·]+))$/.exec(first)
  if (!match || match.slice(1).some(name => name && (name.trim() !== name || /(?:Client|Project):/.test(name)))) return null
  return match[3] ? { project: match[3] } : match[2] ? { client: match[1]!, project: match[2] } : { client: match[1]! }
}
