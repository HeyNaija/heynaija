import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { KEPT_PAGES } from '../lib/page-cache.ts'
import { NOT_FOR_SEARCH, PREVIEW_FETCHERS, SITEMAP_PAGES, robotsFor, sitemapIds, sitemapIndex, sitemapPart, urlSet } from '../lib/search.ts'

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

test("the sitemap index names the site's pages, then each page of posts, then of profiles", () => {
  assert.deepEqual(sitemapIds({ posts: 2, profiles: 1 }), ['pages', 'posts-1', 'posts-2', 'profiles-1'])
  assert.deepEqual(sitemapIds({ posts: 0, profiles: 0 }), ['pages'])
  const xml = sitemapIndex(new URL('https://heynaija.ng'), sitemapIds({ posts: 2, profiles: 1 }))
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'))
  assert.ok(xml.endsWith('</sitemapindex>\n'))
  assert.deepEqual(
    [...xml.matchAll(/<sitemap>\n<loc>([^<]*)<\/loc>\n<\/sitemap>/g)].map((m) => m[1]),
    ['pages', 'posts-1', 'posts-2', 'profiles-1'].map((id) => `https://heynaija.ng/sitemap/${id}.xml`),
  )
  assert.match(sitemapIndex(new URL('http://127.0.0.1:3100'), ["a&b<'"]), /<loc>http:\/\/127\.0\.0\.1:3100\/sitemap\/a&#38;b%3C&#39;\.xml<\/loc>/)
})

test('a sitemap is drawn for every id the index names, and for no other', () => {
  for (const id of sitemapIds({ posts: 3, profiles: 2 })) assert.notEqual(sitemapPart(id), null, id)
  assert.deepEqual(sitemapPart('pages'), { kind: 'pages' })
  assert.deepEqual(sitemapPart('posts-12'), { kind: 'posts', page: 12 })
  assert.deepEqual(sitemapPart('profiles-1'), { kind: 'profiles', page: 1 })
  for (const id of ['posts-0', 'posts-01', 'posts-', 'posts-1.5', 'posts-x', 'posts-1-2', 'posts-1234567', 'members-1', 'Posts-1', 'pages.xml', '']) {
    assert.equal(sitemapPart(id), null, id)
  }
})

test("what the sitemaps name is open to search engines: the sitemaps, posts and profiles", () => {
  for (const path of ['/sitemap.xml', '/sitemap/posts-1.xml', '/p/0b6f4c1e-8d2a-4f3b-9c7d-1e2f3a4b5c6d', '/u/ada']) {
    assert.ok(!NOT_FOR_SEARCH.some((closed) => path.startsWith(closed)), path)
  }
})

test('a sitemap lists each address, with when it last changed where that is known', () => {
  const xml = urlSet([
    { url: 'https://heynaija.ng/rules' },
    { url: 'https://heynaija.ng/p/0b6f4c1e-8d2a-4f3b-9c7d-1e2f3a4b5c6d', lastModified: '2026-12-10T09:30:15Z' },
    { url: 'https://heynaija.ng/c/a&b' },
  ])
  assert.equal(
    xml,
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      '<url>\n<loc>https://heynaija.ng/rules</loc>\n</url>\n' +
      '<url>\n<loc>https://heynaija.ng/p/0b6f4c1e-8d2a-4f3b-9c7d-1e2f3a4b5c6d</loc>\n<lastmod>2026-12-10T09:30:15Z</lastmod>\n</url>\n' +
      '<url>\n<loc>https://heynaija.ng/c/a&#38;b</loc>\n</url>\n' +
      '</urlset>\n',
  )
  assert.equal(urlSet([]), '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n</urlset>\n')
})
