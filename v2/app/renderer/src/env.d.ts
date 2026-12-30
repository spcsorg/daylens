declare module '*.css'

declare module '*?raw' {
  const text: string
  export default text
}

declare module '*?inline' {
  const url: string
  export default url
}

declare module '*.svg' {
  const url: string
  export default url
}

// Vite replaces these at build time, so a standard build drops enterprise-only code.
interface ImportMetaEnv {
  readonly MODE: string
  readonly VITE_DAYLENS_ENTERPRISE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
