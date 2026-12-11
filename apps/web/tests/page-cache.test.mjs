import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  CACHEABLE_HEADER,
  CACHEABLE_VALUE,
  HTML_LIMITED_BOTS,
  KEPT_PAGES,
  NEXT_HTML_LIMITED_BOTS,
  SESSION_COOKIE,
  keptPageHeaders,
  pathToForget,
} from '../lib/page-cache.ts'

// The proxy's rules (docs/adr/0043) and the web app's must agree: they are in two files.
const web = fileURLToPath(new URL('..', import.meta.url))
const nginx = readFileSync(join(web, '../../infra/deploy/proxy/nginx.conf'), 'utf8')
const mapBody = (name) => {
  const match = nginx.match(new RegExp(`map \\S+ \\$${name} \\{\\n([\\s\\S]*?)\\n    \\}`))
  assert.ok(match, `nginx.conf has no map for $${name}`)
  return match[1]
}
// The regular expression of a map's line that gives `value`, as nginx reads it.
const mapRegex = (name, value) => {
  const line = mapBody(name)
    .split('\n')
    .find((l) => l.trim().endsWith(` ${value};`) && l.trim().startsWith('"~'))
  assert.ok(line, `$${name} has no regular expression for ${value}`)
  const [, flags, source] = line.trim().match(/^"(~\*?)(.*)"\s+\S+;$/)
  return new RegExp(source, flags === '~*' ? 'i' : '')
}

test('the proxy keeps the preview bots apart by the list Next.js is given', () => {
  const nginxBots = mapRegex('heynaija_preview_bot', 'bot')
  assert.equal(nginxBots.source, HTML_LIMITED_BOTS.source)
  assert.equal(nginxBots.flags, HTML_LIMITED_BOTS.flags)
  for (const ua of [
    'WhatsApp/2.23.20.0 A',
    'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    'Twitterbot/1.0',
    'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
    'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
    'TelegramBot (like TwitterBot)',
    'Mozilla/5.0 (compatible; Bluesky Cardyb/1.1; +mailto:support@bsky.app)',
    'http.rb/5.2.0 (Mastodon/4.3.2; +https://mastodon.social/) Bot',
    'Mozilla/5.0 (compatible; Pinterestbot/1.0; +http://www.pinterest.com/bot.html)',
    'Mozilla/5.0 (compatible; Embedly/0.2; +http://support.embed.ly/)',
    'Iframely/1.3.1 (+https://iframely.com/docs/about)',
  ]) assert.ok(nginxBots.test(ua), ua)
  for (const ua of [
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    '',
  ]) assert.ok(!nginxBots.test(ua), ua)
})

test("Next.js's own list is still the one we fixed (check the proxy's map after an upgrade)", () => {
  const require = createRequire(join(web, 'package.json'))
  const { HTML_LIMITED_BOT_UA_RE_STRING } = require('next/dist/shared/lib/router/utils/is-bot')
  assert.equal(NEXT_HTML_LIMITED_BOTS, HTML_LIMITED_BOT_UA_RE_STRING)
  assert.ok(HTML_LIMITED_BOTS.source.startsWith(`${NEXT_HTML_LIMITED_BOTS}|`))
})

test('the proxy reads the mark the web app sends', () => {
  assert.match(nginx, new RegExp(`map \\$upstream_http_${CACHEABLE_HEADER.toLowerCase().replaceAll('-', '_')} \\$heynaija_page_unmarked`))
  assert.match(mapBody('heynaija_page_unmarked'), new RegExp(`"${CACHEABLE_VALUE}"\\s+0;`))
  assert.match(nginx, new RegExp(`proxy_hide_header ${CACHEABLE_HEADER};`))
})

test('the proxy keeps nothing for a request with any cookie but Cloudflare’s own', () => {
  const onlyCloudflare = mapRegex('heynaija_no_cookie', '1')
  for (const cookie of ['__cf_bm=abc.def-1', '__cf_bm=a; cf_clearance=b', 'cf_clearance=x;_cfuvid=y', '__cflb=1', '__cfruid=1; ']) {
    assert.ok(onlyCloudflare.test(cookie), cookie)
  }
  for (const cookie of [
    `${SESSION_COOKIE}=x`,
    `__cf_bm=a; ${SESSION_COOKIE}=x`,
    `${SESSION_COOKIE}=x; __cf_bm=a`,
    'hn_feed=latest',
    'hn_data=saver',
    'hn_flash=abc',
    'csrf_token_abc=1',
    'ory_kratos_continuity=1',
    'x__cf_bm=1',
    '__cf_bm',
    ' ',
  ]) {
    assert.ok(!onlyCloudflare.test(cookie), cookie)
  }
})

test('pages are marked only without the session cookie', () => {
  const rules = keptPageHeaders()
  assert.equal(rules.length, KEPT_PAGES.length)
  for (const rule of rules) {
    assert.deepEqual(rule.missing, [{ type: 'cookie', key: SESSION_COOKIE }])
    assert.deepEqual(rule.headers, [{ key: CACHEABLE_HEADER, value: CACHEABLE_VALUE }])
  }
})

// Every page under app/, as a path with [params] and without (groups).
function routes(dir = join(web, 'app'), prefix = '') {
  const found = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (!statSync(full).isDirectory()) {
      if (name === 'page.tsx') found.push(prefix || '/')
      continue
    }
    const segment = /^\(.*\)$/.test(name) ? '' : `/${name}`
    found.push(...routes(full, prefix + segment))
  }
  return found
}

test('every kept page is a page that exists, and none is for members or signing in', () => {
  const all = routes()
  const asPattern = (source) => new RegExp(`^${source.replace(/:[a-z]+/g, '(?:\\[[a-z]+\\]|[a-z-]+)')}$`)
  for (const source of KEPT_PAGES) {
    assert.ok(all.some((route) => asPattern(source).test(route)), `${source} matches no page under app/`)
  }
  for (const never of ['/login', '/signup', '/join', '/verification', '/settings', '/bookmarks', '/notifications', '/mod', '/welcome', '/search', '/report', '/email-off']) {
    assert.ok(!KEPT_PAGES.some((source) => asPattern(source).test(never)), never)
  }
  assert.ok(!KEPT_PAGES.some((source) => /^\/(games|gists|settings|kratos|api)(\/|$)/.test(source)))
})

test('a failed page is forgotten only when a visitor could have been given it', () => {
  const visitor = { path: '/p/123?_rsc=abc', method: 'GET', headers: {} }
  assert.equal(pathToForget(visitor, 'render'), '/p/123')
  assert.equal(pathToForget({ ...visitor, method: 'HEAD' }, 'render'), '/p/123')
  assert.equal(pathToForget({ ...visitor, headers: { cookie: '__cf_bm=a; hn_feed=latest' } }, 'render'), '/p/123')
  assert.equal(pathToForget({ ...visitor, path: '/hashtag/%C3%A9' }, 'render'), '/hashtag/%C3%A9')
  assert.equal(pathToForget({ ...visitor, headers: { cookie: `a=b; ${SESSION_COOKIE}=x` } }, 'render'), null)
  assert.equal(pathToForget({ ...visitor, headers: { cookie: [`${SESSION_COOKIE}=x`] } }, 'render'), null)
  assert.equal(pathToForget({ ...visitor, method: 'POST' }, 'render'), null)
  for (const routeType of ['route', 'action', 'proxy']) assert.equal(pathToForget(visitor, routeType), null)
})
