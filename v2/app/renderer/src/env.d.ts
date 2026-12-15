declare module '*.css'

declare module '*.svg' {
  const url: string
  export default url
}

// Vite replaces these at build time, so a standard build drops enterprise-only code.
interface ImportMetaEnv {
  readonly VITE_DAYLENS_ENTERPRISE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
