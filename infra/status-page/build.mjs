// Builds the page's static files into public/ (docs/adr/0042): app.js from
// src/page/client.ts, app.css from src/page/style.css with the tree's box positions
// (src/page/layout.ts), and the font and logo, copied from the web app's own. Wrangler runs it
// before `wrangler dev` and `wrangler deploy` ([build] in wrangler.toml).

import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const at = (path) => fileURLToPath(new URL(path, import.meta.url))

await mkdir(at('public/fonts'), { recursive: true })
await mkdir(at('public/brand'), { recursive: true })

const layout = await build({ entryPoints: [at('src/page/layout.ts')], bundle: true, format: 'esm', platform: 'neutral', write: false, logLevel: 'silent' })
const { treeCss } = await import(`data:text/javascript;base64,${Buffer.from(layout.outputFiles[0].text).toString('base64')}`)
await writeFile(at('public/app.css'), (await readFile(at('src/page/style.css'), 'utf8')) + treeCss())

await build({
  entryPoints: [at('src/page/client.ts')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2020',
  legalComments: 'none',
  outfile: at('public/app.js'),
  logLevel: 'warning',
})

for (const file of ['plus-jakarta-sans-latin.woff2', 'OFL.txt']) {
  await copyFile(at(`../../apps/web/app/fonts/${file}`), at(`public/fonts/${file}`))
}

// The wordmark, light and dark, and the HN mark the browser shows in its tab.
for (const file of ['heynaija-wordmark.webp', 'heynaija-wordmark-dark.webp', 'heynaija-mark.svg']) {
  await copyFile(at(`../../apps/web/public/brand/${file}`), at(`public/brand/${file}`))
}
