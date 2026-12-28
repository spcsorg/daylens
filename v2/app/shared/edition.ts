export type Edition = 'personal' | 'enterprise'

/** The other Daylens that can be on the same computer. */
export const otherThan = (me: Edition): Edition => (me === 'personal' ? 'enterprise' : 'personal')
