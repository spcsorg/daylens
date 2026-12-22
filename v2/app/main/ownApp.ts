import path from 'node:path'

/**
 * Whether a recorded app is Daylens: by its macOS or Enterprise bundle, its Windows or Linux executable, its Store
 * package (…!Daylens), or, run from source, the Electron it runs in.
 */
export function isDaylens(id: string, recorded: string | null, exe: string): boolean {
  const own = exe.replace(/\.app\/Contents\/.*$/, '.app')
  return /^com\.daylens\./i.test(id) || /(^|[\\/!])daylens( enterprise)?(\.exe|\.desktop)?$/i.test(id) || [id, recorded].some((p) => p !== null && path.normalize(p) === path.normalize(own))
}
