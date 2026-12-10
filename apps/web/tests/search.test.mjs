import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { KEPT_PAGES } from '../lib/page-cache.ts'
import { NOT_FOR_SEARCH, PREVIEW_FETCHERS, SITEMAP_PAGES, robotsFor } from '../lib/search.ts'

const app = fileURLToPath(new URL('../app', import.meta.url))

/** Every page under app/, by its address without route groups. */
function pages() {
  const found = []
  const walk = (dir, parts) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name.startsWith('_') || entry.name.startsWith('@')) continue
        walk(join(dir, entry.name), /^\(.+\)$/.test(entry.name) ? parts : [...parts, entry.name])
      } else if (/^page\.tsx$/.test(entry.name)) found.push(`/${parts.join('/')}`)
    }
  }
  walk(app, [])
  return found
}

test('the real site lets search engines in, apart from pages for members, and names its sitemap', () => {
  const robots = robotsFor(new URL('https://heynaija.ng'))
  assert.equal(robots.sitemap, 'https://heynaija.ng/sitemap.xml')
  const everyone = robots.rules.find((r) => r.userAgent === '*')
  assert.equal(everyone.allow, '/')
  assert.deepEqual(everyone.disallow, [...NOT_FOR_SEARCH])
})

test('staging and copies on a laptop keep search engines out, but never the preview fetchers', () => {
  for (const origin of ['https://staging.heynaija.ng', 'http://127.0.0.1:3000', 'https://heynaija.ng.evil.example']) {
    const robots = robotsFor(new URL(origin))
    assert.equal(robots.sitemap, undefined, origin)
    assert.equal(robots.rules.find((r) => r.userAgent === '*').disallow, '/', origin)
    const preview = robots.rules.find((r) => Array.isArray(r.userAgent))
    assert.deepEqual(preview, { userAgent: [...PREVIEW_FETCHERS], allow: '/' }, origin)
  }
})

test("what search engines are asked to leave alone is no visitor's page, and never a picture for a link", () => {
  for (const path of NOT_FOR_SEARCH) {
    assert.ok(!SITEMAP_PAGES.some((page) => page.startsWith(path)), path)
    assert.ok(!KEPT_PAGES.some((page) => page === path || page.startsWith(`${path}/`)), path)
    assert.ok(!'/preview/p/x.jpg'.startsWith(path) && !'/_next/static/x.js'.startsWith(path), path)
  }
})

test("the sitemap's own pages are pages that exist", () => {
  const all = pages()
  for (const page of SITEMAP_PAGES) assert.ok(all.includes(page), `${page} is not a page under app/`)
  assert.equal(new Set(SITEMAP_PAGES).size, SITEMAP_PAGES.length)
})
