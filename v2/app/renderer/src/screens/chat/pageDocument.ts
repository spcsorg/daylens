// The file a page becomes: the page as it is drawn here, with its styles and font inside, so it opens anywhere and asks
// nothing of the network. It can hold no script. The icons are filled in as it is written (main/ipc/pages.ts).
import font from '../../fonts/geist-latin.woff2?inline'
import tokens from '../../styles/tokens.css?raw'
import styles from './page.css?raw'

/** What is between `selector {` and the brace that closes it. A build on Windows can have Windows line ends. */
const values = (selector: string) => tokens.replaceAll('\r\n', '\n').split(`\n${selector} {\n`)[1]!.split('\n}')[0]!

const escaped = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

export function pageDocument(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escaped(title)}</title>
<style>
@font-face { font-family: Geist; font-weight: 100 900; src: url(${font}) format('woff2'); }
:root {
${values(':root')}
}
@media (prefers-color-scheme: dark) {
:root {
${values(":root[data-theme='dark']")}
}
}
${styles}
* { box-sizing: border-box; font-variant-numeric: tabular-nums !important; }
h1, h2 { font-variant-numeric: proportional-nums !important; }
body { margin: 0; background: var(--bg-window); -webkit-font-smoothing: antialiased; }
.pg { max-width: 720px; margin: 0 auto; padding: 56px 24px 72px; }
.pg h1 { font: var(--page-title); letter-spacing: -0.02em; }
</style>
</head>
<body>
${body}
</body>
</html>
`
}
