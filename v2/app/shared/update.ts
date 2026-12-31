// Updating inside the app: how an update is going, and what is new in it.

export interface UpdateView {
  state: 'idle' | 'checking' | 'current' | 'downloading' | 'ready' | 'failed'
  // The version being downloaded, or waiting for a restart.
  version?: string
  notes?: string[]
  percent?: number
  // What stopped it.
  failed?: 'check' | 'download' | 'space' | 'install'
}

/** "2.0.0-beta.4" as people say it: "2.0 beta 4". */
export function versionName(version: string): string {
  const [numbers, pre] = version.split('-')
  const name = numbers!.replace(/^(\d+\.\d+)\.0$/, '$1')
  return pre ? `${name} ${pre.replaceAll('.', ' ')}` : name
}
