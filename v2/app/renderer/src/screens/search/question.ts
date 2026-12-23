/** Whether this reads as a question for the AI, rather than words to look for. */
export function isQuestion(text: string): boolean {
  const said = text.trim()
  return said.endsWith('?') || (said.split(/\s+/).length > 2 && /^(what|when|where|who|why|which|how|did|do|does|was|were|is|are|can|could|show|tell|give|list|summari[sz]e|walk|compare)\b/i.test(said))
}
